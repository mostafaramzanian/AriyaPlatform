import { Injectable, Logger } from '@nestjs/common';

/**
 * Phase 49F: fan-out abstraction.
 *
 * The domain service never touches sockets. It calls `publishToUsers(...)` with
 * an already-persisted payload, and this registry decides who is currently
 * connected. That boundary is the whole point: replacing the in-process
 * implementation with a multi-node adapter later changes ONLY this file's
 * implementation class — no service, controller or gateway rewrite.
 *
 * Deliberately NOT used here: Redis Pub/Sub, Kafka, Bull, or any external broker.
 * A single Core process owns its own connections, and a message is authoritative
 * in Postgres before it is ever published, so a dropped fan-out degrades to a
 * client that re-reads over HTTP — never to lost data.
 */

/** One live socket, reduced to what fan-out actually needs. */
export interface RegisteredConnection {
  /** Sends one already-serialised frame. Implemented by the gateway. */
  send(frame: string): void;
  /** True while the socket can still accept frames. */
  isOpen(): boolean;
}

export interface ConnectionRegistryPort {
  register(userId: string, connectionId: string, connection: RegisteredConnection): void;
  unregister(userId: string, connectionId: string): void;
  /** True when the user has at least one live connection. */
  isOnline(userId: string): boolean;
  /**
   * When the user's LAST connection closed — the «آخرین بازدید» the UI shows.
   * Null while online or never seen in this process; in-memory by design, so a
   * restart simply reports no last-seen rather than a stale one.
   */
  lastSeenAt(userId: string): Date | null;
  /** Filters a candidate list down to those currently connected. */
  onlineAmong(userIds: string[]): string[];
  /**
   * Publishes one event to every live connection of every listed user.
   * Returns the number of frames actually written.
   */
  publishToUsers(userIds: string[], event: string, payload: unknown): number;
}

export const CONNECTION_REGISTRY = 'CONNECTION_REGISTRY';

@Injectable()
export class InProcessConnectionRegistry implements ConnectionRegistryPort {
  private readonly logger = new Logger(InProcessConnectionRegistry.name);

  /**
   * userId -> connectionId -> connection.
   *
   * A user may hold several connections (multiple tabs/devices), so presence is
   * "at least one live socket" rather than a boolean flag that a second tab
   * closing would wrongly clear.
   */
  private readonly connections = new Map<string, Map<string, RegisteredConnection>>();

  /** userId -> the moment their last live connection closed. */
  private readonly lastSeen = new Map<string, Date>();

  register(userId: string, connectionId: string, connection: RegisteredConnection): void {
    if (!userId || !connectionId) return;

    let perUser = this.connections.get(userId);
    if (!perUser) {
      perUser = new Map<string, RegisteredConnection>();
      this.connections.set(userId, perUser);
    }
    perUser.set(connectionId, connection);
  }

  unregister(userId: string, connectionId: string): void {
    const perUser = this.connections.get(userId);
    if (!perUser) return;

    perUser.delete(connectionId);
    // Drop the outer entry too, so `isOnline` never reports true for an empty
    // map and the structure cannot grow unbounded across reconnect churn.
    if (perUser.size === 0) {
      this.connections.delete(userId);
      // The LAST socket just closed — this is the user's last-seen moment.
      this.lastSeen.set(userId, new Date());
    }
  }

  lastSeenAt(userId: string): Date | null {
    // Online users have no "last seen" — the map holds only fully-offline rows.
    return this.isOnline(userId) ? null : (this.lastSeen.get(userId) ?? null);
  }

  isOnline(userId: string): boolean {
    const perUser = this.connections.get(userId);
    if (!perUser) return false;

    for (const connection of perUser.values()) {
      if (connection.isOpen()) return true;
    }
    return false;
  }

  onlineAmong(userIds: string[]): string[] {
    return userIds.filter((userId) => this.isOnline(userId));
  }

  publishToUsers(userIds: string[], event: string, payload: unknown): number {
    // Serialise once, not per socket.
    let frame: string;
    try {
      frame = JSON.stringify({ event, data: payload });
    } catch (err) {
      this.logger.warn({ err, event }, 'Failed serialising messaging frame');
      return 0;
    }

    // Phase 7.24 (F-724-08): every production caller discards this method's return value,
    // which made the delivery outcome unobservable. The counts below are gathered here —
    // the ONE point every publisher funnels through — and reported once per publish.
    let delivered = 0;
    let attempted = 0;
    let failed = 0;
    let reaped = 0;

    // A user may appear twice in the input (e.g. duplicated member row); the Set
    // keeps every socket from receiving the same event twice.
    for (const userId of new Set(userIds)) {
      const perUser = this.connections.get(userId);
      if (!perUser) continue;

      for (const [connectionId, connection] of perUser) {
        if (!connection.isOpen()) {
          // Reap sockets that closed without firing their handler.
          perUser.delete(connectionId);
          reaped += 1;
          continue;
        }

        attempted += 1;
        try {
          connection.send(frame);
          delivered += 1;
        } catch (err) {
          // A failed write is never fatal: the message is already committed and
          // the client will recover it on reconnect.
          this.logger.debug({ err, event }, 'Dropped messaging frame for a closed socket');
          failed += 1;
          perUser.delete(connectionId);
        }
      }

      if (perUser.size === 0) this.connections.delete(userId);
    }

    this.reportOutcome(event, {
      audience: new Set(userIds).size,
      attempted,
      delivered,
      failed,
      reaped,
    });

    return delivered;
  }

  /**
   * Phase 7.24 (F-724-08): reports one publish's outcome, and nothing else.
   *
   * WHAT EACH LEVEL MEANS, AND WHY THE QUIET CASES ARE QUIET. An offline recipient is the
   * NORMAL state of this platform — most users have no socket open most of the time — so
   * "nobody was connected" is a `debug` fact, never a warning: warning on it would bury the
   * real signal under routine noise. What warrants a warning is the case an operator
   * cannot otherwise see: a frame was handed to an OPEN socket and the transport refused it
   * (`failed`), so this publish reached fewer sockets than it tried to. That is the
   * "silent loss is invisible" half of the finding.
   *
   * WHAT THIS MUST NOT BE READ AS. Zero connected sockets is NOT evidence that a durable
   * notification was lost: the row is committed in Postgres before anything is published
   * (see the class comment and every caller), and an offline client reads it over HTTP.
   * Offline delivery and durable creation are different concerns, and this line reports
   * only the first.
   *
   * NO USER IDS, NO TENANT IDS, NO PAYLOAD. The counts and the event name are the whole
   * record: a fan-out log is a hot path where an id would leak personal data into the
   * log stream for no diagnostic gain.
   */
  private reportOutcome(
    event: string,
    outcome: {
      audience: number;
      attempted: number;
      delivered: number;
      failed: number;
      reaped: number;
    },
  ): void {
    const { audience, attempted, delivered, failed, reaped } = outcome;

    if (audience === 0) {
      this.logger.debug({ event, audience }, 'Publish skipped: the audience is empty');
      return;
    }

    if (attempted === 0) {
      this.logger.debug(
        { event, audience, attempted, reaped },
        'Publish reached no connected socket (recipients are offline)',
      );
      return;
    }

    if (failed > 0) {
      this.logger.warn(
        { event, audience, attempted, delivered, failed, reaped },
        'Publish wrote fewer frames than it attempted',
      );
      return;
    }

    this.logger.debug(
      { event, audience, attempted, delivered, reaped },
      'Publish delivered to every connected socket',
    );
  }
}
