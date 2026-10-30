#!/usr/bin/env node
/**
 * PHASE 7.29 — the isolated, fail-closed runner for the MULTI-PROCESS revocation scenario.
 *
 * WHY A RUNNER AND NOT A `jest` INVOCATION
 * ---------------------------------------
 * The scenario's whole claim is that revocation crosses process boundaries: one process revokes while
 * another already holds sockets and has no broker. That cannot be expressed inside one jest process,
 * so this script starts THREE of them (node-a, node-b, node-c), coordinates them through files it
 * owns, and reports each one's exit code. Everything it does to the database is gated exactly the way
 * Phase 7.28 §C gated the 49F runner, because the failure mode of a "test" runner is not being slow —
 * it is writing to a database nobody meant to touch.
 *
 * THE GATES, IN ORDER (all refusals, none warnings)
 * ------------------------------------------------
 *   1. the endpoint comes from ONE value in an env file, and must be in the allowlist;
 *   2. it must NOT be on the never-touch list (the staging proxy on :5545 is refused by policy);
 *   3. the database name must match this phase's pattern (`core_db_p729…`) and must not equal the
 *      shared database named in that file;
 *   4. the cluster's identity is read with `pg_control_system()` and must be acknowledged by
 *      `E2E_729_ACCEPT_CLUSTER` (a forbidden id is refused outright);
 *   5. `--prepare-db` is the ONLY path that creates or migrates anything, and it runs after 1–4.
 *
 * WHAT IT NEVER DOES: stop or restart a shared process, touch a PM2 app, kill by process name, print a
 * token, a key or a credentialed connection string, or keep the minted credentials after the run —
 * the coordination directory is removed in a `finally`.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const dotenv = require('dotenv');
const { Client } = require('pg');

const API_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(API_DIR, '..', '..');
const JEST_BIN = path.join(REPO_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
const JEST_CONFIG = path.join(API_DIR, 'jest-revocation-729.config.js');
const SPEC = 'test/revocation-multiprocess.e2e-spec.ts';
const EVIDENCE_ROOT = path.join(REPO_ROOT, '.tmp-p729-evidence', 'multiprocess');

/** The only endpoints this runner may reach. */
const DEFAULT_ALLOWED_ENDPOINTS = ['localhost:15433', '127.0.0.1:15433'];

/** Endpoints refused even if someone adds them to the allowlist: the staging proxy is one. */
const REFUSED_ENDPOINTS = [
  'localhost:5545',
  '127.0.0.1:5545',
  'staging:5545',
  'localhost:5432',
  '127.0.0.1:5432',
];

const DATABASE_PATTERN = /^core_db_p729[a-z0-9_]{0,20}$/;
const DEFAULT_DATABASE = 'core_db_p729iso';

/** Fixture identities. Fixed, so a re-run on a reused database finds the same rows. */
const TENANT_ID = '72900000-0000-4000-8000-000000000001';
const TENANT_CODE = 'p729-isolated';
const VICTIM_ID = '72900000-0000-4000-8000-000000000002';
const BYSTANDER_ID = '72900000-0000-4000-8000-000000000003';

class Refused extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'Refused';
    this.detail = detail;
  }
}

const args = process.argv.slice(2);
const flags = {};
for (const arg of args) {
  if (!arg.startsWith('--')) continue;
  const [key, value] = arg.slice(2).split('=');
  flags[key] = value === undefined ? true : value;
}

const label = typeof flags.label === 'string' ? flags.label : 'revocation-729';
const prepareDb = flags['prepare-db'] === true;
const prepareOnly = flags['prepare-only'] === true;
const runId = `${label}-${new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .slice(0, 15)}-${randomBytes(3).toString('hex')}`;
const runDir = path.join(EVIDENCE_ROOT, runId);
const coordDir = path.join(runDir, 'coord');
const log = (line) => console.log(`[729] ${line}`);

function resolveEnvFile(value) {
  const candidate = path.resolve(API_DIR, value);
  if (!fs.existsSync(candidate)) throw new Refused('env file not found', { file: candidate });
  return candidate;
}

/**
 * The env file is resolved LAZILY, so a missing file is a recorded REFUSAL (exit 2) rather than a
 * crash during module evaluation. A refusal an operator can read is worth more than a stack trace,
 * and the exit code is what a CI step branches on.
 */
let resolvedEnvFile = null;
function envFile() {
  if (resolvedEnvFile === null) {
    resolvedEnvFile = resolveEnvFile(process.env.E2E_729_ENV_FILE || flags['target-env'] || '.env');
  }
  return resolvedEnvFile;
}

const database = flags.database || process.env.E2E_729_DATABASE || DEFAULT_DATABASE;
const allowedEndpoints = (
  process.env.E2E_729_ALLOWED_ENDPOINTS || DEFAULT_ALLOWED_ENDPOINTS.join(',')
)
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

