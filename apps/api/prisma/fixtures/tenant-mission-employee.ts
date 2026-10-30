/**
 * Mission-employee verification fixture: disposable Tenant B user (EMPLOYEE) +
 * linked Employee row in hr_db. Proves whether a correctly mapped Employee
 * resolves the `HR_MISSION=FORBIDDEN` state for an entitled, permitted actor.
 * Requires ALLOW_TENANT_FIXTURE=1 + ISO_TEST_PASSWORD. Self-cleaning via manifest IDs.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';
import { PrismaClient as HrClient } from '../../src/generated/hr-client';

const API = 'http://localhost:13001/api/v1';
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const hr = new HrClient();
const out: Record<string, string> = {};
const ids = { t2: randomUUID(), user: randomUUID(), employee: randomUUID(), regs: [] as string[], grants: [] as string[] };

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS) throw new Error('guards');
  if ((await dbName(core)) !== 'core_db') throw new Error('core target');
  if ((await dbName(hr)) !== 'hr_db') throw new Error('hr target');
  if (await core.tenant.count({ where: { code: { startsWith: 'mission-iso-' } } })) throw new Error('collision');

  const hash = bcrypt.hashSync(PASS, 10);
  const emp = await core.role.findFirstOrThrow({ where: { name: 'EMPLOYEE' } });
  const code = `mission-iso-${ids.t2.slice(0, 8)}`;
  const email = `mission-${ids.user.slice(0, 8)}@test.local`;

  // Core: tenant + user + role + entitlement mirror from tenant-test-1 (one tx).
  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: ids.t2, code } });
    await tx.user.create({ data: { id: ids.user, email, passwordHash: hash, tenantId: ids.t2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: ids.user, roleId: emp.id } });
    for (const r of await tx.moduleRegistrationTenant.findMany({ where: { tenantId: 'tenant-test-1' }, select: { registrationId: true } })) {
      const id = randomUUID();
      await tx.moduleRegistrationTenant.create({ data: { id, registrationId: r.registrationId, tenantId: ids.t2 } });
      ids.regs.push(id);
    }
    for (const g of await tx.moduleFeatureGrant.findMany({ where: { tenantId: 'tenant-test-1' }, select: { featureRowId: true } })) {
      const id = randomUUID();
      await tx.moduleFeatureGrant.create({ data: { id, featureRowId: g.featureRowId, tenantId: ids.t2 } });
      ids.grants.push(id);
    }
  });

  // HR: Employee linked to the Core user (own tx, own db).
  await hr.employee.create({ data: {
    id: ids.employee, tenantId: ids.t2, userId: ids.user,
    employeeCode: `ISO-${ids.employee.slice(0, 8)}`, status: 'ACTIVE',
  } });
  const link = await hr.employee.findUnique({ where: { id: ids.employee }, select: { userId: true, tenantId: true } });
  ck('employee linked to core user+tenant', link?.userId === ids.user && link?.tenantId === ids.t2);

  // Live check
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASS }) });
  if (!login.ok) throw new Error(`login ${login.status}`);
  const tok = (await login.json()).data.accessToken;
  const inbox = await (await fetch(`${API}/home/inbox`, { headers: { Authorization: `Bearer ${tok}` } })).json();
  const state = (id: string) => inbox.sources.find((s: any) => s.source === id)?.state ?? 'absent';
  out['observed'] = inbox.sources.map((s: any) => `${s.source}=${s.state}`).join(' ');
  ck('HR_MISSION READY with linked Employee', state('HR_MISSION') === 'READY');
  ck('HR_LEAVE READY', state('HR_LEAVE') === 'READY');
}

main()
  .catch((e) => { out.fatal = e.message; })
  .finally(async () => {
    try {
      await hr.employee.deleteMany({ where: { id: ids.employee } });
      await core.userRole.deleteMany({ where: { userId: ids.user } });
      await core.user.deleteMany({ where: { id: ids.user } });
      await core.tenant.deleteMany({ where: { id: ids.t2 } });
      const left = (await core.tenant.count({ where: { code: { startsWith: 'mission-iso-' } } }))
        + (await hr.employee.count({ where: { id: ids.employee } }));
      out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
    } catch (e: any) { out.cleanup = `FAIL ${e.message}`; }
    for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
    await core.$disconnect(); await hr.$disconnect();
    process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
  });
