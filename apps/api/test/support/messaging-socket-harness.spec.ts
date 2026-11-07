/**
 * Phase 7.28 §B — the teardown and failure-mode tests for the 49F socket harness.
 *
 * These run WITHOUT a database, without the application and without the messaging gateway: a real
 * `ws` server on a loopback port stands in for the gateway, so the socket, the handshake and the
 * upgrade are genuine while the failure modes are drivable on purpose. Every path §B names is
 * covered here except the two that need the live suite (an assertion failing after
 * `connection.ready`, and a 4401 handshake against the real gateway) — those live in
 * `messaging.e2e-spec.ts` and are driven through this same registry.
 *
 * The question behind every test below is the same: after this failure, is anything still open?
 */
import { IncomingMessage } from 'http';
import { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  SocketRunRegistry,
  type ClosableHandle,
  harnessStats,
  openSocket,
  type SocketHarness,
} from './messaging-socket-harness';

interface TestPayloads {
  'connection.ready': { userId: string };
  'message.created': { id: string };
  'typing.changed': { userId: string; isTyping: boolean };
}

/** A handle that records how it was closed, so the registry's report can be compared to reality. */
function fakeHandle(
  label: string,
  behaviour: { open?: boolean; closeResult?: 'resolve' | 'reject' | 'hang' } = {},
): ClosableHandle & { closeCalls: number; forceCalls: number } {
  const handle = {
    label,
    closeCalls: 0,
    forceCalls: 0,
    isOpen: () => behaviour.open ?? true,
    async close() {
      handle.closeCalls += 1;
      if (behaviour.closeResult === 'reject') throw new Error(`${label} refused to close`);
      if (behaviour.closeResult === 'hang') return new Promise<void>(() => undefined);
      return undefined;
    },
    forceClose() {
      handle.forceCalls += 1;
    },
  };
  return handle;
}

describe('SocketRunRegistry', () => {
  it('closes a single handle and counts it', async () => {
    const registry = new SocketRunRegistry();
    const handle = fakeHandle('one');

    registry.add(handle);
    const report = await registry.destroyAll();

    expect(report).toEqual({ closed: 1, alreadyClosed: 0, failures: [] });
    expect(handle.closeCalls).toBe(1);
    expect(registry.size).toBe(0);
  });

  it('closes every handle of a run holding several sockets', async () => {
    const registry = new SocketRunRegistry();
    const handles = ['a', 'b', 'c'].map((label) => fakeHandle(label));
    for (const handle of handles) registry.add(handle);

    const report = await registry.destroyAll();

    expect(report.closed).toBe(3);
    expect(report.failures).toEqual([]);
    expect(handles.map((handle) => handle.closeCalls)).toEqual([1, 1, 1]);
    expect(registry.size).toBe(0);
  });

  it('reports an already-closed handle instead of waiting for it', async () => {
    const registry = new SocketRunRegistry();
    const gone = fakeHandle('gone', { open: false });

    registry.add(gone);
    const report = await registry.destroyAll();

    expect(report).toEqual({ closed: 0, alreadyClosed: 1, failures: [] });
    // Not merely counted: never asked to close, because waiting on a dead resource is how a
    // teardown turns into a timeout.
    expect(gone.closeCalls).toBe(0);
  });

  it('keeps closing the remaining handles when one of them throws', async () => {
    const registry = new SocketRunRegistry();
    const first = fakeHandle('first');
    const broken = fakeHandle('broken', { closeResult: 'reject' });
    const last = fakeHandle('last');
    for (const handle of [first, broken, last]) registry.add(handle);

    const report = await registry.destroyAll();

    expect(report.closed).toBe(2);
    expect(report.failures).toHaveLength(1);
    expect(report.failures[0].label).toBe('broken');
    expect(report.failures[0].reason).toMatch(/refused to close/);
    expect(last.closeCalls).toBe(1);
    expect(registry.size).toBe(0);
  });

  it('bounds a handle that will not close and terminates it', async () => {
    const registry = new SocketRunRegistry();
    const stuck = fakeHandle('stuck', { closeResult: 'hang' });
    registry.add(stuck);

    const started = Date.now();
    const report = await registry.destroyAll({ timeoutMs: 50 });
    const elapsed = Date.now() - started;

    expect(report.closed).toBe(0);
    expect(report.failures[0].reason).toMatch(/did not close within 50ms/);
    expect(stuck.forceCalls).toBe(1);
    // Bounded, not merely eventual: the whole teardown stayed inside its own budget.
    expect(elapsed).toBeLessThan(2000);
    expect(registry.size).toBe(0);
  });

  it('is idempotent: a second pass has nothing left to close', async () => {
    const registry = new SocketRunRegistry();
    const handle = fakeHandle('once');
    registry.add(handle);

    const first = await registry.destroyAll();
    const second = await registry.destroyAll();

    expect(first.closed).toBe(1);
    expect(second).toEqual({ closed: 0, alreadyClosed: 0, failures: [] });
    expect(handle.closeCalls).toBe(1);
  });

  it('closes a handle added after a pass, and only on the next pass', async () => {
    const registry = new SocketRunRegistry();
    const before = fakeHandle('before');
    registry.add(before);
    await registry.destroyAll();

    const after = fakeHandle('after');
    registry.add(after);

    expect(after.closeCalls).toBe(0);
    expect((await registry.destroyAll()).closed).toBe(1);
    expect(after.closeCalls).toBe(1);
  });
});