function maskUrl(raw) {
  try {
    const url = new URL(raw);
    return `${url.hostname}:${url.port || '5432'}/${url.pathname.replace(/^\//, '') || '(default)'}`;
  } catch {
    return '(unparseable)';
  }
}

function withDatabase(raw, name) {
  const url = new URL(raw);
  url.pathname = `/${name}`;
  return url.toString();
}

function resolveTarget() {
  const envPath = envFile();
  if (!fs.existsSync(envPath)) {
    throw new Refused('env file with the cluster endpoint not found', { envPath });
  }

  const parsed = dotenv.parse(fs.readFileSync(envPath));
  const base = (parsed.CORE_DATABASE_URL || '').trim();
  if (!/^postgres(ql)?:\/\//.test(base)) {
    throw new Refused('CORE_DATABASE_URL is missing or not a postgres URL', { envPath });
  }

  const url = new URL(base);
  const endpoint = `${url.hostname}:${url.port || '5432'}`;
  const baseDatabase = url.pathname.replace(/^\//, '');

  if (REFUSED_ENDPOINTS.includes(endpoint)) {
    throw new Refused('resolved endpoint is on the never-touch list', { endpoint });
  }
  if (!allowedEndpoints.includes(endpoint)) {
    throw new Refused('resolved endpoint is not in the allowlist', { endpoint, allowedEndpoints });
  }
  if (!DATABASE_PATTERN.test(database)) {
    throw new Refused('isolated database name does not match the phase pattern', {
      database,
      pattern: DATABASE_PATTERN.source,
    });
  }
  if (database === baseDatabase) {
    throw new Refused('isolated database name equals the shared database in the env file', {
      database,
    });
  }

  return {
    base,
    endpoint,
    database,
    target: withDatabase(base, database),
    admin: withDatabase(base, 'postgres'),
    source: path.basename(envPath),
  };
}

async function probeCluster(target) {
  const client = new Client({ connectionString: target.admin });
  try {
    await client.connect();
  } catch (err) {
    throw new Refused('could not connect to the resolved cluster', {
      endpoint: target.endpoint,
      reason: err.message,
    });
  }

  try {
    const { rows } = await client.query(
      'SELECT system_identifier::text AS id FROM pg_control_system()',
    );
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      target.database,
    ]);
    return { systemId: rows[0]?.id ?? '', databaseExists: exists.rowCount > 0 };
  } finally {
    await client.end();
  }
}

function authorizeCluster(systemId) {
  const forbidden = (process.env.E2E_PG_FORBIDDEN_SYSTEM_IDS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (systemId && forbidden.includes(systemId)) {
    throw new Refused('resolved cluster is listed in E2E_PG_FORBIDDEN_SYSTEM_IDS', { systemId });
  }

  const expected = (process.env.E2E_PG_EXPECTED_SYSTEM_ID || '').trim();
  if (expected) {
    if (systemId !== expected) {
      throw new Refused('resolved cluster does not match E2E_PG_EXPECTED_SYSTEM_ID', { systemId });
    }
    return 'pinned by E2E_PG_EXPECTED_SYSTEM_ID';
  }

  const acknowledged = (process.env.E2E_729_ACCEPT_CLUSTER || '').trim();
  if (!acknowledged) {
    throw new Refused('no cluster identity attestation: set E2E_729_ACCEPT_CLUSTER', { systemId });
  }
  if (acknowledged !== systemId) {
    throw new Refused('E2E_729_ACCEPT_CLUSTER does not match the resolved cluster', { systemId });
  }
  return 'acknowledged by E2E_729_ACCEPT_CLUSTER';
}

async function ensureDatabase(target) {
  const client = new Client({ connectionString: target.admin });
  await client.connect();
  try {
    await client.query(`CREATE DATABASE "${target.database}"`);
    return 'created';
  } catch (err) {
    if (/already exists/i.test(err.message)) return 'already existed';
    throw err;
  } finally {
    await client.end();
  }
}

function migrateIsolatedCore(target) {
  const result = spawnSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'node_modules', 'prisma', 'build', 'index.js'),
      'migrate',
      'deploy',
      '--schema=prisma/core/schema.prisma',
    ],
    {
      cwd: API_DIR,
      env: { ...process.env, CORE_DATABASE_URL: target.target },
      encoding: 'utf8',
    },
  );
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

/**
 * Writes the two fixture identities and resets their credential version.
 *
 * THE RESET IS PART OF THE FIXTURE, not housekeeping: a second run on a reused database would
 * otherwise start the victim at version 2 while the scenario mints at version 1, and every assertion
 * would be about a token that was already stale. The rows themselves are reused by id, so no account
 * accumulates across runs.
 */
