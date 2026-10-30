import { Injectable, Logger } from '@nestjs/common';
import { NotificationPublisher } from '../../notifications/notification.publisher';
import { NotificationService } from '../../notifications/notification.service';
import { HrActor } from './hr-actor';

export type MissionNotificationKind =
  | 'mission.submitted'
  | 'mission.resubmitted'
  | 'mission.approved'
  | 'mission.rejected'
  | 'mission.correction'
  | 'mission.next_approver';

/**
 * The bounded set of Core `NotificationType` categories, mirrored as string literals.
 *
 * WHY IT IS NOT IMPORTED. `hr-isolation.spec.ts` (rule 2 — "never obtains a Core
 * database handle") forbids every file in this module from importing Core's generated
 * client (`src/generated/core-client`), and `NotificationType` is declared there. The
 * Core enum is a CLOSED union of these exact four strings (`prisma/core/schema.prisma`,
 * `enum NotificationType`), so a literal mirror is structurally identical at the call
 * site: passing it to `NotificationService.createForUser` type-checks against the real
 * contract, and a new Core category would surface as a compile question here rather
 * than silently drifting. Commerce reached the same conclusion for the same reason
 * (`commerce-notification.gateway.ts`, gate I9).
 */
export type HrUserNotificationType = 'SYSTEM' | 'SECURITY' | 'ANNOUNCEMENT' | 'INFORMATION';

/**
 * The content of ONE user-addressed notification — the caller's words, never this
 * gateway's. `sourceType`/`sourceId` are Core's plain, non-FK back-reference to the HR
 * entity that produced the notification, so the row stays traceable to its
 * authoritative `MissionRequest`.
 */
export interface HrUserNotificationContent {
  readonly type: HrUserNotificationType;
  readonly title: string;
  readonly body: string;
  readonly sourceType?: string | null;
  readonly sourceId?: string | null;
}

/**
 * Phase 55 / Phase 7.24 F-724-03 (B-724-3): the HR notification boundary — TWO SURFACES,
 * ONE DOOR.
 *
 * WHY THE SECOND SURFACE EXISTS
 * -----------------------------
 * This class used to publish Mission domain events to RabbitMQ and stop there, on the
 * documented assumption that "a consumer in Core" would create the in-app notifications.
 * The Phase 7.24 audit (§12.2, F-724-03) established that no such consumer exists in this
 * repository: nothing binds the `mission.*` routing keys, so a mission decision produced
 * NO Notification-Centre row, no unread increment and no `notification.created` frame —
 * the approver queue refresh was the only signal that an act had happened.
 *
 * THE TRANSPORT SURFACE (`notify` and the six typed wrappers) IS UNCHANGED — same event
 * names, same envelope (tenant and correlation from the actor, `emittedAt` produced
 * here), same employee-id recipient list, and still a no-op warning when no broker is
 * configured. It stays because it is the module's domain-event contract and the record
 * of what HR announced; deleting apparently-unused code would erase that record without
 * delivering anything.
 *
 * THE USER-ADDRESS SURFACE (`notifyUsers`) is the delivery path that actually exists:
 * Core's in-process Notification Center contract `NotificationService.createForUser` —
 * the same door the Commerce gateway (GAP-9) and the calendar reminder dispatcher
 * already use, and the ONLY server-side creation path (no HTTP route reaches it).
 * Deliberately NOT a second consumer for `mission.*`: that would deliver every event
 * twice, so this fix adds no broker, no queue and no service.
 *
 * Mission state is never rolled back by a notification failure: `createForUser` errors
 * are reported and swallowed in `notifyUsers`, after the business transition committed.
 */
@Injectable()
export class HrNotificationGateway {
  private readonly logger = new Logger(HrNotificationGateway.name);

  constructor(
    private readonly publisher: NotificationPublisher,
    private readonly notifications: NotificationService
  ) {}