/** A real gateway stand-in: an actual RFC 6455 upgrade on a loopback port. */
describe('openSocket harness against a real upgrade', () => {
  let server: WebSocketServer;
  let port: number;
  let registry: SocketRunRegistry;
  let connections: WebSocket[];
  /** The upgrade requests, so the handshake the harness actually sends can be asserted on. */
  let requests: IncomingMessage[];

  beforeEach(async () => {
    registry = new SocketRunRegistry();
    connections = [];
    requests = [];
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    port = (server.address() as AddressInfo).port;
    server.on('connection', (socket, request) => {
      connections.push(socket);
      requests.push(request);
    });
  });

  afterEach(async () => {
    // Scoped to THIS test: the registry owns every client socket it opened, and the server side of
    // each upgrade is terminated here because it belongs to the fixture, not to the harness.
    await registry.destroyAll();
    for (const socket of connections) {
      try {
        socket.terminate();
      } catch {
        /* already gone */
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const open = () =>
    openSocket<TestPayloads>({
      // No credential in the URL — the ticket is offered as a subprotocol token instead, which
      // is what a real client does and what this fixture's upgrade has to accept.
      url: `ws://127.0.0.1:${port}/ws/messaging`,
      ticket: 'test-ticket',
      registry,
    });

  const waitForConnection = async (count = 1): Promise<WebSocket> => {
    const deadline = Date.now() + 3000;
    while (connections.length < count) {
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for ${count} server-side connection(s)`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return connections[count - 1];
  };

  const frame = (event: string, data: unknown) => JSON.stringify({ event, data });

  /**
   * The transport contract this phase is about, asserted on the wire rather than in the client:
   * the credential is a subprotocol token, the URL is clean, and the NEGOTIATED protocol is the
   * application one — `ws` echoes the first token it is offered, so a ticket offered first would
   * come back in the `101` response header of the handshake it authenticates.
   */
  it('offers the ticket as a subprotocol token and keeps the URL credential-free', async () => {
    const harness = await open();
    await waitForConnection();

    expect(requests[0].url).toBe('/ws/messaging');
    expect(requests[0].url).not.toContain('test-ticket');
    expect(requests[0].headers['sec-websocket-protocol']).toBe(
      'aria.messaging.v1,aria.ticket.test-ticket',
    );
    expect(connections[0].protocol).toBe('aria.messaging.v1');
    expect(harness.socket.protocol).toBe('aria.messaging.v1');

    await harness.destroy();
  });

  it('offers only the application protocol when there is no ticket to present', async () => {
    const harness = await openSocket<TestPayloads>({
      url: `ws://127.0.0.1:${port}/ws/messaging`,
      registry,
    });
    await waitForConnection();

    // A handshake with nothing to present must not invent a credential-shaped protocol: it
    // offers the application protocol alone, which is what the gateway refuses.
    expect(requests[0].headers['sec-websocket-protocol']).toBe('aria.messaging.v1');

    await harness.destroy();
  });

  it('resolves once open and hands a frame to waitFor', async () => {
    const harness = await open();
    const ready = harness.waitFor('connection.ready');

    const serverSide = await waitForConnection();
    serverSide.send(frame('connection.ready', { userId: 'u1' }));

    await expect(ready).resolves.toEqual({ userId: 'u1' });
    expect(harness.events).toHaveLength(1);

    await harness.destroy();
    expect(registry.size).toBe(0);
  });

  it('ignores an unreadable frame instead of failing the socket', async () => {
    const harness = await open();
    const serverSide = await waitForConnection();

    serverSide.send('not-json');
    serverSide.send(frame('connection.ready', { userId: 'u2' }));

    await expect(harness.waitFor('connection.ready')).resolves.toEqual({ userId: 'u2' });
    expect(harness.events).toHaveLength(1);
  });

  it('rejects a waitFor whose frame never arrives, and clears its timer', async () => {
    const harness = await open();
    const before = harnessStats.timersCleared;

    await expect(harness.waitFor('typing.changed', 60)).rejects.toThrow(
      /Timed out waiting for 'typing.changed'/,
    );

    expect(harnessStats.timersCleared).toBeGreaterThan(before);
  });

  it('fails a pending waiter when the server closes the socket', async () => {
    const harness = await open();
    const pending = harness.waitFor('message.created', 3000);
    const failed = expect(pending).rejects.toThrow(/socket closed/);

    const serverSide = await waitForConnection();
    serverSide.close();

    await failed;
    await expect(harness.closed).resolves.toMatchObject({ code: expect.any(Number) });
  });

  it('cancels pending waiters, closes the socket and is idempotent on destroy', async () => {
    const harness = await open();
    const first = harness.waitFor('message.created', 3000);
    const second = harness.waitFor('typing.changed', 3000);
    const firstFailed = expect(first).rejects.toThrow(/harness destroyed/);
    const secondFailed = expect(second).rejects.toThrow(/harness destroyed/);

    await harness.destroy();
    await firstFailed;
    await secondFailed;

    expect(harness.destroyed).toBe(true);
    expect(harness.socket.readyState).toBe(WebSocket.CLOSED);
    expect(registry.size).toBe(0);

    // A second call is a no-op: not an error, and not a second socket operation.
    await expect(harness.destroy()).resolves.toBeUndefined();
  });

  it('leaves no handle behind when the handshake cannot be made at all', async () => {
    // A port that is definitely closed: take one from a throwaway listener, then stop it.
    const throwaway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => throwaway.once('listening', () => resolve()));
    const deadPort = (throwaway.address() as AddressInfo).port;
    await new Promise<void>((resolve) => throwaway.close(() => resolve()));

    await expect(
      openSocket<TestPayloads>({
        url: `ws://127.0.0.1:${deadPort}/ws/messaging`,
        registry,
        openTimeoutMs: 2000,
      }),
    ).rejects.toThrow();

    expect(registry.size).toBe(0);
  });

  it('closes several live sockets in one registry pass', async () => {
    const first = await open();
    const second = await open();
    await waitForConnection(2);

    const report = await registry.destroyAll();

    expect(report.closed).toBe(2);
    expect(report.failures).toEqual([]);
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
    expect(registry.size).toBe(0);
  });

  it('closes everything a failed setup had already opened', async () => {
    const opened: SocketHarness<TestPayloads>[] = [];

    await expect(
      (async () => {
        opened.push(await open());
        opened.push(await open());
        throw new Error('setup step 3 failed');
      })(),
    ).rejects.toThrow('setup step 3 failed');

    // The registry still owns both sockets, which is what makes a mid-setup failure recoverable:
    // the failure path tears down exactly what its own setup created.
    expect(registry.size).toBe(2);
    expect((await registry.destroyAll()).closed).toBe(2);
    expect(opened.every((harness) => harness.destroyed)).toBe(true);
  });

  it('collects n frames without a waiter, and bounds the wait when they do not come', async () => {
    const harness = await open();
    const serverSide = await waitForConnection();
    for (const id of ['m1', 'm2', 'm3']) {
      serverSide.send(frame('message.created', { id }));
    }

    await expect(harness.waitForFrames('message.created', 3)).resolves.toEqual([
      { id: 'm1' },
      { id: 'm2' },
      { id: 'm3' },
    ]);
    await expect(harness.waitForFrames('message.created', 4, 60)).rejects.toThrow(
      /Timed out waiting for 4 'message.created' frames/,
    );
  });

  it('leaves no socket, waiter or timer of its own after a teardown', async () => {
    const harness = await open();
    const pending = harness.waitFor('message.created', 5000);
    const failed = expect(pending).rejects.toThrow();
    const before = { ...harnessStats };

    await registry.destroyAll();
    await failed;

    expect(registry.size).toBe(0);
    expect(harness.socket.readyState).toBe(WebSocket.CLOSED);
    expect(harnessStats.waitersCancelled).toBeGreaterThan(before.waitersCancelled);
    expect(harnessStats.timersCleared).toBeGreaterThan(before.timersCleared);
  });
});


