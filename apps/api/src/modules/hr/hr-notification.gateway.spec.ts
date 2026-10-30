import { ForbiddenException } from '@nestjs/common';
import { NotificationService } from '../../notifications/notification.service';
import {
  HrNotificationGateway,
  MISSION_NOTIFICATION_SOURCE_TYPE,
  missionNotificationContent,
  type MissionNotificationKind,
} from './hr-notification.gateway';

/**
 * Phase 7.24 B-724-3 / F-724-03: the HR notification boundary's own contract.
 *
 * WHAT IS PINNED HERE, AND WHY IT IS THE GATEWAY'S BUSINESS
 * -------------------------------------------------------
 * The RECIPIENT RESOLUTION belongs to the calling Mission service (it derives the ids
 * from the rows its own transition wrote) — but the rules that make those ids SAFE and
 * USEFUL are this file's, and they are the ones a reviewer cannot see at a call site:
 *
 *  1. the exact caller-supplied ids reach Core, in order, deduplicated — one logical
 *     transition can never produce two rows for one user, and a blank id is never a
 *     recipient;
 *  2. the actor's `tenantId` travels as Core's tenant ASSERTION (Core refuses a recipient
 *     whose own tenant differs), which is what keeps tenant isolation Core-enforced;
 *  3. an empty list is a NO-OP, because "no authoritative recipient" must never become an
 *     invented one or an error;
 *  4. a Core refusal is REPORTED and SWALLOWED — the mission transition has already
 *     committed by the time this runs, so an absent alert must not report it as failed;
 *  5. the TRANSPORT surface (AMQP) is unchanged and creates no row of its own: there is
 *     no consumer for `mission.*`, and adding one alongside this path would deliver every
 *     event twice.
 *
 * The Core side of rules 2 and 4 (recipient existence, tenant snapshot, content bounds,
 * `notification.created` fan-out) is `NotificationService`'s contract and is exercised
 * against the real service in `src/notifications/notification.service.spec.ts`.
 */

type PublisherPort = ConstructorParameters<typeof HrNotificationGateway>[0];
type NotificationPort = ConstructorParameters<typeof HrNotificationGateway>[1];

interface CreateForUserInput {
  userId: string;
  tenantId?: string | null;
  type: string;
  title: string;
  body: string;
  sourceType?: string | null;
  sourceId?: string | null;
}

function build() {
  const publisher = { publish: jest.fn().mockResolvedValue(undefined) };
  const notifications = { createForUser: jest.fn() };
  notifications.createForUser.mockImplementation(async (input: CreateForUserInput) => ({
    id: `n-${input.userId}`,
    ...input,
  }));

  const gateway = new HrNotificationGateway(
    publisher as unknown as PublisherPort,
    notifications as unknown as NotificationPort
  );

  return { gateway, publisher, notifications };
}

const actor = {
  tenantId: 'tenant-a',
  userId: 'u-actor',
  requestId: 'request-1',
  correlationId: 'correlation-1',
  ip: '127.0.0.1',
  userAgent: 'jest',
};

/** Every input Core's creation path received, in call order. */
const coreInputs = (notifications: { createForUser: jest.Mock }): CreateForUserInput[] =>
  notifications.createForUser.mock.calls.map((call: unknown[]) => call[0] as CreateForUserInput);

