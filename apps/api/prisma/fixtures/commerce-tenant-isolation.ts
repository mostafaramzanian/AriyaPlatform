/**
 * Commerce tenant-isolation fixture — runs against the DISPOSABLE commerce db
 * (COM_ISO_DB env name). Creates purchase docs/lines, a config version,
 * pending CommercialApprovals (Path B) and pending WorkflowStepInstances in
 * RUNNING instances (Path A) for tenants A and B, then asserts /home/inbox
 * COMMERCE_APPROVAL items per actor on the isolated API (API_URL env).
 * Guards: ALLOW_TENANT_FIXTURE=1 + ISO_TEST_PASSWORD + COM_ISO_DB + API_URL.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';
import { PrismaClient as ComClient } from '../../src/generated/commerce-client';

const API = process.env.API_URL!;
const PASS = process.env.ISO_TEST_PASSWORD;
const core = new CoreClient();
const com = new ComClient({ datasources: { db: { url: process.env.COM_ISO_URL } } } as any);
const out: Record<string, string> = {};
const I = { t2: randomUUID(), uB: randomUUID(), uBreq: randomUUID(),
  docA: randomUUID(), docB: randomUUID(), lineA: randomUUID(), lineB: randomUUID(),
  cfgA: randomUUID(), cfgB: randomUUID(), apprA: randomUUID(), apprB: randomUUID(),
  defA: randomUUID(), defB: randomUUID(), verA: randomUUID(), verB: randomUUID(),
  stpA: randomUUID(), stpB: randomUUID(), instA: randomUUID(), instB: randomUUID(),
  siA: randomUUID(), siB: randomUUID() };
const T1 = 'tenant-test-1';
const ADMIN = 'super-admin-user';
const REQ_A = 'approver-user-1';

async function dbName(c: any) { return (await c.$queryRawUnsafe('SELECT current_database() AS d'))[0].d; }
const ck = (n: string, ok: boolean) => { out[n] = ok ? 'PASS' : 'FAIL'; };
async function login(email: string, password = PASS!) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!r.ok) throw new Error(`login ${r.status}`); return (await r.json()).data.accessToken;
}
const items = (b: any, s: string) => ((b?.sources ?? []).find((x: any) => x.source === s)?.items ?? []).map((i: any) => i.id);
const inboxOf = async (t: string, qs = '') => (await (await fetch(`${API}/home/inbox${qs}`, { headers: { Authorization: `Bearer ${t}` } })).json());

async function main() {
  if (process.env.ALLOW_TENANT_FIXTURE !== '1' || !PASS || !process.env.COM_ISO_DB || !API) throw new Error('guards');
  const cdb = await dbName(com);
  if ((await dbName(core)) !== 'core_db' || cdb !== process.env.COM_ISO_DB) throw new Error(`target ${cdb}`);
  if (await core.tenant.count({ where: { code: { startsWith: 'com-iso-' } } })) throw new Error('collision');
  const sa = await core.role.findFirstOrThrow({ where: { name: 'SUPER_ADMIN' } });
  const hash = bcrypt.hashSync(PASS, 10);
  const email = `com-${I.uB.slice(0, 8)}@test.local`, emailReq = `comr-${I.uBreq.slice(0, 8)}@test.local`;

  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: I.t2, code: `com-iso-${I.t2.slice(0, 8)}` } });
    for (const [id, mail] of [[I.uB, email], [I.uBreq, emailReq]] as const)
      await tx.user.create({ data: { id, email: mail, passwordHash: hash, tenantId: I.t2, status: 'EMPLOYEE', emailVerified: true } });
    await tx.userRole.create({ data: { userId: I.uB, roleId: sa.id } });
    for (const r of await tx.moduleRegistrationTenant.findMany({ where: { tenantId: T1 }, select: { registrationId: true } }))
      await tx.moduleRegistrationTenant.create({ data: { registrationId: r.registrationId, tenantId: I.t2 } });
    for (const g of await tx.moduleFeatureGrant.findMany({ where: { tenantId: T1 }, select: { featureRowId: true } }))
      await tx.moduleFeatureGrant.create({ data: { featureRowId: g.featureRowId, tenantId: I.t2 } });
  });

  const doc = (id: string, tid: string, req: string, n: string) =>
    ({ id, tenantId: tid, documentNumber: n, kind: 'PURCHASE_REQUEST' as any, status: 'SUBMITTED' as any, requesterId: req });
  const line = (id: string, tid: string, d: string) =>
    ({ id, tenantId: tid, purchaseDocumentId: d, lineNumber: 1, lineType: 'STANDARD' as any, quantity: 1 });
  const cfg = (id: string, tid: string) => ({ id, tenantId: tid, status: 'PUBLISHED' as any, versionLabel: 'iso-v1',
    assignmentTrigger: 'PURCHASE_SUBMITTED' as any, noAssignmentBehavior: 'LEAVE_UNASSIGNED' as any,
    matchBehavior: 'HIGHEST_PRIORITY' as any, assignmentRules: {}, approvalActivation: 'NOT_REQUIRED' as any,
    projectionPolicy: 'ALL_LINES' as any });
  const appr = (id: string, tid: string, docId: string, lineId: string, cfgId: string, user: string) =>
    ({ id, tenantId: tid, purchaseDocumentId: docId, purchaseLineId: lineId, configurationVersionId: cfgId,
      status: 'PENDING' as any, approver: 'CONFIGURED_USER' as any, approverUserId: user });
  const wf = (tid: string, def: string, ver: string, stp: string, inst: string, si: string,
    subject: string, approver: string) => async (tx: any) => {
    await tx.workflowDefinition.create({ data: { id: def, tenantId: tid, code: `iso-${def.slice(0, 4)}`, name: 'iso wf' } });
    await tx.workflowDefinitionVersion.create({ data: { id: ver, tenantId: tid, workflowDefinitionId: def,
      versionLabel: 'iso-v1', status: 'PUBLISHED' } });
    await tx.workflowStep.create({ data: { id: stp, tenantId: tid, workflowDefinitionVersionId: ver,
      stepKey: 's1', displayName: 's1', mandatory: true, executionMode: 'SEQUENTIAL', ordering: 1 } });
    await tx.workflowInstance.create({ data: { id: inst, tenantId: tid, workflowDefinitionVersionId: ver,
      subjectType: 'PURCHASE_DOCUMENT', subjectId: subject, status: 'RUNNING' } });
    await tx.workflowStepInstance.create({ data: { id: si, tenantId: tid, workflowInstanceId: inst,
      workflowStepId: stp, scopeType: 'DOCUMENT', scopeId: subject, status: 'PENDING',
      resolvedApproverId: approver } });
  };

  await com.$transaction(async (tx) => {
    for (const [t, d, l, c, a, req, apprUser] of [
      [T1, I.docA, I.lineA, I.cfgA, I.apprA, REQ_A, ADMIN],
      [I.t2, I.docB, I.lineB, I.cfgB, I.apprB, I.uBreq, I.uB]] as const) {
      await tx.purchaseDocument.create({ data: doc(d, t, req, `ISO-${d.slice(0, 6)}`) });
      await tx.purchaseLine.create({ data: line(l, t, d) });
      await tx.commercialConfigurationVersion.create({ data: cfg(c, t) });
      await tx.commercialApproval.create({ data: appr(a, t, d, l, c, apprUser) });
    }
    await wf(T1, I.defA, I.verA, I.stpA, I.instA, I.siA, I.docA, ADMIN)(tx);
    await wf(I.t2, I.defB, I.verB, I.stpB, I.instB, I.siB, I.docB, I.uB)(tx);
  });

  const [tokA, tokB] = [await login('admin@localhost', 'ChangeMe123!').catch(() => null), await login(email)];
  const inB = await inboxOf(tokB);
  const idsB = items(inB, 'COMMERCE_APPROVAL');
  ck('B sees own step (A-path)', idsB.includes(I.siB));
  ck('B sees own approval (B-path)', idsB.includes(I.apprB));
  ck('B does NOT see A step', !idsB.includes(I.siA));
  ck('B does NOT see A approval', !idsB.includes(I.apprA));
  if (tokA) {
    const idsA = items(await inboxOf(tokA), 'COMMERCE_APPROVAL');
    ck('A sees own step (A-path)', idsA.includes(I.siA));
    ck('A sees own approval (B-path)', idsA.includes(I.apprA));
    ck('A does NOT see B step', !idsA.includes(I.siB));
    ck('A does NOT see B approval', !idsA.includes(I.apprB));
  } else out['A control'] = 'UNVERIFIED: admin login failed';
  const spoof = await inboxOf(tokB, `?tenantId=${T1}&userId=${ADMIN}`);
  const spoofIds = items(spoof, 'COMMERCE_APPROVAL');
  ck('B spoofed params cannot see A items', !spoofIds.includes(I.siA) && !spoofIds.includes(I.apprA));
}

main().catch((e) => { out.fatal = (e as Error).message?.slice(0, 600); }).finally(async () => {
  try {
    await com.workflowStepInstance.deleteMany({ where: { id: { in: [I.siA, I.siB] } } });
    await com.workflowInstance.deleteMany({ where: { id: { in: [I.instA, I.instB] } } });
    await com.workflowStep.deleteMany({ where: { id: { in: [I.stpA, I.stpB] } } });
    await com.workflowDefinitionVersion.deleteMany({ where: { id: { in: [I.verA, I.verB] } } });
    await com.workflowDefinition.deleteMany({ where: { id: { in: [I.defA, I.defB] } } });
    await com.commercialApproval.deleteMany({ where: { id: { in: [I.apprA, I.apprB] } } });
    await com.commercialConfigurationVersion.deleteMany({ where: { id: { in: [I.cfgA, I.cfgB] } } });
    await com.purchaseLine.deleteMany({ where: { id: { in: [I.lineA, I.lineB] } } });
    await com.purchaseDocument.deleteMany({ where: { id: { in: [I.docA, I.docB] } } });
    await core.userRole.deleteMany({ where: { userId: I.uB } });
    await core.user.deleteMany({ where: { id: { in: [I.uB, I.uBreq] } } });
    await core.tenant.deleteMany({ where: { id: I.t2 } });
    const left = await core.tenant.count({ where: { code: { startsWith: 'com-iso-' } } })
      + await com.commercialApproval.count({ where: { id: { in: [I.apprA, I.apprB] } } });
    out.cleanup = left === 0 ? 'PASS' : `FAIL ${left}`;
  } catch (e: any) { out.cleanup = `FAIL ${(e as Error).message?.slice(0, 300)}`; }
  for (const [k, v] of Object.entries(out)) console.log(`${String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
  await core.$disconnect(); await com.$disconnect();
  process.exit(Object.values(out).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
});