async function seedFixtures(target) {
  const client = new Client({ connectionString: target.target });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO "Tenant" ("id","code","createdAt","updatedAt") VALUES ($1,$2,now(),now())
       ON CONFLICT ("id") DO NOTHING`,
      [TENANT_ID, TENANT_CODE],
    );
    for (const [id, email] of [
      [VICTIM_ID, 'p729-victim@e2e.invalid'],
      [BYSTANDER_ID, 'p729-bystander@e2e.invalid'],
    ]) {
      await client.query(
        `INSERT INTO "User" ("id","email","passwordHash","status","tokenVersion","createdAt","updatedAt","tenantId")
         VALUES ($1,$2,'unused-in-this-scenario','EMPLOYEE',1,now(),now(),$3)
         ON CONFLICT ("id") DO UPDATE SET "tenantId" = EXCLUDED."tenantId"`,
        [id, email, TENANT_ID],
      );
      await client.query(
        `UPDATE "User" SET "tokenVersion" = 1, "updatedAt" = now() WHERE "id" = $1`,
        [id],
      );
      await client.query(`DELETE FROM "RefreshToken" WHERE "userId" = $1`, [id]);
    }
    return { tenant: TENANT_ID, victim: VICTIM_ID, bystander: BYSTANDER_ID };
  } finally {
    await client.end();
  }
}

/** Fresh RSA material per run, in the shape `TokenPolicy` reads. Values are never printed. */
function ephemeralSigningMaterial() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = `e2e729-${randomBytes(4).toString('hex')}`;
  return {
    summary: `deployment RS256 with a per-run 2048-bit key (kid=${kid})`,
    env: {
      JWT_SIGNING_KEYS: JSON.stringify([
        {
          kid,
          publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
          privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
          activatedAt: new Date().toISOString(),
        },
      ]),
      JWT_ACTIVE_KEY_ID: kid,
    },
  };
}

/**
 * The child environment. Three things are deliberate:
 *
 *   * `RABBITMQ_URL` is REMOVED, because "no broker" is the hard case this scenario exists to prove:
 *     a process that never receives an event must still refuse the revoked identity.
 *   * `AUTH_PRINCIPAL_RECHECK_MS` is short, so the cross-process assertions complete quickly instead
 *     of waiting out the production interval. It bounds how long the QUESTION waits; it is not a
 *     cache of the answer.
 *   * every other key source is removed, so this run's posture is the one it generated.
 */
function buildChildEnv(target, material, role) {
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    ...material.env,
    JWT_SECRET: randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
    CORE_DATABASE_URL: target.target,
    E2E_729_ROLE: role,
    E2E_729_COORD_DIR: coordDir,
    E2E_729_VICTIM_ID: VICTIM_ID,
    E2E_729_BYSTANDER_ID: BYSTANDER_ID,
    E2E_729_TENANT_ID: TENANT_ID,
    E2E_729_RUN_ID: runId,
    E2E_729_DATABASE: target.database,
    AUTH_PRINCIPAL_RECHECK_MS: process.env.E2E_729_RECHECK_MS || '1500',
  };

  delete env.RABBITMQ_URL;
  delete env.JWT_ASYMMETRIC_PUBLIC_KEY;
  delete env.JWT_ASYMMETRIC_PRIVATE_KEY;
  delete env.JWT_ASYMMETRIC_KEY_ID;
  delete env.JWT_JWKS_URI;

  return env;
}

/** Starts ONE jest process for one role. Its pid is kept so it — and only it — can be stopped. */
function runRole(role, env) {
  const logFile = path.join(runDir, `${role}.log`);
  const fd = fs.openSync(logFile, 'a');
  const child = spawn(
    process.execPath,
    // `--experimental-vm-modules` is not optional here: the Nest packages in this repository are
    // loaded as ES modules, and without it jest refuses the very first import. The 49F runner spawns
    // its child the same way, for the same reason.
    ['--experimental-vm-modules', JEST_BIN, '--config', JEST_CONFIG, '--runInBand', '--ci', SPEC],
    { cwd: API_DIR, env, stdio: ['ignore', fd, fd], windowsHide: true },
  );

  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });

  return { role, child, exited, logFile };
}

const coordPath = (name) => path.join(coordDir, name);

function signalExists(name) {
  return fs.existsSync(coordPath(name));
}

function readSignalFile(name) {
  return JSON.parse(fs.readFileSync(coordPath(name), 'utf8'));
}

async function waitForSignal(name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!signalExists(name)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${name}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return readSignalFile(name);
}

function writeEvidence(meta) {
  fs.writeFileSync(path.join(runDir, 'scenario.json'), `${JSON.stringify(meta, null, 2)}\n`);
}

/** Every refusal is recorded where an operator can read it, not only printed. */
function recordRefusal(error) {
  const file = path.join(REPO_ROOT, '.tmp-p729-evidence', 'target-safety.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { refusals: [] };
  existing.refusals.push({
    at: new Date().toISOString(),
    runId,
    reason: error.message,
    detail: error.detail ?? {},
  });
  fs.writeFileSync(file, `${JSON.stringify(existing, null, 2)}\n`);
}

async function main() {
  fs.mkdirSync(runDir, { recursive: true });

  const target = resolveTarget();
  log(`target ${maskUrl(target.target)} (from ${target.source})`);

  const probe = await probeCluster(target);
  const attestation = authorizeCluster(probe.systemId);
  log(`cluster attested: ${attestation}`);

  const meta = {
    phase: '7.29',
    runId,
    target: maskUrl(target.target),
    database: target.database,
    clusterSystemId: probe.systemId,
    attestation,
    posture: 'RS256 deployment (per-run key), no broker in any process',
    recheckMs: process.env.E2E_729_RECHECK_MS || '1500',
  };

  let prepare = null;
  if (prepareDb || prepareOnly) {
    const created = await ensureDatabase(target);
    const migration = migrateIsolatedCore(target);
    if (migration.status !== 0) {
      throw new Error(`core migration failed (exit ${migration.status}): ${migration.output.slice(-600)}`);
    }
    prepare = { created, migration: 'applied', migrationStatus: migration.status };
    meta.prepare = prepare;
    log(`database ${created}; migrations applied`);
  } else if (!probe.databaseExists) {
    throw new Refused('the isolated database does not exist; run with --prepare-db', {
      database: target.database,
    });
  }

  if (prepareOnly) {
    writeEvidence({ ...meta, outcome: 'prepare-only' });
    log('prepare complete (no scenario was run)');
    return 0;
  }

  const material = ephemeralSigningMaterial();
  meta.signing = material.summary;
  await seedFixtures(target);
  meta.fixtures = { tenant: 'fixed', victim: 'fixed', bystander: 'fixed', tokenVersionResetTo: 1 };
  fs.mkdirSync(coordDir, { recursive: true });

  const children = [];

  try {
    // node-a first: it mints the run's tokens, which node-b and node-c must present unchanged.
    const a = runRole('node-a', buildChildEnv(target, material, 'node-a'));
    children.push(a);
    await waitForSignal('tokens.json', 90_000);
    await waitForSignal('a.ready.json', 90_000);
    log('node-a ready (3 sockets)');

    const b = runRole('node-b', buildChildEnv(target, material, 'node-b'));
    children.push(b);
    await waitForSignal('b.ready.json', 90_000);
    log('node-b ready (3 sockets, empty deny-set, no broker)');

    fs.writeFileSync(coordPath('go.revoke.json'), '{}\n');
    log('revocation signalled');

    await waitForSignal('a.done.json', 120_000);
    await waitForSignal('b.done.json', 120_000);
    log('node-a and node-b completed their assertions');

    // node-c boots AFTER the revocation: empty memory, no broker, no event ever received.
    const c = runRole('node-c', buildChildEnv(target, material, 'node-c'));
    children.push(c);
    await waitForSignal('c.done.json', 120_000);
    log('node-c (fresh process) completed its assertions');

    const exits = await Promise.all(children.map((role) => role.exited));
    meta.roles = Object.fromEntries(exits.map((exit, index) => [children[index].role, exit]));
    meta.signals = {
      a: readSignalFile('a.done.json'),
      b: readSignalFile('b.done.json'),
      c: readSignalFile('c.done.json'),
    };
    meta.outcome = exits.every((exit) => exit.code === 0) ? 'pass' : 'fail';
    writeEvidence(meta);
    log(
      `outcome ${meta.outcome}: ${exits
        .map((exit, index) => `${children[index].role}=${exit.code}`)
        .join(', ')}`,
    );

    return meta.outcome === 'pass' ? 0 : 1;
  } finally {
    // The coordination directory holds the run's minted tokens: it is removed unconditionally, and
    // no token was ever printed or written anywhere else.
    fs.rmSync(coordDir, { recursive: true, force: true });
    for (const role of children) {
      try {
        if (role.child.exitCode === null) role.child.kill();
      } catch {
        // Already gone.
      }
    }
  }
}

main()
  .then((code) => {
    process.exitCode = code ?? 0;
  })
  .catch((error) => {
    if (error instanceof Refused) {
      recordRefusal(error);
      console.error(`[729] REFUSED: ${error.message} ${JSON.stringify(error.detail)}`);
      process.exitCode = 2;
      return;
    }
    console.error(`[729] FAILED: ${error.message}`);
    process.exitCode = 1;
  });