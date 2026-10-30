/* Diagnostic probe: why HR_MISSION is FORBIDDEN for a copied-entitlement tenant. */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';

const API = 'http://localhost:13001/api/v1';
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const T2 = randomUUID();

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS) throw new Error('guards');
  const hash = bcrypt.hashSync(PASS, 10);
  const emp = await core.role.findFirstOrThrow({ where: { name: 'EMPLOYEE' } });
  const uB = randomUUID();
  const feature = await core.moduleFeature.findUniqueOrThrow({
    where: { moduleId_featureId: { moduleId: 'hr', featureId: 'mission' } }, select: { id: true, enabled: true },
  });
  console.log('feature hr/mission:', feature);
  const hrReg = await core.moduleRegistration.findUniqueOrThrow({ where: { moduleId: 'hr' } });
  const grantId = randomUUID(), regId = randomUUID();
  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: T2, code: `probe-${T2.slice(0, 8)}` } });
    await tx.user.create({ data: { id: uB, email: 'probe-mission@test.local', passwordHash: hash, tenantId: T2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: uB, roleId: emp.id } });
    await tx.moduleRegistrationTenant.create({ data: { id: regId, registrationId: hrReg.id, tenantId: T2 } });
    await tx.moduleFeatureGrant.create({ data: { id: grantId, featureRowId: feature.id, tenantId: T2 } });
  });
  // The exact step-8 query the entitlement service runs:
  const grantCheck = await core.moduleFeatureGrant.findUnique({
    where: { featureRowId_tenantId: { featureRowId: feature.id, tenantId: T2 } }, select: { id: true },
  });
  console.log('step-8 grant query result:', grantCheck);
  const scope = await core.moduleRegistrationTenant.findUnique({
    where: { registrationId_tenantId: { registrationId: hrReg.id, tenantId: T2 } }, select: { id: true },
  });
  console.log('scope row:', scope);
  const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'probe-mission@test.local', password: PASS }) });
  const tok = (await login.json()).data.accessToken;
  const inbox = await (await fetch(`${API}/home/inbox`, { headers: { Authorization: `Bearer ${tok}` } })).json();
  console.log('inbox states:', inbox.sources.map((s: any) => `${s.source}=${s.state}`).join(', '));
  await core.userRole.deleteMany({ where: { userId: uB } });
  await core.user.delete({ where: { id: uB } });
  await core.tenant.delete({ where: { id: T2 } });
  console.log('cleanup done');
}
main().finally(() => core.$disconnect());