  /**
   * Emit a Mission domain event. The recipient list is carried in the payload
   * as employee ids; the downstream consumer resolves user ids and creates
   * tenant-scoped notifications.
   */
  async notify(
    actor: HrActor,
    kind: MissionNotificationKind,
    input: {
      missionRequestId: string;
      employeeId: string;
      recipientEmployeeIds: readonly string[];
      reason?: string | null;
    }
  ): Promise<void> {
    await this.publisher.publish(kind, {
      correlationId: actor.correlationId ?? actor.requestId,
      tenantId: actor.tenantId,
      missionRequestId: input.missionRequestId,
      employeeId: input.employeeId,
      recipientEmployeeIds: [...input.recipientEmployeeIds],
      reason: input.reason ?? null,
      emittedAt: new Date().toISOString(),
    });
  }

  /**
   * Create ONE in-app Notification Center row per distinct recipient — the USER-ADDRESS
   * surface (F-724-03).
   *
   * THE CONTRACT, STATED SO A CALLER CANNOT MISUSE IT:
   *  - `recipientUserIds` are exact Core user ids the CALLER already resolved from
   *    authoritative HR state (the employee → linked login relationship, under the
   *    actor's tenant). An empty list is a NO-OP, not an error: a transition with nobody
   *    to tell simply tells nobody, and inventing a recipient is the one thing this path
   *    must never do;
   *  - duplicates collapse HERE, at this boundary: one logical transition yields at most
   *    one notification per user, no matter how many domain paths named them;
   *  - `actor.tenantId` travels as Core's tenant ASSERTION: Core refuses a recipient
   *    whose own tenant differs, and snapshots the recipient's own tenant, so a
   *    cross-tenant row cannot be written even if a caller passed the wrong id;
   *  - the AUDIENCE is the caller's, and this boundary neither invents nor drops one: the
   *    mission callers pass the very recipient list the transport payload publishes, so
   *    what is stored can never name different people than what was announced;
   *  - a failure (unknown recipient, tenant mismatch, unprintable content) is logged
   *    with identifiers only and NEVER thrown: by the time this runs the mission
   *    transition has committed and cannot be repeated, so failing the request now would
   *    report a committed business act as failed over an absent alert.
   *
   * `notification.created` is emitted by `createForUser` itself, to the recipient's own
   * connections alone — this method composes no frame and publishes nothing.
   */
  async notifyUsers(
    actor: HrActor,
    recipientUserIds: readonly string[],
    content: HrUserNotificationContent
  ): Promise<void> {
    const recipients = [
      ...new Set(
        recipientUserIds.filter((userId) => typeof userId === 'string' && userId.length > 0)
      ),
    ];
    if (recipients.length === 0) return;

    for (const recipientUserId of recipients) {
      try {
        await this.notifications.createForUser({
          userId: recipientUserId,
          // The actor's tenant as an assertion, never as a placement override: Core
          // snapshots the RECIPIENT's tenant and refuses a mismatch.
          tenantId: actor.tenantId,
          type: content.type,
          title: content.title,
          body: content.body,
          sourceType: content.sourceType ?? null,
          sourceId: content.sourceId ?? null,
        });
      } catch (err) {
        // Identifiers only — never the title/body, which are business content.
        this.logger.warn(
          {
            stage: 'hr.notification.user.failed',
            recipientUserId,
            sourceType: content.sourceType ?? null,
            sourceId: content.sourceId ?? null,
            err: err instanceof Error ? err.message : String(err),
          },
          'HR user notification was not created; the business transition is unaffected'
        );
      }
    }
  }

  async notifySubmitted(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string,
    approverEmployeeIds: readonly string[]
  ): Promise<void> {
    return this.notify(actor, 'mission.submitted', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: approverEmployeeIds,
    });
  }

  async notifyResubmitted(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string,
    approverEmployeeIds: readonly string[]
  ): Promise<void> {
    return this.notify(actor, 'mission.resubmitted', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: approverEmployeeIds,
    });
  }

  async notifyApproved(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string
  ): Promise<void> {
    return this.notify(actor, 'mission.approved', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: [employeeId],
    });
  }

  async notifyRejected(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string,
    reason: string | null
  ): Promise<void> {
    return this.notify(actor, 'mission.rejected', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: [employeeId],
      reason,
    });
  }

  async notifyCorrection(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string,
    reason: string | null
  ): Promise<void> {
    return this.notify(actor, 'mission.correction', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: [employeeId],
      reason,
    });
  }

  async notifyNextApprover(
    actor: HrActor,
    missionRequestId: string,
    employeeId: string,
    approverEmployeeIds: readonly string[]
  ): Promise<void> {
    return this.notify(actor, 'mission.next_approver', {
      missionRequestId,
      employeeId,
      recipientEmployeeIds: approverEmployeeIds,
    });
  }
}