const MISSION_KINDS: readonly MissionNotificationKind[] = [
  'mission.submitted',
  'mission.resubmitted',
  'mission.approved',
  'mission.rejected',
  'mission.correction',
  'mission.next_approver',
];
describe('HrNotificationGateway — the user-addressed surface (F-724-03)', () => {
  it('hands Core the exact recipients, the actor tenant assertion and the caller content', async () => {
    const { gateway, notifications } = build();

    await gateway.notifyUsers(actor, ['owner-1', 'owner-2'], {
      type: 'INFORMATION',
      title: 'مأموریت شما تأیید شد',
      body: 'درخواست مأموریت شما تأیید شد.',
      sourceType: MISSION_NOTIFICATION_SOURCE_TYPE,
      sourceId: 'mr-1',
    });

    expect(coreInputs(notifications)).toEqual([
      {
        userId: 'owner-1',
        // The ASSERTION, from the actor — never a caller-supplied placement.
        tenantId: 'tenant-a',
        type: 'INFORMATION',
        title: 'مأموریت شما تأیید شد',
        body: 'درخواست مأموریت شما تأیید شد.',
        sourceType: 'hr.mission',
        sourceId: 'mr-1',
      },
      {
        userId: 'owner-2',
        tenantId: 'tenant-a',
        type: 'INFORMATION',
        title: 'مأموریت شما تأیید شد',
        body: 'درخواست مأموریت شما تأیید شد.',
        sourceType: 'hr.mission',
        sourceId: 'mr-1',
      },
    ]);
  });

  it('deduplicates recipients at the boundary — one transition, one row per user', async () => {
    const { gateway, notifications } = build();

    // Two routing paths that resolved the same approver, plus a blank id an upstream
    // mapper may leave behind: none of them may become a second row.
    await gateway.notifyUsers(actor, ['owner-1', 'owner-1', '', 'owner-1', 'owner-2'], {
      type: 'INFORMATION',
      title: 'ت',
      body: 'ب',
    });

    expect(coreInputs(notifications).map((input) => input.userId)).toEqual(['owner-1', 'owner-2']);
  });

  it('is a no-op when no authoritative recipient exists', async () => {
    const { gateway, notifications } = build();

    await gateway.notifyUsers(actor, [], { type: 'INFORMATION', title: 'ت', body: 'ب' });
    await gateway.notifyUsers(actor, ['', ''], { type: 'INFORMATION', title: 'ت', body: 'ب' });

    // No invented recipient, no error, no call.
    expect(notifications.createForUser).not.toHaveBeenCalled();
  });

  it('states a null source reference rather than an undefined one', async () => {
    const { gateway, notifications } = build();

    await gateway.notifyUsers(actor, ['owner-1'], { type: 'SYSTEM', title: 'ت', body: 'ب' });

    // Core normalises a missing reference to null; passing null keeps the call shape
    // explicit instead of relying on that.
    expect(coreInputs(notifications)[0]).toMatchObject({ sourceType: null, sourceId: null });
  });
});

describe('HrNotificationGateway — refusals and the transport surface', () => {
  it('never fails the business operation: a Core refusal is reported, not thrown', async () => {
    const { gateway, notifications } = build();
    notifications.createForUser
      // The first recipient is refused exactly as Core refuses a cross-tenant recipient.
      .mockRejectedValueOnce(new ForbiddenException('Notification tenant does not match'))
      .mockImplementationOnce(async (input: CreateForUserInput) => ({ id: 'n-2', ...input }));

    await expect(
      gateway.notifyUsers(actor, ['foreign-tenant-user', 'owner-2'], {
        type: 'INFORMATION',
        title: 'ت',
        body: 'ب',
      })
    ).resolves.toBeUndefined();

    // The refused recipient did not stop the next one: every recipient is attempted.
    expect(coreInputs(notifications).map((input) => input.userId)).toEqual([
      'foreign-tenant-user',
      'owner-2',
    ]);
  });

  it('keeps the transport envelope unchanged and creates no row of its own', async () => {
    const { gateway, publisher, notifications } = build();

    await gateway.notifySubmitted(actor, 'mr-1', 'e-owner', ['e-approver']);

    expect(publisher.publish).toHaveBeenCalledWith('mission.submitted', {
      // Actor-owned fields are applied by the gateway, not trusted from a payload.
      correlationId: 'correlation-1',
      tenantId: 'tenant-a',
      missionRequestId: 'mr-1',
      employeeId: 'e-owner',
      recipientEmployeeIds: ['e-approver'],
      reason: null,
      emittedAt: expect.any(String),
    });

    // The event stream records what HR announced; it is NOT a delivery path.
    expect(notifications.createForUser).not.toHaveBeenCalled();
  });
});

