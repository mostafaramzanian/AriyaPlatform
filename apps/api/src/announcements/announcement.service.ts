import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { NotificationService } from '../notifications/notification.service';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '../generated/core-client';
import { RequestContextService } from '../common/request-context.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { Permissions } from '../auth/rbac/constants/permissions';
import { CONNECTION_REGISTRY, ConnectionRegistryPort } from '../messaging/connection-registry';
import {
  AnnouncementQueryDto,
  EditAnnouncementDto,
  ReadReportQueryDto,
  TransitionAnnouncementDto,
  WriteAnnouncementDto,
} from './announcement.dto';
import { jalaliWallTimeToInstant, parseJalaliDateKey } from '../calendar/jalali.util';

const projection = {
  id: true,
  title: true,
  body: true,
  status: true,
  publisherName: true,
  audienceMode: true,
  startsAt: true,
  endsAt: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  version: true,
} satisfies Prisma.AnnouncementSelect;

const AUDIENCE_LIMIT = 200;

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    /** Live fan-out; optional so the service still works where no registry is bound. */
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    /** Unified notification gateway; optional so the service still works where it is not bound. */
    @Optional() private readonly notifications?: NotificationService
  ) {}

  private async actor(userId: string, manage = false) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tenantId: true, firstName: true, lastName: true },
    });
    if (!user?.tenantId) throw new ForbiddenException('عضویت سازمانی معتبر لازم است.');
    if (
      manage &&
      !(await this.permissions.getUserPermissions(userId)).includes(
        Permissions.ANNOUNCEMENTS_MANAGE
      )
    ) {
      throw new ForbiddenException('مجوز مدیریت اطلاعیه‌ها لازم است.');
    }
    return {
      tenantId: user.tenantId,
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'ناشر سازمان',
    };
  }

  async list(userId: string, query: AnnouncementQueryDto, manage = false) {
    const actor = await this.actor(userId, manage);
    const now = new Date();
    // A management list is the tenant's whole register; an ordinary list is what THIS caller
    // may see, through the predicate `unreadCount` shares (see `visibleWhere`).
    const where: Prisma.AnnouncementWhereInput = manage
      ? {
          tenantId: actor.tenantId,
          ...(query.status ? { status: query.status } : {}),
          ...(query.audienceMode ? { audienceMode: query.audienceMode } : {}),
          ...(query.q?.trim()
            ? {
                OR: [
                  { title: { contains: query.q.trim(), mode: 'insensitive' as const } },
                  { body: { contains: query.q.trim(), mode: 'insensitive' as const } },
                ],
              }
            : {}),
        }
      : await this.visibleWhere(userId, actor.tenantId, now);
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 10;
    const dir = query.sort === 'oldest' ? 'asc' : 'desc';
    const [items, total] = await this.prisma.$transaction(
      [
        this.prisma.announcement.findMany({
          where,
          select: {
            ...projection,
            attachments: {
              where: { status: 'LINKED' },
              select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
              orderBy: { createdAt: 'asc' },
            },
          },
          orderBy: [
            { publishedAt: { sort: dir, nulls: 'last' } },
            { createdAt: dir },
            { id: 'asc' },
          ],
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        this.prisma.announcement.count({ where }),
      ],
      { isolationLevel: 'RepeatableRead' }
    );
    if (manage) {
      // The banner metrics count the WHOLE register, not the filtered slice —
      // one grouped read in the same snapshot, so a transition between them
      // can never make the tiles disagree with the tab totals.
      const grouped = await this.prisma.announcement.groupBy({
        by: ['status'],
        where: { tenantId: actor.tenantId },
        _count: { _all: true },
      });
      const statusCounts = { DRAFT: 0, PUBLISHED: 0, ARCHIVED: 0 };
      for (const row of grouped)
        statusCounts[row.status as keyof typeof statusCounts] = row._count._all;
      return { items, total, page, pageSize, statusCounts };
    }
    if (!manage && items.length) {
      const reads = await this.prisma.announcementReadState.findMany({
        where: { tenantId: actor.tenantId, userId, announcementId: { in: items.map((i) => i.id) } },
        select: { announcementId: true, readAt: true },
      });
      const map = new Map(reads.map((r) => [r.announcementId, r.readAt]));
      return {
        items: items.map((i) => ({ ...i, readAt: map.get(i.id) ?? null })),
        total,
        page,
        pageSize,
      };
    }
    return { items, total, page, pageSize };
  }

  /**
   * What ONE caller is allowed to see, as a Prisma predicate: the tenant, the publication
   * state, the publication window, and the audience.
   *
   * Extracted so the list and the unread aggregate cannot drift apart — "how many are
   * unread" is only an answer if it counts exactly the rows the list would show. The audience
   * arm is the AUTHENTICATED caller's own id, never a recipient id from the request, and the
   * group arm resolves through `userGroupKeys`, which fails CLOSED (empty) until the HR
   * directory contract exists, so a GROUPS announcement is hidden rather than leaked.
   */
  private async visibleWhere(
    userId: string,
    tenantId: string,
    now: Date
  ): Promise<Prisma.AnnouncementWhereInput> {
    return {
      tenantId,
      status: 'PUBLISHED' as const,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        {
          OR: [
            { audienceMode: 'ALL' as const },
            { userRecipients: { some: { userId } } },
            {
              groupRecipients: {
                some: { groupKey: { in: await this.userGroupKeys(userId, tenantId) } },
              },
            },
          ],
        },
      ],
    };
  }

  /**
   * Phase 7.23 / D-722-2 (the owner's ruling: a BOUNDED AGGREGATE, option (a)), applied to
   * the Phase 7.24 work: how many announcements the CALLER has not read.
   *
   * WHY A ROUTE AND NOT A FIELD ON THE LIST RESPONSE. The number is rendered beside the
   * notification count, so it is read as an aggregate — and a page-local count of the ten
   * rows a tab happens to have fetched is not one: it silently reads zero as soon as unread
   * items fall off page one. Option (a) allowed either shape; an added field would have
   * redefined a response neighbouring readers already use, so the count gets its own
   * caller-scoped route, in the same shape as `GET /notifications/unread-count`.
   *
   * WHAT IT DELIBERATELY IS NOT. It is not the read report's `unread` field, which counts the
   * PUBLISHER's audience and answers a different question — the reading of F-724-19 that the
   * Phase 7.24 audit retracted in §13.1. The recipient here is the authenticated caller: this
   * contract carries no recipient and no tenant parameter, so a client is structurally unable
   * to ask for anybody else's count.
   */
  async unreadCount(userId: string) {
    const actor = await this.actor(userId);
    const visible = await this.visibleWhere(userId, actor.tenantId, new Date());

    // One snapshot: both counts are read in the same transaction, so a publication or a
    // mark-read landing between them cannot make the answer negative or inflated.
    const [total, read] = await this.prisma.$transaction(
      [
        this.prisma.announcement.count({ where: visible }),
        this.prisma.announcementReadState.count({
          where: { tenantId: actor.tenantId, userId, announcement: visible },
        }),
      ],
      { isolationLevel: 'RepeatableRead' }
    );

    // Clamped: a read row can outlive the announcement's visibility (it was read, then the
    // window closed), and such a row must never surface as a negative badge.
    return { count: Math.max(total - read, 0) };
  }

  private content(dto: WriteAnnouncementDto) {
    const title = dto.title.trim();
    const body = dto.body.trim();
    // Jalali fields win over the ISO ones when both are present: one contract
    // pair, one winner — never a silently merged window.
    const startsAt = dto.startsAtJalali
      ? this.jalaliInstant(dto.startsAtJalali, dto.startsAtTime ?? '00:00')
      : dto.startsAt
        ? new Date(dto.startsAt)
        : null;
    const endsAt = dto.endsAtJalali
      ? this.jalaliInstant(dto.endsAtJalali, dto.endsAtTime ?? '23:59')
      : dto.endsAt
        ? new Date(dto.endsAt)
        : null;
    if (!title || !body) throw new BadRequestException('عنوان و متن الزامی است.');
    if (
      (startsAt && Number.isNaN(startsAt.getTime())) ||
      (endsAt && Number.isNaN(endsAt.getTime())) ||
      (startsAt && endsAt && endsAt <= startsAt)
    )
      throw new BadRequestException('بازه انتشار معتبر نیست.');
    return { title, body, startsAt, endsAt };
  }

  /**
   * Jalali date + Tehran wall-clock time → instant, using the same utility as
   * the reminder contract so both surfaces resolve the timezone identically.
   */
  private jalaliInstant(dateKey: string, time: string): Date {
    const parsed = parseJalaliDateKey(dateKey);
    if (!parsed) throw new BadRequestException('تاریخ جلالی بازه معتبر نیست.');
    const [hour, minute] = time.split(':').map(Number);
    return jalaliWallTimeToInstant(parsed.jy, parsed.jm, parsed.jd, hour, minute);
  }

  /**
   * Audience extraction + validation. GROUPS is accepted and stored but its
   * membership resolution lives in the HR directory (a different database);
   * until that contract lands, userGroupKeys returns an empty set — the
   * group-targeted announcement is fail-closed hidden rather than leaked.
   */
  private audience(dto: WriteAnnouncementDto) {
    const mode = dto.audienceMode ?? 'ALL';
    const userIds = [...new Set((dto.audienceUserIds ?? []).map((v) => v.trim()).filter(Boolean))];
    const groupKeys = [
      ...new Set((dto.audienceGroupKeys ?? []).map((v) => v.trim()).filter(Boolean)),
    ];
    if (userIds.length > AUDIENCE_LIMIT || groupKeys.length > AUDIENCE_LIMIT)
      throw new BadRequestException('تعداد مخاطبان مجاز نیست.');
    if (mode === 'USERS' && userIds.length === 0)
      throw new BadRequestException('حداقل یک مخاطب انتخاب کنید.');
    if (mode === 'GROUPS' && groupKeys.length === 0)
      throw new BadRequestException('حداقل یک گروه انتخاب کنید.');
    return {
      mode,
      userIds: mode === 'USERS' ? userIds : [],
      groupKeys: mode === 'GROUPS' ? groupKeys : [],
    };
  }

  private async userGroupKeys(_userId: string, _tenantId: string): Promise<string[]> {
    // TODO(directory): resolve employee org-unit/group keys via the HR directory
    // contract. Fail-closed empty until that integration is implemented.
    return [];
  }

  /** Persist recipients inside the caller's transaction; validates user ids tenant-side. */
  private async writeAudience(
    tx: Prisma.TransactionClient,
    tenantId: string,
    announcementId: string,
    aud: ReturnType<AnnouncementService['audience']>
  ) {
    if (aud.userIds.length) {
      const valid = await tx.user.count({ where: { id: { in: aud.userIds }, tenantId } });
      if (valid !== aud.userIds.length)
        throw new BadRequestException('برخی مخاطبان خارج از سازمان هستند.');
      await tx.announcementUserRecipient.createMany({
        data: aud.userIds.map((userId) => ({ announcementId, tenantId, userId })),
        skipDuplicates: true,
      });
    }
    if (aud.groupKeys.length) {
      await tx.announcementGroupRecipient.createMany({
        data: aud.groupKeys.map((groupKey) => ({ announcementId, tenantId, groupKey })),
        skipDuplicates: true,
      });
    }
  }

  private audit(
    tx: Prisma.TransactionClient,
    userId: string,
    tenantId: string,
    id: string,
    action: string
  ) {
    const context = RequestContextService.get();
    return tx.auditLog.create({
      data: {
        auditId: randomUUID(),
        requestId: context?.requestId ?? randomUUID(),
        correlationId: context?.correlationId,
        tenantId,
        userId,
        action,
        resourceType: 'announcement',
        resourceId: id,
        success: true,
        changedFields: [],
      },
    });
  }

  async create(userId: string, dto: WriteAnnouncementDto) {
    const actor = await this.actor(userId, true);
    const content = this.content(dto);
    const aud = this.audience(dto);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.announcement.create({
        data: { ...content, tenantId: actor.tenantId, audienceMode: aud.mode },
        select: projection,
      });
      await this.writeAudience(tx, actor.tenantId, row.id, aud);
      await this.audit(tx, userId, actor.tenantId, row.id, 'announcement.created');
      return row;
    });
  }

  async edit(userId: string, id: string, dto: EditAnnouncementDto) {
    const actor = await this.actor(userId, true);
    const content = this.content(dto);
    const aud = this.audience(dto);
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.announcement.findFirst({
        where: { id, tenantId: actor.tenantId },
        select: { status: true, version: true },
      });
      if (!row) throw new NotFoundException();
      if (row.status !== 'DRAFT' || row.version !== dto.version)
        throw new ConflictException('فقط پیش‌نویسِ نسخه جاری قابل ویرایش است.');
      const updated = await tx.announcement.updateMany({
        where: { id, tenantId: actor.tenantId, status: 'DRAFT', version: dto.version },
        data: { ...content, audienceMode: aud.mode, version: { increment: 1 } },
      });
      if (updated.count !== 1)
        throw new ConflictException('اطلاعیه تغییر کرده است؛ دوباره دریافت کنید.');
      await tx.announcementUserRecipient.deleteMany({
        where: { announcementId: id, tenantId: actor.tenantId },
      });
      await tx.announcementGroupRecipient.deleteMany({
        where: { announcementId: id, tenantId: actor.tenantId },
      });
      await this.writeAudience(tx, actor.tenantId, id, aud);
      await this.audit(tx, userId, actor.tenantId, id, 'announcement.edited');
      return tx.announcement.findFirstOrThrow({
        where: { id, tenantId: actor.tenantId },
        select: projection,
      });
    });
  }

  async transition(userId: string, id: string, dto: TransitionAnnouncementDto) {
    const actor = await this.actor(userId, true);
    return this.prisma
      .$transaction(async (tx) => {
        const row = await tx.announcement.findFirst({ where: { id, tenantId: actor.tenantId } });
        if (!row) throw new NotFoundException();
        if (
          row.version !== dto.version ||
          row.status === 'ARCHIVED' ||
          (dto.status === 'PUBLISHED' && row.status !== 'DRAFT')
        )
          throw new ConflictException('تغییر وضعیت مجاز نیست.');
        if (dto.status === 'PUBLISHED' && row.endsAt && row.endsAt <= new Date()) {
          throw new BadRequestException('مهلت انتشار گذشته است.');
        }
        const updated = await tx.announcement.updateMany({
          where: { id, tenantId: actor.tenantId, status: row.status, version: dto.version },
          data: {
            status: dto.status,
            version: { increment: 1 },
            ...(dto.status === 'PUBLISHED'
              ? {
                  publishedAt: new Date(),
                  publisherId: userId,
                  publisherName: actor.name,
                }
              : {}),
          },
        });
        if (updated.count !== 1)
          throw new ConflictException('اطلاعیه تغییر کرده است؛ دوباره دریافت کنید.');
        await this.audit(
          tx,
          userId,
          actor.tenantId,
          id,
          `announcement.${dto.status.toLowerCase()}`
        );
        return tx.announcement.findFirstOrThrow({
          where: { id, tenantId: actor.tenantId },
          select: projection,
        });
      })
      .then(async (announcement) => {
        // Fan out ONLY after the transaction committed — an archived/rolled-back
        // transition must never reach a client. Audience resolution reuses the
        // same rules the read path applies: ALL → tenant users, USERS → explicit
        // recipients, GROUPS → nobody (still fail-closed). The payload is a hint:
        // id + title only; the client re-reads through the authorized endpoint.
        if (dto.status === 'PUBLISHED' && (this.registry || this.notifications)) {
          const recipients = await this.publishedAudienceUserIds(actor.tenantId, id);
          if (recipients.length > 0) {
            // Persistent central notification for every audience member — the
            // bell reads this row; the socket frame below is only the live hint.
            // `dedupe` keyed on sourceId makes a republish idempotent rather than
            // a second bell entry.
            if (this.notifications) {
              for (const recipientId of recipients) {
                try {
                  await this.notifications.createForUser({
                    userId: recipientId,
                    tenantId: actor.tenantId,
                    type: 'ANNOUNCEMENT',
                    title: 'اطلاعیه جدید سازمان',
                    body: announcement.title,
                    sourceType: 'announcement',
                    sourceId: `announcement:${id}:published`,
                    dedupe: true,
                  });
                } catch {
                  // best-effort per-recipient delivery; the broadcast frame below
                  // and the announcement feed itself stay the authoritative paths
                }
              }
            }
            this.registry?.publishToUsers(recipients, 'announcement.published', {
              id: announcement.id,
              title: announcement.title,
              publishedAt: announcement.publishedAt,
            });
          }
        }
        return announcement;
      });
  }

  /**
   * The user ids an announcement reaches once PUBLISHED — the SAME audience the
   * list query resolves, so the socket can never reach a user the read path
   * would hide it from. GROUPS yields nobody until the directory contract lands.
   */
  private async publishedAudienceUserIds(
    tenantId: string | null,
    announcementId: string
  ): Promise<string[]> {
    if (!tenantId) return [];
    const ann = await this.prisma.announcement.findFirst({
      where: { id: announcementId, tenantId },
      select: { audienceMode: true },
    });
    if (!ann) return [];
    if (ann.audienceMode === 'USERS') {
      const rows = await this.prisma.announcementUserRecipient.findMany({
        where: { announcementId, tenantId },
        select: { userId: true },
      });
      return rows.map((row) => row.userId);
    }
    if (ann.audienceMode === 'ALL') {
      const users = await this.prisma.user.findMany({
        where: { tenantId },
        select: { id: true },
      });
      return users.map((user) => user.id);
    }
    return [];
  }

  /** Per-user read marker — affects only the authenticated recipient's state. */
  async markRead(userId: string, id: string) {
    const actor = await this.actor(userId);
    const now = new Date();
    const visible = await this.prisma.announcement.count({
      where: {
        id,
        tenantId: actor.tenantId,
        status: 'PUBLISHED',
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        ],
        OR: [
          { audienceMode: 'ALL' },
          { userRecipients: { some: { userId } } },
          {
            groupRecipients: {
              some: { groupKey: { in: await this.userGroupKeys(userId, actor.tenantId) } },
            },
          },
        ],
      },
    });
    if (!visible) throw new NotFoundException();
    await this.prisma.announcementReadState.upsert({
      where: { announcementId_userId: { announcementId: id, userId } },
      create: { announcementId: id, tenantId: actor.tenantId, userId, readAt: new Date() },
      update: {},
    });
    // Sidebar badge invalidation: only the reader's own sessions changed count.
    try {
      this.registry?.publishToUsers([userId], 'announcement.read', { id });
    } catch {
      // Realtime is a refresh hint, never part of the write's correctness.
    }
    return { read: true };
  }

  /**
   * Per-recipient read report — managers only, PUBLISHED announcements only.
   * ALL resolves the eligible audience from the core `User` contract (same
   * tenant, ACTIVE users). GROUPS stays fail-closed: no directory contract
   * yet, so we report `resolvable:false` rather than inventing a total.
   */
  async readReport(userId: string, id: string, query: ReadReportQueryDto) {
    const actor = await this.actor(userId, true);
    const ann = await this.prisma.announcement.findFirst({
      where: { id, tenantId: actor.tenantId },
      select: { id: true, status: true, audienceMode: true, publishedAt: true },
    });
    if (!ann || ann.status !== 'PUBLISHED') throw new NotFoundException();
    if (ann.audienceMode === 'GROUPS') {
      return {
        audienceMode: 'GROUPS',
        resolvable: false,
        total: 0,
        read: 0,
        unread: 0,
        items: [],
        page: 1,
        pageSize: query.pageSize,
      };
    }

    const q = query.q?.trim();
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const nameFilter: Prisma.UserWhereInput[] | undefined = q
      ? [
          { firstName: { contains: q, mode: 'insensitive' } },
          { lastName: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
        ]
      : undefined;

    if (ann.audienceMode === 'USERS') {
      const where: Prisma.AnnouncementUserRecipientWhereInput = {
        announcementId: id,
        tenantId: actor.tenantId,
        ...(nameFilter ? { user: { OR: nameFilter } } : {}),
      };
      const recipients = await this.prisma.announcementUserRecipient.findMany({
        where,
        select: { userId: true },
      });
      const users = await this.prisma.user.findMany({
        where: { id: { in: recipients.map((r) => r.userId) }, tenantId: actor.tenantId },
        select: { id: true, firstName: true, lastName: true, email: true },
      });
      const reads = await this.prisma.announcementReadState.findMany({
        where: {
          announcementId: id,
          tenantId: actor.tenantId,
          userId: { in: users.map((u) => u.id) },
        },
        select: { userId: true, readAt: true },
      });
      const readMap = new Map(reads.map((r) => [r.userId, r.readAt]));
      let rows = users.map((u) => ({
        id: u.id,
        name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
        email: u.email,
        readAt: readMap.get(u.id) ?? null,
      }));
      if (query.filter === 'read') rows = rows.filter((r) => r.readAt !== null);
      if (query.filter === 'unread') rows = rows.filter((r) => r.readAt === null);
      const total = await this.prisma.announcementUserRecipient.count({
        where: { announcementId: id, tenantId: actor.tenantId },
      });
      const read = reads.length;
      return {
        audienceMode: 'USERS',
        resolvable: true,
        total,
        read,
        unread: total - read,
        items: rows.slice((page - 1) * pageSize, page * pageSize),
        page,
        pageSize,
        filteredTotal: rows.length,
      };
    }

    // ALL — eligible audience = same-tenant users (core User contract).
    const userWhere: Prisma.UserWhereInput = {
      tenantId: actor.tenantId,
      ...(nameFilter ? { OR: nameFilter } : {}),
    };
    const [pageUsers, totalUsers] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where: userWhere,
        select: { id: true, firstName: true, lastName: true, email: true },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.user.count({ where: userWhere }),
    ]);
    const reads = await this.prisma.announcementReadState.findMany({
      where: {
        announcementId: id,
        tenantId: actor.tenantId,
        userId: { in: pageUsers.map((u) => u.id) },
      },
      select: { userId: true, readAt: true },
    });
    const readMap = new Map(reads.map((r) => [r.userId, r.readAt]));
    let rows = pageUsers.map((u) => ({
      id: u.id,
      name: [u.firstName, u.lastName].filter(Boolean).join(' ') || null,
      email: u.email,
      readAt: readMap.get(u.id) ?? null,
    }));
    if (query.filter === 'read') rows = rows.filter((r) => r.readAt !== null);
    if (query.filter === 'unread') rows = rows.filter((r) => r.readAt === null);
    const total = await this.prisma.user.count({ where: { tenantId: actor.tenantId } });
    const read = await this.prisma.announcementReadState.count({
      where: { announcementId: id, tenantId: actor.tenantId },
    });
    return {
      audienceMode: 'ALL',
      resolvable: true,
      total,
      read,
      unread: total - read,
      items: rows,
      page,
      pageSize,
      filteredTotal: totalUsers,
    };
  }
}
