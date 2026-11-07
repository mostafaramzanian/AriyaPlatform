/**
 * Phase 7.28 §B — the run-scoped socket harness for the 49F suite.
 *
 * WHY THIS IS A MODULE AND NOT INLINE IN THE SPEC
 * ----------------------------------------------
 * The teardown Phase 7.27 needed had to hold on the FAILURE paths, and a failure path cannot be
 * exercised by the test that is failing. So the two mechanisms the suite depends on live here,
 * behind interfaces a fake can implement, and are tested directly in
 * `messaging-socket-harness.spec.ts` with no database, no server and no application:
 *
 *   * `SocketRunRegistry` — every socket a run opens is registered, so cleanup is scoped to THAT
 *     run. Closing is awaited with a bound, one failing socket cannot stop the others, closing an
 *     already-closed socket is a no-op, and a second `destroyAll` is a no-op too.
 *   * `openSocket` — a harness whose pending waiters are tied to the socket's life. A waiter left
 *     behind by a failed assertion is rejected and its timer cleared when the socket dies, instead
 *     of holding the event loop (or the test) for the rest of its timeout.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * -------------------------------
 * It never enumerates processes, never walks a global registry, never reaches outside the run's own
 * handles and never calls `process.exit`. The only things it closes are the handles handed to
 * `add()`; the only thing it terminates is a socket whose graceful close did not complete inside
 * the bound.
 */
import { WebSocket } from 'ws';
import {
  MESSAGING_SUBPROTOCOL,
  MESSAGING_TICKET_PROTOCOL_PREFIX,
} from '../../src/messaging/socket-ticket.protocol';

/**
 * The subprotocol list a handshake offers: the application protocol first, then the ticket.
 *
 * The order is the contract, and the reason this helper exists rather than every suite
 * composing the array by hand: `ws` echoes the FIRST offered protocol unless a selection hook
 * is installed, and the ticket being last is what keeps it out of the `101` response header
 * even if that hook is ever lost.
 */
export function socketProtocols(ticket?: string): string[] {
  if (ticket === undefined) return [MESSAGING_SUBPROTOCOL];
  return [MESSAGING_SUBPROTOCOL, `${MESSAGING_TICKET_PROTOCOL_PREFIX}${ticket}`];
}

/**
 * Mints ONE ticket over authenticated HTTP, exactly as a browser client does.
 *
 * Node's global `fetch` rather than a suite's HTTP client: a suite that is about to open a
 * socket already knows its port, and routing the exchange through here means no suite has a
 * reason to hold a WebSocket credential again — the access token stops at this call, and
 * what the socket receives is a value that dies with the handshake it is used for.
 */
export async function issueSocketTicket(options: {
  port: number;
  accessToken: string;
  host?: string;
  path?: string;
  /**
   * Headers a suite's own HTTP auth needs on top of the bearer token. A trimmed test graph that
   * replaces the guard chain (reading `x-user-id`, say) still has to reach the route the same
   * way its other calls do; the socket handshake that follows is unaffected.
   */
  extraHeaders?: Record<string, string>;
}): Promise<string> {
  const host = options.host ?? '127.0.0.1';
  const path = options.path ?? '/api/v1/messaging/socket-tickets';

  const response = await fetch(`http://${host}:${options.port}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${options.accessToken}`,
      'content-type': 'application/json',
      ...options.extraHeaders,
    },
  });

  if (!response.ok) {
    throw new Error(`Socket ticket issuance failed with HTTP ${response.status}`);
  }

  const body = (await response.json()) as { ticket?: unknown };
  if (typeof body.ticket !== 'string' || body.ticket.length === 0) {
    throw new Error('Socket ticket issuance returned no ticket');
  }

  return body.ticket;
}

/** One server→client frame, as it arrived. */
export interface SocketFrame {
  event: string;
  data: unknown;
}

/** Client→server frame names the suite drives. Kept here so both files name them once. */
export type ClientEventName =
  | 'conversation.subscribe'
  | 'conversation.unsubscribe'
  | 'message.send'
  | 'message.read'
  | 'typing.start'
  | 'typing.stop';

