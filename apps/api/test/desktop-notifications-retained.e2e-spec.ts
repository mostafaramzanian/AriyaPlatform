import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe, WebSocketAdapter } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaModule } from '../src/database/prisma.module';
import { MessagingModule } from '../src/messaging/messaging.module';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { TokenAuthModule } from '../src/platform/auth/token-auth.module';
import { TokenIssuer } from '../src/platform/auth/token-issuer';
import { PreferencesModule } from '../src/preferences/preference.module';
import { NotificationModule } from '../src/notifications/notification.module';
import { NotificationService } from '../src/notifications/notification.service';
import {
  SocketRunRegistry,
  issueSocketTicket,
  openSocket,
  SocketHarness,
} from './support/messaging-socket-harness';

interface Frames {
  'connection.ready': { userId: string };
  'message.created': { id: string; senderId: string; conversationId: string };
  'notification.created': { id: string };
}

describe('Retained multi-user notification transport E2E', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let port: number;
  let conversationId: string;
  const run = `desktop-retained-${randomUUID()}`;
  const users: { id: string; token: string; socket: SocketHarness<Frames> }[] = [];
  const sockets = new SocketRunRegistry();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 500));
  const http = (index: number) => ({
    get: (path: string) =>
      request(app.getHttpServer()).get(path).auth(users[index].token, { type: 'bearer' }),
    patch: (path: string) =>
      request(app.getHttpServer()).patch(path).auth(users[index].token, { type: 'bearer' }),
    post: (path: string) =>
      request(app.getHttpServer()).post(path).auth(users[index].token, { type: 'bearer' }),
  });

  beforeAll(async () => {
    const target = new URL(process.env.CORE_DATABASE_URL ?? '');
    if (
      target.pathname !== '/core_db_p728iso' ||
      target.port !== '15433' ||
      !['localhost', '127.0.0.1'].includes(target.hostname)
    ) {
      throw new Error('Refusing a non-isolated database target');
    }
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        MessagingModule,
        PrismaModule,
        TenantModule,
        TokenAuthModule,
        PreferencesModule,
        NotificationModule,
      ],
      providers: [
        JwtStrategy,
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
    );
    app.useWebSocketAdapter(new WsAdapter(app) as unknown as WebSocketAdapter);
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
    prisma = app.get(PrismaService);
    const tenants = await Promise.all(
      [0, 1].map((n) => prisma.tenant.create({ data: { code: `${run}-${n}` } }))
    );
    const issuer = app.get(TokenIssuer);
    for (let n = 0; n < 4; n++) {
      const user = await prisma.user.create({
        data: {
          email: `${run}-${n}@example.invalid`,
          passwordHash: 'not-a-login-account',
          tenantId: tenants[n === 3 ? 1 : 0].id,
        },
      });
      const { token } = await issuer.issueAccessToken({
        sub: user.id,
        email: user.email,
        tid: user.tenantId,
        ver: user.tokenVersion,
      });
      const socket = await openSocket<Frames>({
        url: `ws://127.0.0.1:${port}/ws/messaging`,
        // The token buys a ONE-USE ticket over HTTPS; the socket only ever sees the ticket.
        ticket: await issueSocketTicket({ port, accessToken: token }),
        registry: sockets,
      });
      users.push({ id: user.id, token, socket });
      expect((await socket.waitFor('connection.ready')).userId).toBe(user.id);
    }
    console.log(
      'Retained fixture run:',
      run,
      'users:',
      users.map((user) => user.id)
    );
  });

  afterAll(async () => {
    await sockets.destroyAll();
    if (app) await app.close();
  });

  it('persists 1–5 independently and rejects ownership injection and invalid bounds', async () => {
    expect((await http(1).get('/me/preferences')).body.windowsNotificationBatchSize).toBe(1);
    for (const value of [1, 2, 3, 4, 5]) {
      const saved = await http(1)
        .patch('/me/preferences')
        .send({ windowsNotificationBatchSize: value });
      expect(saved.status).toBe(200);
      expect(saved.body.windowsNotificationBatchSize).toBe(value);
      expect((await http(1).get('/me/preferences')).body.windowsNotificationBatchSize).toBe(value);
    }
    expect((await http(2).get('/me/preferences')).body.windowsNotificationBatchSize).toBe(1);
    for (const value of [0, 6, 1.5]) {
      expect(
        (await http(1).patch('/me/preferences').send({ windowsNotificationBatchSize: value }))
          .status
      ).toBe(400);
    }
    expect(
      (
        await http(0)
          .patch('/me/preferences')
          .send({ userId: users[1].id, windowsNotificationBatchSize: 2 })
      ).status
    ).toBe(400);
    expect((await request(app.getHttpServer()).get('/me/preferences')).status).toBe(401);
  });

  it('delivers a real message to A/B only; C and another tenant receive nothing', async () => {
    const created = await http(0)
      .post('/conversations')
      .send({ type: 'DIRECT', participantIds: [users[1].id] });
    expect(created.status).toBe(200);
    conversationId = created.body.id;
    expect(conversationId).toBeTruthy();
    const sent = await http(0)
      .post(`/conversations/${conversationId}/messages`)
      .send({ body: run, clientMessageId: randomUUID() });
    expect(sent.status).toBe(201);
    const received = await users[1].socket.waitFor('message.created');
    expect(received).toMatchObject({ id: sent.body.id, senderId: users[0].id, conversationId });
    await pause();
    expect(
      users[0].socket.events.filter((frame) => frame.event === 'message.created')
    ).toHaveLength(1);
    for (const index of [2, 3]) {
      expect(
        users[index].socket.events.filter((frame) => frame.event === 'message.created')
      ).toHaveLength(0);
      expect((await http(index).get(`/conversations/${conversationId}/messages`)).status).toBe(404);
    }
  });

  it('retries idempotently without another visible transport event or message row', async () => {
    const clientMessageId = randomUUID();
    const path = `/conversations/${conversationId}/messages`;
    const before = users[1].socket.events.filter(
      (frame) => frame.event === 'message.created'
    ).length;
    const first = await http(0).post(path).send({ body: run, clientMessageId });
    const retry = await http(0).post(path).send({ body: run, clientMessageId });
    expect(first.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);
    await pause();
    expect(
      users[1].socket.events.filter((frame) => frame.event === 'message.created')
    ).toHaveLength(before + 1);
    expect(await prisma.message.count({ where: { conversationId, clientMessageId } })).toBe(1);
  });

  it('retains an unread personal notification visible only to B', async () => {
    const notification = await app
      .get(NotificationService)
      .createForUser({ userId: users[1].id, type: 'SYSTEM', title: 'آزمون اعلان', body: run });
    expect((await users[1].socket.waitFor('notification.created')).id).toBe(notification.id);
    for (const index of [0, 2, 3]) {
      expect(
        (await http(index).get('/notifications?limit=100')).body.items.map(
          (item: { id: string }) => item.id
        )
      ).not.toContain(notification.id);
    }
    expect(
      (await http(1).get('/notifications?limit=100')).body.items.map(
        (item: { id: string }) => item.id
      )
    ).toContain(notification.id);
    expect(
      (await prisma.notification.findUnique({ where: { id: notification.id } }))?.readAt
    ).toBeNull();
  });
});
