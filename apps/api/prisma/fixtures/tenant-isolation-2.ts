/**
 * Tenant-isolation integration fixture — disposable Tenant B + live API assertions.
 * Bounded, manifest-tracked, self-cleaning. Requires ALLOW_TENANT_FIXTURE=1 and
 * ISO_TEST_PASSWORD in env. Writes ONLY to core_db + correspondence_db on the
 * verified local dev instance; never to any other target.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync, renameSync, existsSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import bcrypt from 'bcryptjs';
import { PrismaClient as CoreClient } from '../../src/generated/core-client';
import { PrismaClient as CorrClient } from '../../src/generated/correspondence-client';

const API = process.env.API_BASE_URL ?? 'http://localhost:13001/api/v1';
const PASS = process.env.ISO_TEST_PASSWORD;
const FLAG = process.env.ALLOW_TENANT_FIXTURE;
const RUN = `iso-${Date.now()}`;
const T1 = 'tenant-test-1';
const T2_CODE = 'tenant-isolation-test-2';
const EMAILS = { a: 'iso1@test.local', b: 'iso2@test.local', v: 'iso2v@test.local' };
const MANIFEST = path.join(__dirname, '.tenant-isolation-2.manifest.json');

const core = new CoreClient();
const corr = new CorrClient();
const results: Record<string, string> = {};
const manifest: any = { runId: RUN, createdAt: new Date().toISOString(), status: 'prepared', ids: {}, records: {} };

function saveManifest() {
  const tmp = MANIFEST + '.tmp';
  writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  renameSync(tmp, MANIFEST);
}
function fail(msg: string): never { console.error('FAIL:', msg); throw new Error(msg); }
async function dbName(c: any): Promise<string> {
  const r = await c.$queryRawUnsafe('SELECT current_database() AS d');
  return r[0].d;
}
async function login(email: string): Promise<string> {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASS }),
  });
  if (!res.ok) fail(`login ${email} -> ${res.status}`);
  return (await res.json()).data.accessToken;
}
async function api(token: string, path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const hasId = (list: any[], id: string) => Array.isArray(list) && list.some((i) => i.id === id);
const src = (body: any, id: string) => body?.sources?.find((s: any) => s.source === id);

async function main() {
  if (FLAG !== '1') fail('ALLOW_TENANT_FIXTURE=1 required');
  if (!PASS) fail('ISO_TEST_PASSWORD required');
  if (existsSync(MANIFEST)) fail('incomplete manifest exists — recover first');
  if ((await dbName(core)) !== 'core_db') fail('core target mismatch');
  if ((await dbName(corr)) !== 'correspondence_db') fail('correspondence target mismatch');
  const clash = await core.user.findMany({ where: { email: { in: Object.values(EMAILS) } } });
  if (clash.length) fail(`pre-existing actor: ${clash.map((u) => u.email)}`);
  if (await core.tenant.findFirst({ where: { code: T2_CODE } })) fail(`tenant code exists: ${T2_CODE}`);

  const ids = manifest.ids = {
    tenant2: randomUUID(), uA: randomUUID(), uB: randomUUID(), uV: randomUUID(),
    notifA: randomUUID(), notifB: randomUUID(), convA: randomUUID(), convB: randomUUID(),
    letterA: randomUUID(), letterB: randomUUID(), grants: [] as string[], regs: [] as string[],
  };
  const hash = bcrypt.hashSync(PASS, 10);
  const roles = await core.role.findMany({ where: { name: { in: ['EMPLOYEE', 'VISITOR'] } }, select: { id: true, name: true } });
  const roleId = (n: string) => roles.find((r) => r.name === n)!.id;
  saveManifest();

  // --- fixture creation (core, atomic) ---
  await core.$transaction(async (tx) => {
    await tx.tenant.create({ data: { id: ids.tenant2, code: T2_CODE } });
    const mkUser = (id: string, email: string, tenantId: string) =>
      tx.user.create({ data: { id, email, passwordHash: hash, tenantId, status: 'EMPLOYEE', emailVerified: true } });
    await mkUser(ids.uA, EMAILS.a, T1);
    await mkUser(ids.uB, EMAILS.b, ids.tenant2);
    await mkUser(ids.uV, EMAILS.v, ids.tenant2);
    await tx.userRole.create({ data: { userId: ids.uA, roleId: roleId('EMPLOYEE') } });
    await tx.userRole.create({ data: { userId: ids.uB, roleId: roleId('EMPLOYEE') } });
    await tx.userRole.create({ data: { userId: ids.uV, roleId: roleId('VISITOR') } });
    await tx.notification.createMany({ data: [
      { id: ids.notifA, userId: ids.uA, tenantId: T1, title: 'iso-notif-A', body: RUN },
      { id: ids.notifB, userId: ids.uB, tenantId: ids.tenant2, title: 'iso-notif-B', body: RUN },
    ]});
    for (const [cid, uid, tid, nm] of [[ids.convA, ids.uA, T1, 'iso-conv-A'], [ids.convB, ids.uB, ids.tenant2, 'iso-conv-B']] as const) {
      await tx.conversation.create({ data: { id: cid, type: 'GROUP', name: nm, tenantId: tid, createdBy: uid,
        members: { create: { userId: uid } },
        messages: { create: { senderId: uid, body: `iso ${RUN}` } } } });
    }
    // mirror entitlements from Tenant A (Variant A baseline)
    const regs = await tx.moduleRegistrationTenant.findMany({ where: { tenantId: T1 }, select: { registrationId: true } });
    for (const r of regs) {
      const id = randomUUID();
      await tx.moduleRegistrationTenant.create({ data: { id, registrationId: r.registrationId, tenantId: ids.tenant2 } });
      ids.regs.push(id);
    }
    const grants = await tx.moduleFeatureGrant.findMany({ where: { tenantId: T1 }, select: { featureRowId: true } });
    for (const g of grants) {
      const id = randomUUID();
      await tx.moduleFeatureGrant.create({ data: { id, featureRowId: g.featureRowId, tenantId: ids.tenant2 } });
      ids.grants.push(id);
    }
  });
  manifest.status = 'core-created'; saveManifest();

  // --- correspondence (own db, own transaction) ---
  await corr.$transaction(async (tx) => {
    for (const [lid, uid, tid, subj] of [[ids.letterA, ids.uA, T1, 'iso-letter-A'], [ids.letterB, ids.uB, ids.tenant2, 'iso-letter-B']] as const) {
      await tx.letter.create({ data: { id: lid, tenantId: tid, senderId: uid, subject: subj, bodyHtml: `<p>${RUN}</p>`,
        status: 'SENT', sentAt: new Date(), letterNumber: `ISO-${RUN}-${lid.slice(0, 8)}`, sendKey: `iso-${lid}`,
        recipients: { create: { userId: uid, tenantId: tid, state: 'DELIVERED', deliveredAt: new Date() } } } });
    }
  });
  manifest.status = 'fixtures-created'; saveManifest();

  // --- live assertions ---
  const [tokA, tokB, tokV] = [await login(EMAILS.a), await login(EMAILS.b), await login(EMAILS.v)];

  // Notifications + Messenger + Correspondence via /home/inbox
  const [inA, inB, inV] = await Promise.all([api(tokA, '/home/inbox'), api(tokB, '/home/inbox'), api(tokV, '/home/inbox')]);
  const ck = (name: string, cond: boolean) => { results[name] = cond ? 'PASS' : 'FAIL'; };

  ck('A.notification sees own id', hasId(src(inA.body, 'NOTIFICATION')?.items, ids.notifA));
  ck('A.notification not B id', !hasId(src(inA.body, 'NOTIFICATION')?.items, ids.notifB));
  ck('B.notification sees own id', hasId(src(inB.body, 'NOTIFICATION')?.items, ids.notifB));
  ck('B.notification not A id', !hasId(src(inB.body, 'NOTIFICATION')?.items, ids.notifA));
  ck('A.message sees own conv', hasId(src(inA.body, 'MESSAGE')?.items, ids.convA));
  ck('B.message not A conv', !hasId(src(inB.body, 'MESSAGE')?.items, ids.convA));
  ck('B.message sees own conv', hasId(src(inB.body, 'MESSAGE')?.items, ids.convB));
  const corrItems = (b: any) => (src(b, 'CORRESPONDENCE')?.items ?? []).map((i: any) => i.title);
  ck('A.corr sees own letter', corrItems(inA.body).includes('iso-letter-A'));
  ck('B.corr not A letter', !corrItems(inB.body).includes('iso-letter-A'));
  ck('B.corr sees own letter', corrItems(inB.body).includes('iso-letter-B'));

  // Entitlement Variant A: HR sources pass permission filter (EMPLOYEE) + entitlements present -> READY
  ck('B.HR_LEAVE READY (variant A)', src(inB.body, 'HR_LEAVE')?.state === 'READY');
  results['B.HR_MISSION (variant A)'] = `observed: ${src(inB.body, 'HR_MISSION')?.state ?? 'absent'}`;

  // Server-derived identity: spoofed params must not widen
  const spoof = await api(tokB, `/home/inbox?tenantId=${T1}&userId=iso1`);
  ck('B.spoofed params still tenant-B', !hasId(src(spoof.body, 'NOTIFICATION')?.items, ids.notifA));

  // VISITOR: permission-gated sources absent; []-sources present but own-scoped
  ck('V.HR_LEAVE absent (perm filter)', src(inV.body, 'HR_LEAVE') === undefined);
  ck('V.FINANCIAL absent', src(inV.body, 'FINANCIAL_CHECK') === undefined);
  ck('V.NOTIFICATION present, own-scoped', src(inV.body, 'NOTIFICATION') !== undefined && !hasId(src(inV.body, 'NOTIFICATION')?.items, ids.notifA) && !hasId(src(inV.body, 'NOTIFICATION')?.items, ids.notifB));

  // Entitlement Variant B: remove hr/leave grant only
  const leaveRow = await core.moduleFeature.findFirst({ where: { moduleId: 'hr', featureId: 'leave' }, select: { id: true } });
  if (!leaveRow) { results['variantB'] = 'SKIP: hr/leave feature row missing'; }
  else {
    const del = await core.moduleFeatureGrant.deleteMany({ where: { featureRowId: leaveRow.id, tenantId: ids.tenant2 } });
    if (del.count !== 1) fail('expected to remove exactly 1 hr/leave grant for t2');
    manifest.variantB = { removedFeatureRowId: leaveRow.id }; saveManifest();
    const inB2 = await api(tokB, '/home/inbox');
    ck('B.HR_LEAVE FORBIDDEN (variant B)', src(inB2.body, 'HR_LEAVE')?.state === 'FORBIDDEN');
    results['B.HR_MISSION (variant B)'] = `observed: ${src(inB2.body, 'HR_MISSION')?.state ?? 'absent'}`;
  }

  // Announcements read-only
  const pubCount = await core.announcement.count({ where: { status: 'PUBLISHED' } });
  if (pubCount === 0) {
    results['announcements'] = 'UNVERIFIED: no pre-existing published announcement';
  } else {
    const [annA, annB] = await Promise.all([api(tokA, '/announcements'), api(tokB, '/announcements')]);
    ck('announcements A sees published', annA.status === 200 && annB.status === 200 && annA.body.total > 0);
    ck('announcements B isolated', (annB.body?.total ?? -1) === 0);
  }
  const annDenied = await api(tokV, '/announcements/management');
  ck('announcements manage denied (no grant)', annDenied.status === 403);
}

const cleanup = async () => {
  const e = manifest.ids ?? {};
  try {
    await corr.letter.deleteMany({ where: { id: { in: [e.letterA, e.letterB].filter(Boolean) } } });
    await core.notification.deleteMany({ where: { id: { in: [e.notifA, e.notifB].filter(Boolean) } } });
    await core.conversation.deleteMany({ where: { id: { in: [e.convA, e.convB].filter(Boolean) } } });
    await core.userRole.deleteMany({ where: { userId: { in: [e.uA, e.uB, e.uV].filter(Boolean) } } });
    await core.user.deleteMany({ where: { id: { in: [e.uA, e.uB, e.uV].filter(Boolean) } } });
    if (e.tenant2) await core.tenant.delete({ where: { id: e.tenant2 } }); // cascades grants/memberships
    const left = await core.user.count({ where: { email: { in: Object.values(EMAILS) } } })
      + await core.tenant.count({ where: { code: T2_CODE } })
      + await core.moduleFeatureGrant.count({ where: { tenantId: e.tenant2 ?? 'x' } });
    results['cleanup'] = left === 0 ? 'PASS: all fixture records removed' : `FAIL: ${left} leftover`;
    if (left === 0 && existsSync(MANIFEST)) rmSync(MANIFEST);
  } catch (err: any) { results['cleanup'] = `FAIL: ${err.message}`; }
};

main()
  .catch((e) => { results['fatal'] = e.message; })
  .finally(async () => {
    await cleanup();
    for (const [k, v] of Object.entries(results)) console.log(`${v === 'PASS' || String(v).startsWith('PASS') ? 'PASS' : '----'} ${k}: ${v}`);
    await core.$disconnect(); await corr.$disconnect();
    process.exit(Object.values(results).some((v) => String(v).startsWith('FAIL')) ? 1 : 0);
  });
