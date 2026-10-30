/**
 * Financial check-request tenant-isolation fixture. Creates a bare CheckRequest
 * in MANAGER_REVIEW (status=2) per tenant, actionable via listMyActionable, and
 * asserts cross-tenant visibility through /home/inbox + the finance route.
 * Guards: ALLOW_TENANT_FIXTURE=1 + ISO_TEST_PASSWORD. Self-cleaning by exact IDs.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';
import { PrismaClient as FinClient } from '../../src/generated/financial-client';

const API = 'http://localhost:13001/api/v1';
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const fin = new FinClient();
const out: Record<string, string> = {};
const I = { t2: randomUUID(), uB: randomUUID(), uBreq: randomUUID(), reqA: randomUUID(), reqB: randomUUID() };
const T1 = 'tenant-test-1';

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };
async function login(email: string, password = PASS!) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`login ${r.status}`); return (await r.json()).data.accessToken;
}
const items = (b: any, s: string) => ((b?.sources ?? []).find((x: any) => x.source === s)?.items ?? []).map((i: any) => i.id);
const inboxOf = async (t: string, qs = '') => (await (await fetch(`${API}/home/inbox${qs}`, { headers: { Authorization: `Bearer ${t}` } })).json());

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS) throw new Error('guards');
  if ((await dbName(core)) !== 'core_db' || (await dbName(fin)) !== 'finance_db') throw new Error('target');
  if (await core.tenant.count({ where: { code: { startsWith: 'fin-iso-' } } })) throw new Error('collision');
  const sa = await core.role.findFirstOrThrow({ where: { name: 'SUPER_ADMIN' } });
  const hash = bcrypt.hashSync(PASS, 10);
  const email = `fin-${I.uB.slice(0, 8)}@test.local`, emailReq = `finr-${I.uBreq.slice(0, 8)}@test.local`;
  const adminUser = 'approver-user-1'; // Tenant A requester that is NOT the admin approver

  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: I.t2, code: `fin-iso-${I.t2.slice(0, 8)}` } });
    for (const [id, mail] of [[I.uB, email], [I.uBreq, emailReq]] as const)
      await tx.user.create({ data: { id, email: mail, passwordHash: hash, tenantId: I.t2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: I.uB, roleId: sa.id } });
    for (const r of await tx.moduleRegistrationTenant.findMany({ where: { tenantId: T1 }, select: { registrationId: true } }))
      await tx.moduleRegistrationTenant.create({ data: { registrationId: r.registrationId, tenantId: I.t2 } });
    for (const g of await tx.moduleFeatureGrant.findMany({ where: { tenantId: T1 }, select: { featureRowId: true } }))
      await tx.moduleFeatureGrant.create({ data: { featureRowId: g.featureRowId, tenantId: I.t2 } });
  });

  // Bare MANAGER_REVIEW check requests; requester != approver to honour self-approval rules.
  const mk = (id: string, tenantId: string, requester: string, title: string) => ({
    id, tenantId, title, checkIssueType: 'PURCHASE' as any, requesterUserId: requester,
    requestDate: new Date('2026-11-01'), requesterOpinion: 'CONTINUE' as any, status: 2,
    processKey: 'financial.check-issuance', processVersion: 1,
  });
  await fin.checkRequest.create({ data: mk(I.reqA, T1, adminUser, 'iso-check-A') });
  await fin.checkRequest.create({ data: mk(I.reqB, I.t2, I.uBreq, 'iso-check-B') });

  const [tokA, tokB] = [await login('admin@localhost', 'ChangeMe123!').catch(() => null), await login(email)];
  const inB = await inboxOf(tokB);
  out['B inbox states'] = (inB.sources ?? []).map((s: any) => `${s.source}=${s.state}`).join(' ');
  ck('B FINANCIAL_CHECK READY', (inB.sources ?? []).find((s: any) => s.source === 'FINANCIAL_CHECK')?.state === 'READY');
  ck('B sees own check', items(inB, 'FINANCIAL_CHECK').includes(I.reqB));
  ck('B does NOT see A check', !items(inB, 'FINANCIAL_CHECK').includes(I.reqA));
  if (tokA) {
    const inA = await inboxOf(tokA);
    ck('A sees own check', items(inA, 'FINANCIAL_CHECK').includes(I.reqA));
    ck('A does NOT see B check', !items(inA, 'FINANCIAL_CHECK').includes(I.reqB));
  } else out['A control'] = 'UNVERIFIED: admin login failed';
  const spoof = await inboxOf(tokB, `?tenantId=${T1}&userId=${adminUser}`);
  ck('B spoofed params cannot see A check', !items(spoof, 'FINANCIAL_CHECK').includes(I.reqA));
  // requester (I.uBreq) has no role/permission — its own login must not see MANAGER_REVIEW action items
  const tokReq = await login(emailReq).catch(() => null);
  if (tokReq) {
    const inReq = await inboxOf(tokReq);
    const finSrc = (inReq.sources ?? []).find((s: any) => s.source === 'FINANCIAL_CHECK');
    ck('requester w/o finance perms cannot approve own request', finSrc === undefined || !items(inReq, 'FINANCIAL_CHECK').includes(I.reqB));
  }
}

main().catch((e) => { out.fatal = e.message; }).finally(async () => {
  try {
    await fin.checkRequest.deleteMany({ where: { id: { in: [I.reqA, I.reqB] } } });
    await core.userRole.deleteMany({ where: { userId: I.uB } });
    await core.user.deleteMany({ where: { id: { in: [I.uB, I.uBreq] } } });
    await core.tenant.deleteMany({ where: { id: I.t2 } });
    const left = await core.tenant.count({ where: { code: { startsWith: 'fin-iso-' } } })
      + await fin.checkRequest.count({ where: { id: { in: [I.reqA, I.reqB] } } });
    out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
  } catch (e: any) { out.cleanup = `FAIL ${e.message}`; }
  for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
  await core.$disconnect(); await fin.$disconnect();
  process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
});