describe('HrNotificationGateway — the Mission copy', () => {
  it('gives every mission event one INFORMATION, plain-text row that points at its request', () => {
    const contents = MISSION_KINDS.map((kind) => missionNotificationContent(kind, 'mr-1'));

    expect(contents.map((content) => content.type)).toEqual(MISSION_KINDS.map(() => 'INFORMATION'));
    expect(contents.map((content) => content.sourceType)).toEqual(
      MISSION_KINDS.map(() => MISSION_NOTIFICATION_SOURCE_TYPE)
    );
    expect(contents.map((content) => content.sourceId)).toEqual(MISSION_KINDS.map(() => 'mr-1'));

    for (const content of contents) {
      expect(`${content.title}${content.body}`).not.toMatch(/[<>]/);
      // Localised: the Persian copy the Notification Centre and the HR inbox render.
      expect(content.title).toMatch(/[\u0600-\u06FF]/);
      expect(content.body).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it('names the fact each event states, so a decision never reads like a submission', () => {
    expect(missionNotificationContent('mission.submitted', 'mr-1').title).toBe(
      'درخواست مأموریت در انتظار تأیید شما'
    );
    expect(missionNotificationContent('mission.resubmitted', 'mr-1').title).toBe(
      'درخواست مأموریت اصلاح‌شده در انتظار تأیید شما'
    );
    expect(missionNotificationContent('mission.approved', 'mr-1').title).toBe(
      'مأموریت شما تأیید شد'
    );
    expect(missionNotificationContent('mission.rejected', 'mr-1').title).toBe(
      'مأموریت شما رد شد'
    );
    expect(missionNotificationContent('mission.correction', 'mr-1').title).toBe(
      'مأموریت شما نیازمند اصلاح است'
    );
    expect(missionNotificationContent('mission.next_approver', 'mr-1').title).toBe(
      'درخواست مأموریت در انتظار تأیید شما'
    );
  });

  it('appends the stated reason verbatim, and adds none when nobody stated one', () => {
    expect(missionNotificationContent('mission.rejected', 'mr-1', '  خارج از بودجه  ').body).toBe(
      'درخواست مأموریت شما رد شد. دلیل: خارج از بودجه'
    );
    expect(
      missionNotificationContent('mission.correction', 'mr-1', 'تاریخ پایان اشتباه است').body
    ).toBe('درخواست مأموریت شما برای اصلاح به شما بازگشت. دلیل: تاریخ پایان اشتباه است');

    // A blank or absent reason is "no reason", exactly as the domain validator reads it —
    // never an empty "دلیل:" suffix.
    expect(missionNotificationContent('mission.rejected', 'mr-1', '   ').body).toBe(
      'درخواست مأموریت شما رد شد.'
    );
    expect(missionNotificationContent('mission.rejected', 'mr-1', null).body).toBe(
      'درخواست مأموریت شما رد شد.'
    );
    expect(missionNotificationContent('mission.rejected', 'mr-1').body).toBe(
      'درخواست مأموریت شما رد شد.'
    );
  });
});

describe('HrNotificationGateway over Core’s real creation path', () => {
  it('persists the row Core owns and emits notification.created to that recipient alone', async () => {
    const stored: Record<string, unknown>[] = [];
    const rows = {
      // The recipient Core loads before it writes anything.
      user: { findUnique: jest.fn(async () => ({ id: 'u-owner', tenantId: 'tenant-a' })) },
      notification: {
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
          const row = {
            id: 'n-1',
            readAt: null,
            createdAt: new Date('2026-10-27T00:00:00.000Z'),
            ...args.data,
          };
          stored.push(row);
          return row;
        }),
      },
    };
    const registry = { publishToUsers: jest.fn() };
    const core = new NotificationService(rows as never, registry as never);
    const gateway = new HrNotificationGateway(
      { publish: jest.fn() } as unknown as PublisherPort,
      core
    );

    await gateway.notifyUsers(
      actor,
      ['u-owner'],
      missionNotificationContent('mission.approved', 'mr-1')
    );

    // The row the Notification Centre reads: Core snapshots the RECIPIENT's tenant, and
    // the mission reference travels with it.
    expect(stored).toMatchObject([
      {
        userId: 'u-owner',
        tenantId: 'tenant-a',
        type: 'INFORMATION',
        title: 'مأموریت شما تأیید شد',
        sourceType: 'hr.mission',
        sourceId: 'mr-1',
      },
    ]);

    // The live frame, addressed to the recipient's own connections only — never a
    // broadcast, so the read edge cannot leak.
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers).toHaveBeenCalledWith(
      ['u-owner'],
      'notification.created',
      expect.objectContaining({ id: 'n-1', sourceType: 'hr.mission', sourceId: 'mr-1' })
    );
  });
});