/**
 * A frame's payload map: event name → payload type.
 *
 * `object`, not `Record<string, unknown>`: an interface that names its events explicitly (with NO
 * index signature) is the stricter and more useful shape, and requiring an index signature would
 * force every suite to weaken its contract just to satisfy a constraint — while also making
 * `keyof M` include `number`, which is the very thing that hid a real error in the 49F spec.
 */
export type PayloadMap = object;

/** A handle the registry can close. `isOpen` and `close` are the whole contract. */
export interface ClosableHandle {
  /** Identifies the handle in reports. Never interpreted. */
  readonly label: string;
  /** False when the resource is already gone — cleanup must then not wait for it. */
  isOpen(): boolean;
  /**
   * Requests shutdown and resolves once the resource is closed.
   *
   * MUST resolve (not reject) for a resource that was already closed: a double close is not a
   * failure, and a rejection here would be reported as one.
   */
  close(): Promise<void>;
  /** Last resort, used only after `close()` exceeded the bound. Synchronous by design. */
  forceClose?(): void;
}

/** What one `destroyAll` did — counted, so "nothing to do" is distinguishable from "all closed". */
export interface SocketTeardownReport {
  /** Handles this call actually closed. */
  closed: number;
  /** Handles that were already closed when the call started. */
  alreadyClosed: number;
  /** Handles whose close failed or exceeded the bound, with the reason. */
  failures: { label: string; reason: string }[];
}

const DEFAULT_CLOSE_TIMEOUT_MS = 2000;

/**
 * The set of handles one run owns.
 *
 * Deliberately a plain object with a Map: no timers of its own, no process handling, nothing that
 * could outlive the run or reach a resource it was not given.
 */
export class SocketRunRegistry {
  private readonly handles = new Map<string, ClosableHandle>();

  get size(): number {
    return this.handles.size;
  }

  get labels(): string[] {
    return [...this.handles.keys()];
  }

  add(handle: ClosableHandle): void {
    this.handles.set(handle.label, handle);
  }

  remove(label: string): void {
    this.handles.delete(label);
  }

  /**
   * Closes every handle, then forgets all of them — whether or not their close succeeded.
   *
   * Ordering is the policy: a snapshot is taken first, so a handle whose close removes another
   * cannot make this loop skip an entry; each handle is closed inside its own `try`, so one failure
   * never prevents the next close; and every failure is REPORTED rather than thrown, because a
   * teardown error must not replace the assertion failure that caused the teardown.
   */
  async destroyAll(options: { timeoutMs?: number } = {}): Promise<SocketTeardownReport> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
    const report: SocketTeardownReport = { closed: 0, alreadyClosed: 0, failures: [] };

    const snapshot = [...this.handles.values()];
    this.handles.clear();

    for (const handle of snapshot) {
      if (!handle.isOpen()) {
        report.alreadyClosed += 1;
        continue;
      }

      try {
        await withTimeout(handle.close(), timeoutMs, handle.label);
        report.closed += 1;
      } catch (err) {
        report.failures.push({
          label: handle.label,
          reason: err instanceof Error ? err.message : String(err),
        });

        // A socket that would not say goodbye is terminated, and ITS OWN close path still runs — so
        // the registry entry, the presence transition and the waiters are torn down exactly once,
        // by the code that owns them.
        try {
          handle.forceClose?.();
        } catch {
          /* already destroyed, or the transport refused; the failure above is the record */
        }
      }
    }

    return report;
  }
}

/** Bounds any awaited close, so one unresponsive handle cannot hold the whole teardown open. */
function withTimeout(work: Promise<void>, timeoutMs: number, label: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} did not close within ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  return Promise.race([work, bound]).then(
    (value) => {
      if (timer) clearTimeout(timer);
      return value;
    },
    (err: Error) => {
      if (timer) clearTimeout(timer);
      throw err;
    },
  );
}

/**
 * Process-local counters for the things that actually leak: timers and waiters.
 *
 * They exist because "cleanup ran" is not the same claim as "nothing was left". A suite can close
 * every socket and still hold a five-second timeout per aborted wait; these numbers make that
 * visible, and the harness spec asserts they move when waiters are cancelled.
 */
export const harnessStats = {
  waitersCancelled: 0,
  timersCleared: 0,
  socketsDestroyed: 0,
};

