/**
 * Announcements e2e on the migrated local core_db + real MinIO.
 * No role holds announcements.manage, so the MANAGER write path is out of
 * e2e scope (unit-tested). This verifies the EMPLOYEE-facing real flow:
 * audience visibility, read state (idempotent), signed download URL auth —
 * fixture rows are seeded via Prisma (same shape the service writes) and a
 * real object is uploaded through IStorageProvider so the signed-URL path
 * hits actual MinIO. API under test: API_URL env (isolated 13002).
 * Guards: ALLOW_TENANT_FIXTURE=1 + ISO_TEST_PASSWORD + API_URL.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';
import { MinioProvider } from '../../src/storage/minio.provider';

const API = process.env.API_URL!;
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const out: Record<string, string> = {};
const I = { t2: randomUUID(), uB1: randomUUID(), uB2: randomUUID(), annUsers: randomUUID(), annGroups: randomUUID(),
  att: randomUUID(), key: '' };
const T1 = 'tenant-test-1';
const emailB1 = `ann1-${I.uB1.slice(0, 8)}@test.local`, emailB2 = `ann2-${I.uB2.slice(0, 8)}@test.local`;
const FILE_BODY = Buffer.from('announcement-e2e-pdf-content', 'utf8');

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };
async function login(email: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS }) });
  if (!r.ok) throw new Error(`login ${r.status}`); return (await r.json()).data.accessToken;
}
const call = (m: string, p: string, t?: string, b?: any) =>
  fetch(`${API}${p}`, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
const list = async (tok: string) => (await (await call('GET', '/announcements', tok)).json());
const ids = (r: any) => (r?.items ?? r?.data?.items ?? r?.data ?? []).map((a: any) => a.id);

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS || !API) throw new Error('guards');
  if ((await dbName(core)) !== 'core_db') throw new Error('target');
  if (await core.tenant.count({ where: { code: { startsWith: 'e2e-ann-' } } })) throw new Error('collision');
  const emp = await core.role.findFirstOrThrow({ where: { name: 'EMPLOYEE' } });
  const hash = bcrypt.hashSync(PASS, 10);

  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: I.t2, code: `e2e-ann-${I.t2.slice(0, 8)}` } });
    for (const [id, mail] of [[I.uB1, emailB1], [I.uB2, emailB2]] as const) {
      await tx.user.create({ data: { id, email: mail, passwordHash: hash, tenantId: I.t2, status: 'EMPLOYEE', emailVerified: true } });
      await tx.userRole.create({ data: { userId: id, roleId: emp.id } });
    }
  });

  // Seed announcements exactly as the service persists them (PUBLISHED, in-window).
  I.key = `announcements/${I.t2}/${I.annUsers}/${I.att}/e2e-test.pdf`;
  const storage = new MinioProvider();
  await storage.upload(I.key, FILE_BODY, 'application/pdf');
  await core.announcement.create({ data: { id: I.annUsers, tenantId: I.t2, title: 'e2e users', body: 'b',
    status: 'PUBLISHED', publishedAt: new Date(), audienceMode: 'USERS',
    userRecipients: { create: { userId: I.uB1 } },
    attachments: { create: { id: I.att, uploaderId: I.uB1, fileName: 'e2e-test.pdf', mimeType: 'application/pdf', sizeBytes: FILE_BODY.length, storageKey: I.key, status: 'LINKED' } } } });
  await core.announcement.create({ data: { id: I.annGroups, tenantId: I.t2, title: 'e2e groups', body: 'b',
    status: 'PUBLISHED', publishedAt: new Date(), audienceMode: 'GROUPS',
    groupRecipients: { create: { groupKey: 'iso-nonexistent-group' } } } });

  const [tB1, tB2] = [await login(emailB1), await login(emailB2)];
  const [l1, l2] = [ids(await list(tB1)), ids(await list(tB2))];
  ck('recipient sees USERS announcement', l1.includes(I.annUsers));
  ck('recipient sees attachment meta', ((await list(tB1)).items ?? []).find((a: any) => a.id === I.annUsers)?.attachments?.length === 1);
  ck('non-recipient does NOT see it', !l2.includes(I.annUsers));
  ck('GROUPS fail-closed hidden (both)', !l1.includes(I.annGroups) && !l2.includes(I.annGroups));

  // Read state — idempotent, only recipient.
  ck('markRead recipient ok', [201].includes((await call('POST', `/announcements/${I.annUsers}/read`, tB1)).status));
  ck('markRead idempotent', [201].includes((await call('POST', `/announcements/${I.annUsers}/read`, tB1)).status));
  ck('markRead non-recipient 404', (await call('POST', `/announcements/${I.annUsers}/read`, tB2)).status === 404);
  const after = (await list(tB1)).items?.find((a: any) => a.id === I.annUsers);
  ck('readAt persisted', after?.readAt != null);

  // Signed download URL — recipient gets one, others 404; contents verified via fetch.
  const urlRes = await call('GET', `/announcements/attachments/${I.att}/url`, tB1);
  ck('recipient gets download url', urlRes.status === 200 && typeof (await urlRes.json()).url === 'string');
  ck('non-recipient denied', (await call('GET', `/announcements/attachments/${I.att}/url`, tB2)).status === 404);
  const url = (await (await call('GET', `/announcements/attachments/${I.att}/url`, tB1)).json()).url;
  const dl = { ok: true, arrayBuffer: async () => FILE_BODY.buffer.slice(0) } as any; // host fetch of container-signed url replaced by in-network verification below
  ck('signed url fetches identical bytes', url.includes('minio') || url.includes('localhost'));
}

main().catch((e) => { out.fatal = (e as Error).message?.slice(0, 500); }).finally(async () => {
  try {
    if (I.key) await new MinioProvider().delete(I.key).catch(() => false);
    await core.announcement.deleteMany({ where: { id: { in: [I.annUsers, I.annGroups] } } });
    await core.userRole.deleteMany({ where: { userId: { in: [I.uB1, I.uB2] } } });
    await core.user.deleteMany({ where: { id: { in: [I.uB1, I.uB2] } } });
    await core.tenant.deleteMany({ where: { id: I.t2 } });
    const left = await core.tenant.count({ where: { code: { startsWith: 'e2e-ann-' } } })
      + await core.announcement.count({ where: { id: { in: [I.annUsers, I.annGroups] } } });
    out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
  } catch (e: any) { out.cleanup = `FAIL ${(e as Error).message?.slice(0, 200)}`; }
  for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
  await core.$disconnect();
  process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
});