/**
 * The Core-side reference every Mission notification carries back to its own row: the
 * module-scoped dotted spelling `calendar.reminder` already uses (`reminder.service.ts`),
 * and a value `NotificationService.assertSourceRef` accepts. `sourceId` is the
 * `MissionRequest` id, so a notification is traceable to the act that produced it —
 * without a second table, a foreign key or a new column.
 */
export const MISSION_NOTIFICATION_SOURCE_TYPE = 'hr.mission';

/**
 * The wording of each Mission notification, keyed by the event it announces.
 *
 * WHY THE COPY LIVES NEXT TO THE EVENT NAMES: the six kinds above are this module's
 * CLOSED Mission notification taxonomy, and both Mission services emit `approved` and
 * `rejected` (the policy's automatic path and a human decision) — one definition per
 * event is what keeps those two from drifting into two sentences for one fact. The copy
 * is addressed to the event's own recipient: the approver for a submission, the requester
 * for a decision, exactly as the transport payload's `recipientEmployeeIds` already says.
 *
 * Persian and plain text, matching the rest of the HR surface (`hr-inbox.sources.ts`) and
 * the Notification Centre UI. No markup: `NotificationService` refuses `<`/`>` rather
 * than escaping them. A decider's reason is appended only when one was stated, because a
 * reason is a sentence a PERSON wrote — the row never supplies one of its own.
 */
const MISSION_NOTIFICATION_COPY: Record<
  MissionNotificationKind,
  { title: string; body: string }
> = {
  'mission.submitted': {
    title: 'درخواست مأموریت در انتظار تأیید شما',
    body: 'درخواست مأموریت برای تأیید در صف شما قرار گرفت.',
  },
  'mission.resubmitted': {
    title: 'درخواست مأموریت اصلاح‌شده در انتظار تأیید شما',
    body: 'درخواست مأموریت پس از اصلاح دوباره برای تأیید در صف شما قرار گرفت.',
  },
  'mission.approved': {
    title: 'مأموریت شما تأیید شد',
    body: 'درخواست مأموریت شما تأیید شد.',
  },
  'mission.rejected': {
    title: 'مأموریت شما رد شد',
    body: 'درخواست مأموریت شما رد شد.',
  },
  'mission.correction': {
    title: 'مأموریت شما نیازمند اصلاح است',
    body: 'درخواست مأموریت شما برای اصلاح به شما بازگشت.',
  },
  'mission.next_approver': {
    title: 'درخواست مأموریت در انتظار تأیید شما',
    body: 'درخواست مأموریت پس از تأیید مرحله پیشین در صف تأیید شما قرار گرفت.',
  },
};

/**
 * The content of one Mission notification: the event's own wording, Core's `INFORMATION`
 * category (the category every workflow notice already uses — a mission decision is not a
 * system fault, a security event or an announcement), and the request it is about.
 *
 * A stated reason is appended verbatim, trimmed. A reason the notification contract
 * cannot carry — over Core's body bound, or containing markup — is refused by Core,
 * reported and swallowed by `notifyUsers`: the decision stands, and its absence from the
 * Centre is the only consequence.
 */
export function missionNotificationContent(
  kind: MissionNotificationKind,
  missionRequestId: string,
  reason?: string | null
): HrUserNotificationContent {
  const copy = MISSION_NOTIFICATION_COPY[kind];
  const stated = typeof reason === 'string' ? reason.trim() : '';

  return {
    type: 'INFORMATION',
    title: copy.title,
    body: stated.length > 0 ? `${copy.body} دلیل: ${stated}` : copy.body,
    sourceType: MISSION_NOTIFICATION_SOURCE_TYPE,
    sourceId: missionRequestId,
  };
}