/** One waiter inside a harness: what it awaits, and how to fail it. */
interface Waiter {
  event: string;
  settle: (data: unknown) => void;
  fail: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface SocketHarness<M extends PayloadMap> {
  /** The transport, for assertions about ready state or close codes. */
  readonly socket: WebSocket;
  /** Every frame received, in arrival order. */
  readonly events: SocketFrame[];
  /** Resolves with the FIRST frame named `event`; rejects on timeout or if the socket dies. */
  waitFor<K extends keyof M & string>(event: K, timeoutMs?: number): Promise<M[K]>;
  /** Resolves with every frame named `event`, once at least `count` have arrived. */
  waitForFrames<K extends keyof M & string>(
    event: K,
    count: number,
    timeoutMs?: number,
  ): Promise<M[K][]>;
  /** Resolves with the close code and reason once the socket closes. */
  readonly closed: Promise<{ code: number; reason: string }>;
  /** Requests a graceful close. Idempotent; `closed` resolves either way. */
  close(): void;
  /** True once this harness has released its waiters and its socket. */
  readonly destroyed: boolean;
  /** Idempotent, awaited release: waiters cancelled, socket closed. Never throws. */
  destroy(): Promise<void>;
}

export interface OpenSocketOptions {
  /**
   * Absolute ws:// URL. It carries NO credential: the ticket travels in the subprotocol
   * offer, so a URL that still names a token is a suite that has not been migrated.
   */
  url: string;
  /**
   * The ONE-USE ticket to offer, minted over authenticated HTTP (`issueSocketTicket`) just
   * before this call. Omitted only by a suite asserting what a handshake with no ticket does.
   */
  ticket?: string;
  /** The run's registry. The socket is registered BEFORE the handshake finishes. */
  registry: SocketRunRegistry;
  /** Distinguishes sockets in reports. */
  label?: string;
  /** Default `waitFor` budget. */
  defaultWaitMs?: number;
  /** How long the handshake may take before the attempt fails and its socket is closed. */
  openTimeoutMs?: number;
}

let socketSequence = 0;

/**
 * Opens a real socket and wraps it in a harness.
 *
 * Resolves as soon as the socket is OPEN — not once it is authenticated — so a refused handshake
 * stays observable as a close frame (the 4401 assertions depend on it) rather than as a hang.
 *
 * The socket is registered with the run's registry BEFORE the open promise settles, so a rejected
 * handshake, a failed assertion or a thrown setup step all still leave it under the run's cleanup.
 * A handshake that fails is also released HERE, because a rejected attempt that leaves a CONNECTING
 * socket behind is exactly the leak this phase is about.
 */
export function openSocket<M extends PayloadMap>(
  options: OpenSocketOptions,
): Promise<SocketHarness<M>> {
  const {
    url,
    ticket,
    registry,
    label = `socket#${++socketSequence}`,
    defaultWaitMs = 5000,
    openTimeoutMs = 10000,
  } = options;

  // `ws` accepts the subprotocol list as an argument, and the APPLICATION protocol always
  // comes first: `handleProtocols` selects it, so the negotiated protocol is never the
  // ticket. Order is not cosmetic — `ws`'s own default hook echoes the FIRST token offered,
  // which is how a ticket would end up in the `101` response header.
  const socket = new WebSocket(
    url,
    socketProtocols(ticket),
  );
  const events: SocketFrame[] = [];
  const waiters: Waiter[] = [];
  let destroyed = false;

  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.on('close', (code, reason) => resolve({ code, reason: (reason ?? '').toString() }));
  });

  /** Cancels every pending waiter: a socket that is gone can never satisfy one. */
  const cancelWaiters = (reason: string): void => {
    for (const waiter of waiters.splice(0, waiters.length)) {
      clearTimeout(waiter.timer);
      harnessStats.timersCleared += 1;
      harnessStats.waitersCancelled += 1;
      waiter.fail(new Error(`${reason} (was waiting for '${waiter.event}')`));
    }
  };

  socket.on('message', (raw) => {
    let frame: SocketFrame;
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      // A frame this suite cannot read is not one it can assert on.
      return;
    }
    events.push(frame);

    // Backwards, because a settled waiter is removed from the array being walked.
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].event === frame.event) {
        const [waiter] = waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        harnessStats.timersCleared += 1;
        waiter.settle(frame.data);
      }
    }
  });

  socket.on('close', () => cancelWaiters('socket closed'));

  socket.on('error', (err: Error) => {
    // A transport error while frames are awaited means those frames are not coming. Failing them
    // now is what keeps a broken run fast instead of silent for five seconds per assertion.
    if (events.length > 0 || socket.readyState === WebSocket.OPEN) {
      cancelWaiters(`socket error: ${err.message}`);
    }
  });

  const harness: SocketHarness<M> = {
    socket,
    events,

    waitFor: <K extends keyof M & string>(event: K, timeoutMs = defaultWaitMs) =>
      new Promise<M[K]>((resolve, reject) => {
        const existing = events.find((frame) => frame.event === event);
        if (existing) {
          resolve(existing.data as M[K]);
          return;
        }

        const timer = setTimeout(() => {
          const at = waiters.findIndex((waiter) => waiter.timer === timer);
          if (at !== -1) waiters.splice(at, 1);
          harnessStats.timersCleared += 1;
          reject(new Error(`Timed out waiting for '${event}'`));
        }, timeoutMs);

        waiters.push({ event, settle: (data) => resolve(data as M[K]), fail: reject, timer });
      }),

    waitForFrames: <K extends keyof M & string>(event: K, count: number, timeoutMs = 8000) =>
      new Promise<M[K][]>((resolve, reject) => {
        const collect = () => events.filter((frame) => frame.event === event);
        const arrived = collect();
        if (arrived.length >= count) {
          resolve(arrived.map((frame) => frame.data as M[K]));
          return;
        }

        const deadline = Date.now() + timeoutMs;
        const poll = setInterval(() => {
          const frames = collect();
          if (frames.length >= count) {
            clearInterval(poll);
            harnessStats.timersCleared += 1;
            resolve(frames.map((frame) => frame.data as M[K]));
            return;
          }
          if (destroyed || Date.now() > deadline) {
            clearInterval(poll);
            harnessStats.timersCleared += 1;
            reject(
              new Error(`Timed out waiting for ${count} '${event}' frames (saw ${frames.length})`),
            );
          }
        }, 25);
        poll.unref?.();
      }),

    closed,

    close: () => {
      if (socket.readyState === WebSocket.CLOSED) return;
      try {
        socket.close();
      } catch {
        /* already closing */
      }
    },

    get destroyed() {
      return destroyed;
    },

    destroy: async () => {
      if (destroyed) return;
      destroyed = true;
      harnessStats.socketsDestroyed += 1;
      cancelWaiters('harness destroyed');
      registry.remove(label);

      if (socket.readyState === WebSocket.CLOSED) return;
      try {
        socket.close();
        await withTimeout(closed.then(() => undefined), DEFAULT_CLOSE_TIMEOUT_MS, label);
      } catch {
        try {
          socket.terminate();
        } catch {
          /* the transport is already gone */
        }
      }
    },
  };

  registry.add({
    label,
    isOpen: () => socket.readyState !== WebSocket.CLOSED,
    close: () => harness.destroy(),
    forceClose: () => {
      try {
        socket.terminate();
      } catch {
        /* already destroyed */
      }
    },
  });

  return new Promise<SocketHarness<M>>((resolve, reject) => {
    const timer = setTimeout(() => {
      harnessStats.timersCleared += 1;
      // The attempt is over: fail it AND release the socket, so nothing stays CONNECTING.
      void harness.destroy();
      reject(new Error(`Socket ${label} did not open within ${openTimeoutMs}ms`));
    }, openTimeoutMs);

    socket.on('open', () => {
      clearTimeout(timer);
      harnessStats.timersCleared += 1;
      resolve(harness);
    });

    socket.on('error', (err: Error) => {
      clearTimeout(timer);
      harnessStats.timersCleared += 1;
      // A handshake the server refuses at the HTTP layer never opens: surface the failure instead
      // of waiting for a frame that cannot arrive. The socket is released BEFORE the rejection is
      // delivered, so a failed attempt can never be a resource this run still owns.
      void harness.destroy().finally(() => reject(err));
    });
  });
}





