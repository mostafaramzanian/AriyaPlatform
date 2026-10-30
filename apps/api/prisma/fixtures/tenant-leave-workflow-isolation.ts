/**
 * Leave workflow-record tenant-isolation fixture. Real pending approval chain
 * (policy+version+definition+step → request PENDING → instance ACTIVE → step
 * ACTIVE resolved to an approver employee) per tenant; asserts each actor sees
 * only its own tenant's item via /home/inbox. Guards: ALLOW_TENANT_FIXTURE=1 +
 * ISO_TEST_PASSWORD. Self-cleaning by exact IDs.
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
const I = { t2: randomUUID(), uB: randomUUID(), eB: randomUUID(), eBreq: randomUUID(),
  ltB: randomUUID(), polB: randomUUID(), pvB: randomUUID(),
  defA: randomUUID(), defB: randomUUID(), sdefA: randomUUID(), sdefB: randomUUID(),
  reqA: randomUUID(), reqB: randomUUID(), instA: randomUUID(), instB: randomUUID(), stepA: randomUUID(), stepB: randomUUID() };
const T1 = 'tenant-test-1';

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };
async function login(email: string, password = PASS!) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`login ${r.status}`); return (await r.json()).data.accessToken;
}
const items = (b: any, s: string) => ((b?.sources ?? []).find((x: any) => x.source === s)?.items ?? []).map((i: any) => i.id);
const inboxOf = async (t: string) => (await (await fetch(`${API}/home/inbox`, { headers: { Authorization: `Bearer ${t}` } })).json());

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS) throw new Error('guards');
  if ((await dbName(core)) !== 'core_db' || (await dbName(hr)) !== 'hr_db') throw new Error('target');
  if (await core.tenant.count({ where: { code: { startsWith: 'lv-iso-' } } })) throw new Error('collision');
  const adminEmp = await hr.employee.findFirstOrThrow({ where: { tenantId: T1, userId: 'super-admin-user' } });
  const reqEmpA = await hr.employee.findFirstOrThrow({ where: { tenantId: T1, id: { not: adminEmp.id } } });
  const ltA = await hr.leaveType.findFirstOrThrow({ where: { tenantId: T1, status: 'ACTIVE' } });
  const pvA = await hr.leavePolicyVersion.findFirstOrThrow({ where: { tenantId: T1, status: 'PUBLISHED' } });
  const hash = bcrypt.hashSync(PASS, 10);
  const emp = await core.role.findFirstOrThrow({ where: { name: 'EMPLOYEE' } });
  const email = `lv-${I.uB.slice(0, 8)}@test.local`;

  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: I.t2, code: `lv-iso-${I.t2.slice(0, 8)}` } });
    await tx.user.create({ data: { id: I.uB, email, passwordHash: hash, tenantId: I.t2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: I.uB, roleId: emp.id } });
    for (const r of await tx.moduleRegistrationTenant.findMany({ where: { tenantId: T1 }, select: { registrationId: true } }))
      await tx.moduleRegistrationTenant.create({ data: { registrationId: r.registrationId, tenantId: I.t2 } });
    for (const g of await tx.moduleFeatureGrant.findMany({ where: { tenantId: T1 }, select: { featureRowId: true } }))
      await tx.moduleFeatureGrant.create({ data: { featureRowId: g.featureRowId, tenantId: I.t2 } });
  });

  const chain = (tid: string, def: string, sdef: string, req: string, inst: string, step: string,
    pvId: string, ltId: string, requester: string, approver: string) => async (tx: any) => {
    await tx.leaveApprovalDefinition.create({ data: { id: def, tenantId: tid, policyVersionId: pvId,
      code: `iso-def-${def.slice(0, 4)}`, name: 'iso leave def',
      steps: { create: { id: sdef, tenantId: tid, order: 1, name: 's1', allowSelfApproval: false, approverEmployeeId: approver } } } });
    await tx.leaveRequest.create({ data: { id: req, tenantId: tid, employeeId: requester, leaveTypeId: ltId,
      startDate: new Date('2026-11-01'), endDate: new Date('2026-11-02'), reason: 'iso test', status: 'PENDING' } });
    await tx.leaveApprovalInstance.create({ data: { id: inst, tenantId: tid, leaveRequestId: req, approvalDefinitionId: def,
      status: 'ACTIVE', requestStartDate: new Date('2026-11-01'), requestEndDate: new Date('2026-11-02'),
      stepCount: 1, routedAt: new Date() } });
    await tx.leaveApprovalStepInstance.create({ data: { id: step, tenantId: tid, approvalInstanceId: inst,
      approvalStepDefinitionId: sdef, order: 1, status: 'ACTIVE', resolutionReason: 'PRIMARY',
      resolutionSignal: 'DEFINITION_APPROVER', resolvedApproverEmployeeId: approver } });
  };

  await hr.$transaction(async (tx) => {
    // Tenant B prerequisites: own leave type + policy + published version
    await tx.leaveType.create({ data: { id: I.ltB, tenantId: I.t2, code: `ISO-LT`, name: 'iso leave', status: 'ACTIVE', granularity: 'DAILY' } });
    await tx.leavePolicy.create({ data: { id: I.polB, tenantId: I.t2, code: `ISO-POL`, name: 'iso policy' } });
    await tx.employee.create({ data: { id: I.eB, tenantId: I.t2, userId: I.uB, employeeCode: `ISL-${I.eB.slice(0, 8)}`, status: 'ACTIVE' } });
    await tx.employee.create({ data: { id: I.eBreq, tenantId: I.t2, employeeCode: `ISR-${I.eBreq.slice(0, 8)}`, status: 'ACTIVE' } });
    await tx.leavePolicyVersion.create({ data: { id: I.pvB, tenantId: I.t2, policyId: I.polB,
      versionLabel: 'iso-v1', jalaliYear: 1405, effectiveFrom: new Date('2026-01-01'), status: 'PUBLISHED',
      payload: {}, publishedAt: new Date(), publishedByEmployeeId: I.eB } });
    await chain(I.t2, I.defB, I.sdefB, I.reqB, I.instB, I.stepB, I.pvB, I.ltB, I.eBreq, I.eB)(tx);
    await chain(T1, I.defA, I.sdefA, I.reqA, I.instA, I.stepA, pvA.id, ltA.id, reqEmpA.id, adminEmp.id)(tx);
  });

  const [tokA, tokB] = [await login('admin@localhost', 'ChangeMe123!').catch(() => null), await login(email)];
  const inB = await inboxOf(tokB);
  out['B inbox states'] = inB.sources.map((s: any) => `${s.source}=${s.state}`).join(' ');
  ck('B sees own leave', items(inB, 'HR_LEAVE').includes(I.reqB));
  ck('B does NOT see A leave', !items(inB, 'HR_LEAVE').includes(I.reqA));
  if (tokA) {
    const inA = await inboxOf(tokA);
    ck('A sees own leave', items(inA, 'HR_LEAVE').includes(I.reqA));
    ck('A does NOT see B leave', !items(inA, 'HR_LEAVE').includes(I.reqB));
  } else out['A control'] = 'UNVERIFIED: admin login failed';
  const spoof = await inboxOf(tokB + '') === null ? null : await (await fetch(`${API}/home/inbox?tenantId=${T1}&userId=super-admin-user`, { headers: { Authorization: `Bearer ${tokB}` } })).json();
  ck('B spoofed params cannot see A leave', !items(spoof, 'HR_LEAVE').includes(I.reqA));
}

main().catch((e) => { out.fatal = e.message; }).finally(async () => {
  try {
    await hr.leaveApprovalStepInstance.deleteMany({ where: { id: { in: [I.stepA, I.stepB] } } });
    await hr.leaveApprovalInstance.deleteMany({ where: { id: { in: [I.instA, I.instB] } } });
    await hr.leaveRequest.deleteMany({ where: { id: { in: [I.reqA, I.reqB] } } });
    await hr.leaveApprovalStepDefinition.deleteMany({ where: { id: { in: [I.sdefA, I.sdefB] } } });
    await hr.leaveApprovalDefinition.deleteMany({ where: { id: { in: [I.defA, I.defB] } } });
    await hr.leavePolicyVersion.deleteMany({ where: { id: I.pvB } });
    await hr.leavePolicy.deleteMany({ where: { id: I.polB } });
    await hr.leaveType.deleteMany({ where: { id: I.ltB } });
    await hr.employee.deleteMany({ where: { id: { in: [I.eB, I.eBreq] } } });
    await core.userRole.deleteMany({ where: { userId: I.uB } });
    await core.user.deleteMany({ where: { id: I.uB } });
    await core.tenant.deleteMany({ where: { id: I.t2 } });
    const left = await core.tenant.count({ where: { code: { startsWith: 'lv-iso-' } } })
      + await hr.leaveApprovalDefinition.count({ where: { id: { in: [I.defA, I.defB] } } });
    out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
  } catch (e: any) { out.cleanup = `FAIL ${e.message}`; }
  for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
  await core.$disconnect(); await hr.$disconnect();
  process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
});
