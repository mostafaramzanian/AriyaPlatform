/**
 * Announcements tenant-isolation — gated on ZERO existing VISITOR assignments.
 * Temporarily grants announcements.manage to VISITOR (recorded, removed in
 * cleanup), creates two visitor actors (t1 + disposable t2), publishes one
 * announcement per tenant via the real API, asserts cross-tenant list/detail
 * isolation, then removes only run-created records. Guards:
 * ALLOW_TENANT_FIXTURE=1 + ISO_TEST_PASSWORD.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';

const API = 'http://localhost:13001/api/v1';
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const out: Record<string, string> = {};
const I = { t2: randomUUID(), uA: randomUUID(), uB: randomUUID(), annA: '', annB: '', grantId: '' };
const T1 = 'tenant-test-1';
const emailA = `ann-a-${I.uA.slice(0, 8)}@test.local`, emailB = `ann-b-${I.uB.slice(0, 8)}@test.local`;

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };
async function login(email: string) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS }) });
  if (!r.ok) throw new Error(`login ${r.status}`); return (await r.json()).data.accessToken;
}
const call = (m: string, p: string, t?: string, b?: any) =>
  fetch(`${API}${p}`, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS) throw new Error('guards');
  if ((await dbName(core)) !== 'core_db') throw new Error('target');

  // Phase 1 gate — abort if ANY visitor assignment exists.
  const visitor = await core.role.findFirstOrThrow({ where: { name: 'VISITOR' } });
  const assigned = await core.userRole.count({ where: { roleId: visitor.id } });
  if (assigned !== 0) { out['gate'] = `BLOCKED — ${assigned} VISITOR users exist`; return; }
  if (await core.tenant.count({ where: { code: { startsWith: 'ann-iso-' } } })) throw new Error('collision');
  out['gate'] = 'PASS (0 VISITOR users)';

  // Phase 2 — temporary grant (recorded for exact cleanup).
  const perm = await core.permission.findFirstOrThrow({ where: { name: 'announcements.manage' } });
  const g = await core.rolePermission.create({ data: { roleId: visitor.id, permissionId: perm.id } });
  I.grantId = g.id;

  // Phase 3 — actors + announcements through the real API.
  const hash = bcrypt.hashSync(PASS, 10);
  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: I.t2, code: `ann-iso-${I.t2.slice(0, 8)}` } });
    await tx.user.create({ data: { id: I.uA, email: emailA, passwordHash: hash, tenantId: T1, status: 'EMPLOYEE', emailVerified: true } });
    await tx.user.create({ data: { id: I.uB, email: emailB, passwordHash: hash, tenantId: I.t2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: I.uA, roleId: visitor.id } });
    await tx.userRole.create({ data: { userId: I.uB, roleId: visitor.id } });
  });
  const [tokA, tokB] = [await login(emailA), await login(emailB)];
  for (const [tok, tag, setId] of [[tokA, 'A', 'annA'], [tokB, 'B', 'annB']] as const) {
    const cr = await call('POST', '/announcements', tok, { title: `iso-${tag}`, body: `iso body ${tag}` });
    const created = await cr.json();
    (I as any)[setId] = created?.data?.id ?? created?.id;
    await call('PATCH', `/announcements/${(I as any)[setId]}/status`, tok, { status: 'PUBLISHED', version: created?.data?.version ?? created?.version ?? 1 });
  }
  if (!I.annA || !I.annB) throw new Error('announcement create failed');

  // Phase 4 — assertions.
  const list = async (tok: string, qs = '') => (await (await call('GET', `/announcements${qs}`, tok)).json());
  const ids = (r: any) => (r?.data?.items ?? r?.items ?? r?.data ?? []).map((a: any) => a.id);
  const lA = ids(await list(tokA)), lB = ids(await list(tokB));
  ck('A lists own announcement', lA.includes(I.annA));
  ck('A list excludes B announcement', !lA.includes(I.annB));
  ck('B lists own announcement', lB.includes(I.annB));
  ck('B list excludes A announcement', !lB.includes(I.annA));
  const lBSpoof = ids(await list(tokB, `?tenantId=${T1}`));
  ck('B spoofed ?tenantId cannot see A announcement', !lBSpoof.includes(I.annA));
  const noAuth = await call('GET', '/announcements');
  ck('unauthenticated rejected', noAuth.status === 401);
}

main().catch((e) => { out.fatal = (e as Error).message?.slice(0, 400); }).finally(async () => {
  try {
    for (const id of [I.annA, I.annB].filter(Boolean))
      await core.announcement.deleteMany({ where: { id } }).catch(() => {});
    await core.userRole.deleteMany({ where: { userId: { in: [I.uA, I.uB] } } });
    await core.user.deleteMany({ where: { id: { in: [I.uA, I.uB] } } });
    await core.tenant.deleteMany({ where: { id: I.t2 } });
    if (I.grantId) await core.rolePermission.deleteMany({ where: { id: I.grantId } });
    const visitor = await core.role.findFirst({ where: { name: 'VISITOR' } });
    const left = await core.tenant.count({ where: { code: { startsWith: 'ann-iso-' } } })
      + await core.announcement.count({ where: { id: { in: [I.annA, I.annB].filter(Boolean) } } })
      + (visitor ? await core.rolePermission.count({ where: { roleId: visitor.id } }) : 0);
    out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
  } catch (e: any) { out.cleanup = `FAIL ${(e as Error).message?.slice(0, 300)}`; }
  for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
  await core.$disconnect();
  process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
});
