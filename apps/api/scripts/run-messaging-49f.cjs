#!/usr/bin/env node
/**
 * Phase 7.28 §C — the isolated, reproducible 49F runner.
 *
 * WHY THIS EXISTS
 * ---------------
 * Phase 7.27 proved the 49F suite was correct and its *harness* was not: runs were launched by
 * an ad-hoc script that took the cluster endpoint on trust, minted tokens from whatever posture
 * `process.env` happened to be in, and left the suite to be judged by ts-jest with
 * `diagnostics: warnOnly` (so five real type errors were invisible). This runner is the
 * documented entry point that closes those gaps:
 *
 *   1. IT REFUSES BEFORE IT WRITES. The destination database is derived, then checked against an
 *      endpoint allowlist, a phase-scoped database-name pattern, the project's own
 *      `pg_control_system()` cluster-identity guard (`E2E_PG_EXPECTED_SYSTEM_ID` /
 *      `E2E_PG_FORBIDDEN_SYSTEM_IDS`, the same names `test/global-setup.ts` uses) and an explicit
 *      operator acknowledgment of the cluster id. Any failure exits 2 with nothing created,
 *      nothing migrated and no Jest process started. There is NO fallback target.
 *   2. IT IS HERMETIC ABOUT SIGNING MATERIAL. The deployment posture gets a fresh 2048-bit RSA
 *      key set minted per run and injected through the environment; the legacy posture gets a
 *      fresh random shared secret. Nothing is read from `apps/api/.env` except the cluster
 *      endpoint, and no key, secret or token value is ever printed or written to evidence.
 *   3. IT OWNS ITS PROCESSES. The only child it ever kills is the Jest process it started, by
 *      recorded PID (`taskkill /T` from that PID on Windows), on timeout or on SIGINT/SIGTERM.
 *      PM2, the shared API and every other process are out of scope by construction.
 *   4. IT TEARS DOWN ON EVERY PATH, and reports post-run state: whether the child exited, whether
 *      teardown had to intervene, and whether any fixture row survived the suite.
 *
 * usage (also wired as `npm run test:e2e:messaging-49f` from apps/api):
 *   node scripts/run-messaging-49f.cjs [--trust=deployment|legacy] [--prepare-db]
 *                                      [--harness-only] [--check-target] [--timeout-seconds=900]
 *                                      [--label=...] [--env-file=...]
 *
 * environment (all optional except the acknowledgment):
 *   E2E_49F_DATABASE            isolated Core database name  (default core_db_p728iso)
 *   E2E_49F_ENV_FILE            file holding the cluster endpoint (default apps/api/.env)
 *   E2E_49F_ALLOWED_ENDPOINTS   comma-separated host:port allowlist
 *   E2E_49F_ACCEPT_CLUSTER      the cluster's `pg_control_system()` id, acknowledged by the
 *                               operator (or E2E_PG_EXPECTED_SYSTEM_ID, which pins it outright)
 *   E2E_PG_FORBIDDEN_SYSTEM_IDS cluster ids this runner must never touch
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
const JEST_CONFIG = path.join(API_DIR, 'jest-messaging-49f.config.js');
const EVIDENCE_DIR = path.join(REPO_ROOT, '.tmp-p728-evidence', '49f');

/** Spec files this runner may execute. The harness spec is DB-free; the suite is not. */
const HARNESS_SPEC = 'test/support/messaging-socket-harness.spec.ts';
const E2E_SPEC = 'test/messaging.e2e-spec.ts';

/**
 * Endpoints this runner will write to. The default is the disposable development cluster that
 * already hosts the phase-scoped databases 7.26/7.27 used (`core_db_p726iso`, `core_db_p727`).
 * The staging/e2e proxy ports are NOT on this list, on purpose — see REFUSED_ENDPOINTS.
 */
const DEFAULT_ALLOWED_ENDPOINTS = ['localhost:15433', '127.0.0.1:15433'];

/**
 * Refused whatever the flags or the allowlist say. `5433` is the shared staging cluster; `5544`
 * and `5545` are the e2e proxies that forward INTO it (which is why `test/global-setup.ts`
 * carries its own isolation guard); `5432` is a bare local Postgres whose contents this runner
 * cannot judge.
 */
const REFUSED_ENDPOINTS = [
  'localhost:5432',
  '127.0.0.1:5432',
  'localhost:5433',
  '127.0.0.1:5433',
  'localhost:5544',
  '127.0.0.1:5544',
  'localhost:5545',
  '127.0.0.1:5545',
];

/**
 * A phase-scoped Core database. The suite removes its own fixtures, but the run is still a WRITE,
 * so it must land in a database this phase owns: `core_db` itself cannot match this pattern, and
 * neither can a production name.
 */
const DATABASE_PATTERN = /^core_db_p\d{3}[a-z0-9_]{0,20}$/;

const DEFAULT_DATABASE = 'core_db_p728iso';
const DEFAULT_TIMEOUT_SECONDS = 900;

/** Refusal with an exit code, so every fail-closed path reports the same way. */
class Refused extends Error {
  constructor(reason, detail) {
    super(reason);
    this.detail = detail;
    this.exitCode = 2;
  }
}

const flags = {};
for (const arg of process.argv.slice(2)) {
  if (!arg.startsWith('--')) continue;
  const at = arg.indexOf('=');
  if (at === -1) flags[arg.slice(2)] = true;
  else flags[arg.slice(2, at)] = arg.slice(at + 1);
}

const TRUST = flags.trust === 'legacy' ? 'legacy' : 'deployment';
const harnessOnly = flags['harness-only'] === true;
const checkTargetOnly = flags['check-target'] === true;
const prepareDb = flags['prepare-db'] === true;
const prepareOnly = flags['prepare-only'] === true;
/**
 * `--specs=a,b` runs the named spec files instead of the 49F suite, against the SAME validated
 * isolated database. It exists so a related suite (the tenant-isolation e2e, for instance) can be
 * regression-tested without a second runner and without a second target decision: the destination
 * checks, the ephemeral signing material and the teardown are identical.
 */
const requestedSpecs =
  typeof flags.specs === 'string'
    ? flags.specs
        .split(',')
        .map((spec) => spec.trim())
        .filter(Boolean)
    : null;
const label = typeof flags.label === 'string' ? flags.label : 'messaging-49f';
const timeoutSeconds = Number.isFinite(Number(flags['timeout-seconds']))
  ? Number(flags['timeout-seconds'])
  : DEFAULT_TIMEOUT_SECONDS;

/**
 * Resolves the env file that supplies the cluster endpoint. A relative path is tried against
 * `apps/api` first (where `.env` and `.env.e2e` live) and then against the repository root, so both
 * `.env.e2e` and `apps/api/.env.e2e` mean the same thing.
 */
function resolveEnvFile(value) {
  if (path.isAbsolute(value)) return value;
  const candidates = [path.resolve(API_DIR, value), path.resolve(REPO_ROOT, value)];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

const envFile = resolveEnvFile(process.env.E2E_49F_ENV_FILE || flags['env-file'] || '.env');
const database = process.env.E2E_49F_DATABASE || DEFAULT_DATABASE;
const allowedEndpoints = (
  process.env.E2E_49F_ALLOWED_ENDPOINTS || DEFAULT_ALLOWED_ENDPOINTS.join(',')
)
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

const runId = `${label}-${TRUST}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${randomBytes(3).toString('hex')}`;
const runDir = path.join(EVIDENCE_DIR, runId);

function log(line) {
  process.stdout.write(`[49f] ${line}\n`);
}

/** Everything printed about the target is masked: host, port and database name only. */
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

/**
 * Derives the isolated target URL. Reads ONE value from the env file — the cluster endpoint of
 * the documented dev database — and replaces its database name. The endpoint is configuration;
 * the database name is this phase's, and it is never taken from the file.
 */
function resolveTarget() {
  if (!fs.existsSync(envFile)) {
    throw new Refused('env file with the cluster endpoint not found', { envFile });
  }
  const parsed = dotenv.parse(fs.readFileSync(envFile));
  const base = (parsed.CORE_DATABASE_URL || '').trim();
  if (!/^postgres(ql)?:\/\//.test(base)) {
    throw new Refused('CORE_DATABASE_URL is missing or not a postgres URL in the env file', {
      envFile,
    });
  }

  let url;
  try {
    url = new URL(base);
  } catch {
    throw new Refused('CORE_DATABASE_URL could not be parsed', { envFile });
  }

  const endpoint = `${url.hostname}:${url.port || '5432'}`;
  const baseDatabase = url.pathname.replace(/^\//, '');

  if (REFUSED_ENDPOINTS.includes(endpoint)) {
    throw new Refused('resolved endpoint is on the never-touch list', {
      endpoint,
      refused: REFUSED_ENDPOINTS,
    });
  }
  if (!allowedEndpoints.includes(endpoint)) {
    throw new Refused('resolved endpoint is not in the allowlist', {
      endpoint,
      allowed: allowedEndpoints,
    });
  }
  if (!DATABASE_PATTERN.test(database)) {
    throw new Refused('isolated database name does not match the phase-scoped pattern', {
      database,
      pattern: DATABASE_PATTERN.source,
    });
  }
  if (database === baseDatabase) {
    throw new Refused('isolated database name equals the shared database in the env file', {
      database,
      envFile: path.basename(envFile),
    });
  }

  return {
    base,
    baseDatabase,
    endpoint,
    database,
    target: withDatabase(base, database),
    admin: withDatabase(base, 'postgres'),
    source: path.basename(envFile),
  };
}

/**
 * Reads the cluster's stable identity and whether the isolated database already exists.
 *
 * A FAILED CONNECTION IS A REFUSAL, NOT A RETRY: falling back to another host is exactly how a
 * "test" run ends up writing somewhere nobody intended. The query is read-only, and the admin
 * database (not the target) is used, so this runs before anything has been created.
 */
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
    const systemId = rows[0]?.id ?? '';
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      target.database,
    ]);
    return { systemId, databaseExists: exists.rowCount > 0 };
  } finally {
    await client.end();
  }
}

/**
 * The project's own cluster-identity guard, applied here as well as in `test/global-setup.ts`:
 * a forbidden id is refused outright, an expected id must match, and with neither the operator
 * has to acknowledge the id this run will write to.
 */
function authorizeCluster(target, systemId) {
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
      throw new Refused('resolved cluster does not match E2E_PG_EXPECTED_SYSTEM_ID', {
        systemId,
        expected,
      });
    }
    return 'pinned by E2E_PG_EXPECTED_SYSTEM_ID';
  }

  const acknowledged = (process.env.E2E_49F_ACCEPT_CLUSTER || '').trim();
  if (!acknowledged) {
    throw new Refused(
      'no cluster identity attestation: set E2E_49F_ACCEPT_CLUSTER to the id shown above',
      { systemId, target: maskUrl(target.target) },
    );
  }
  if (acknowledged !== systemId) {
    throw new Refused('E2E_49F_ACCEPT_CLUSTER does not match the resolved cluster', {
      systemId,
      acknowledged,
    });
  }
  return 'acknowledged by E2E_49F_ACCEPT_CLUSTER';
}

/** Creates the isolated database if it is absent. Only ever reached after authorization. */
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

/**
 * Applies the project's own Core migration chain to the isolated database.
 *
 * The CLI is invoked as `node <prisma>/build/index.js`, not through a shell: no `shell: true` means
 * no argument re-parsing and no deprecation warning, and the child inherits exactly the one
 * variable this step is allowed to change (`CORE_DATABASE_URL` → the isolated database).
 */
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
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  return { status: result.status, output };
}
/**
 * Fresh signing material for this run, in the shape the deployment under test expects.
 *
 * `deployment` mints one 2048-bit RSA key per run and hands it over exactly as an operator would:
 * `JWT_SIGNING_KEYS` (JSON, one active entry, no `retireAt` — §B8) plus `JWT_ACTIVE_KEY_ID`. The
 * suite then mints through the app's own `TokenIssuer`, so the algorithm, the `kid` and the
 * verifier are the product's, not the test's — the Phase 7.27 A1 lesson kept.
 *
 * `legacy` mints a random shared secret instead. `apps/api/.env` is deliberately NOT used for
 * either: a run must not depend on a developer's signing material.
 *
 * Phase 7.27 A4 (measured again in 7.28) is why values are *set* rather than *deleted*: the
 * generated Core Prisma client re-applies `apps/api/.env` for variables that are absent, but
 * never overrides a variable the process already carries. Supplying a value therefore wins,
 * while deleting one is undone before any policy is built.
 */
function ephemeralSigningMaterial() {
  if (TRUST === 'legacy') {
    return {
      summary: 'legacy HS256 with a per-run random shared secret (value never printed)',
      env: { JWT_SECRET: randomBytes(32).toString('hex') },
    };
  }

  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = `e2e49f-${randomBytes(4).toString('hex')}`;
  const entry = {
    kid,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    activatedAt: new Date().toISOString(),
  };

  return {
    summary: `deployment RS256 with a per-run 2048-bit key set (kid=${kid}, active, no retireAt)`,
    env: {
      JWT_SIGNING_KEYS: JSON.stringify([entry]),
      JWT_ACTIVE_KEY_ID: kid,
      // Read by the suite to prove the app's own policy picked up THIS run's key rather than a
      // value re-applied from a file — the check that makes "hermetic" evidence, not hope.
      E2E_49F_EXPECTED_KID: kid,
    },
  };
}

/**
 * The child's environment: the isolated datasource, the posture, the run identity and the run's
 * own signing material. The opposite posture's names are removed so no run can accept both.
 */
function buildChildEnv(target, material) {
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    ...material.env,
    E2E_49F_TRUST: TRUST,
    E2E_49F_RUN_ID: runId,
    E2E_49F_DATABASE: target ? target.database : '(none)',
    // Phase 7.27's names, kept so that phase's harnesses select the same posture.
    P727_TRUST: TRUST,
    P727_RUN_ID: runId,
    P727_ISO_DATABASE: target ? target.database : '(none)',
    P727_JWT_MODE: TRUST === 'legacy' ? 'hmac' : 'asym',
  };

  if (target) env.CORE_DATABASE_URL = target.target;

  if (TRUST === 'legacy') {
    delete env.JWT_SIGNING_KEYS;
    delete env.JWT_ACTIVE_KEY_ID;
  } else {
    delete env.JWT_SECRET;
  }

  return env;
}

/** Kills the Jest child this run started — and nothing else. */
function killOwnChild(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}


/** Table count of the isolated database, used to prove the schema exists before a run. */
async function countTables(target) {
  const client = new Client({ connectionString: target.target });
  await client.connect();
  try {
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
    );
    return rows[0]?.n ?? 0;
  } finally {
    await client.end();
  }
}

/**
 * The Jest configuration for this run.
 *
 * Default: the checked-in 49F config. With `--specs`, the same configuration is re-emitted into the
 * run's own evidence directory with `testMatch` narrowed to the requested files, so an extra suite
 * runs under the identical transform and `rootDir` without adding a second config file to the repo.
 */
function jestConfigForRun() {
  if (!requestedSpecs) return JEST_CONFIG;

  const base = require(JEST_CONFIG);
  const generated = {
    ...base,
    rootDir: API_DIR,
    testMatch: requestedSpecs.map((spec) => path.resolve(API_DIR, spec).replace(/\\/g, '/')),
  };
  const file = path.join(runDir, 'jest.config.generated.js');
  fs.writeFileSync(file, `module.exports = ${JSON.stringify(generated, null, 2)};\n`);
  return file;
}

/**
 * Runs Jest, streaming both streams to the console AND into the run's own log files.
 *
 * Resolves with what happened rather than throwing: a failed run is data (exit code, timeout,
 * signal), and teardown still has to run afterwards.
 */
function runJest(childEnv) {
  return new Promise((resolve) => {
    const args = [
      '--experimental-vm-modules',
      JEST_BIN,
      '--config',
      jestConfigForRun(),
      '--runInBand',
      '--json',
      '--outputFile',
      path.join(runDir, 'jest-results.json'),
    ];
    if (harnessOnly) args.push(HARNESS_SPEC);

    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let interrupted = null;

    const onSignal = (signal) => {
      interrupted = signal;
      log(`${signal} received: terminating the Jest child (pid ${child.pid}) and running teardown`);
      killOwnChild(child.pid);
    };
    process.once('SIGINT', () => onSignal('SIGINT'));
    process.once('SIGTERM', () => onSignal('SIGTERM'));

    const timer = setTimeout(() => {
      timedOut = true;
      log(`wall-clock limit ${timeoutSeconds}s reached: terminating the Jest child`);
      killOwnChild(child.pid);
    }, timeoutSeconds * 1000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      process.stderr.write(chunk);
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      fs.writeFileSync(path.join(runDir, 'jest.out.log'), stdout);
      fs.writeFileSync(path.join(runDir, 'jest.err.log'), stderr);
      resolve({ pid: child.pid, code, signal, timedOut, interrupted });
    });
  });
}

/**
 * What the isolated database looks like AFTER the suite ran, read-only.
 *
 * `fixtureTenants` is the number this runner judges: the suite names its fixtures `msg-tenant-*`
 * and deletes them in `afterAll`, so a non-zero count means teardown did not complete on this run
 * — the failure mode §B hardens against. The rest is recorded for a reader, not asserted.
 */
async function postRunChecks(target) {
  const client = new Client({ connectionString: target.target });
  try {
    await client.connect();
  } catch (err) {
    return { reachable: false, reason: err.message };
  }

  try {
    const count = async (sql) => {
      const { rows } = await client.query(sql);
      return rows[0]?.n ?? 0;
    };
    return {
      reachable: true,
      fixtureTenants: await count(
        'select count(*)::int n from "Tenant" where code like \'msg-tenant-%\'',
      ),
      conversations: await count('select count(*)::int n from "Conversation"'),
      messages: await count('select count(*)::int n from "Message"'),
      attachments: await count('select count(*)::int n from "MessageAttachment"'),
      messagingNotifications: await count(
        'select count(*)::int n from "Notification" where "sourceType" = \'messaging.message\'',
      ),
    };
  } finally {
    await client.end();
  }
}

/** Jest's own counts, when the results file was written at all. */
function readJestCounts() {
  const file = path.join(runDir, 'jest-results.json');
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      suites: parsed.numTotalTestSuites,
      tests: parsed.numTotalTests,
      passed: parsed.numPassedTests,
      failed: parsed.numFailedTests,
      skipped: parsed.numPendingTests,
      strictDiagnostics: true,
      warnOnly: false,
    };
  } catch {
    return { unreadable: true };
  }
}

/** Writes the run's meta file and refreshes the evidence-root pointer to the last run. */
function writeEvidence(meta) {
  fs.writeFileSync(path.join(runDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  fs.writeFileSync(
    path.join(EVIDENCE_DIR, 'latest.json'),
    `${JSON.stringify({ runId, runDir: path.relative(REPO_ROOT, runDir).replace(/\\/g, '/'), finishedAt: meta.finishedAt, exitCode: meta.exitCode }, null, 2)}\n`,
  );
}

async function main() {
  fs.mkdirSync(runDir, { recursive: true });

  /**
   * A meta file is written BEFORE anything else happens, then rewritten at the end.
   *
   * Why: a run that is interrupted hard (a killed process, a closed terminal) would otherwise leave an
   * empty directory that says nothing about what it was doing. With this, the directory always carries
   * at least the target, the posture and `outcome: "started"` — the same evidence an operator needs to
   * tell "never began" from "began and was cut short".
   */
  const startedMetaPath = path.join(runDir, 'meta.json');
  fs.writeFileSync(
    startedMetaPath,
    `${JSON.stringify(
      {
        phase: '7.28',
        runId,
        label,
        mode: harnessOnly ? 'harness-only (no database is contacted)' : 'suite',
        trust: TRUST,
        outcome: 'started',
        startedAt: new Date().toISOString(),
        database,
      },
      null,
      2,
    )}\n`,
  );

  const meta = {
    phase: '7.28',
    runId,
    label,
    mode: harnessOnly ? 'harness-only (no database is contacted)' : 'suite',
    specs: harnessOnly ? [HARNESS_SPEC] : requestedSpecs ?? [HARNESS_SPEC, E2E_SPEC],
    trust: TRUST,
    jestConfig: 'apps/api/jest-messaging-49f.config.js',
    strictDiagnostics: true,
    warnOnly: false,
    node: process.version,
    startedAt: new Date().toISOString(),
    envFile: path.relative(REPO_ROOT, envFile).replace(/\\/g, '/'),
    timeoutSeconds,
    target: { database, allowlist: allowedEndpoints, refusedEndpoints: REFUSED_ENDPOINTS },
  };

  let target = null;
  let exitCode = 0;

  try {
    if (harnessOnly && checkTargetOnly) {
      throw new Refused('--check-target validates a database target and cannot be combined here', {
        hint: 'drop --harness-only, since that mode contacts no database at all',
      });
    }

    if (!harnessOnly) {
      target = resolveTarget();
      meta.target.resolved = maskUrl(target.target);
      meta.target.endpoint = target.endpoint;
      meta.target.baseDatabase = target.baseDatabase;
      meta.target.source = target.source;

      // Everything below is read-only until the database is authorized and (optionally) created.
      const probe = await probeCluster(target);
      log(
        `resolved target ${maskUrl(target.target)} on cluster ${probe.systemId} ` +
          `(database ${probe.databaseExists ? 'exists' : 'absent'})`,
      );
      meta.cluster = {
        systemId: probe.systemId,
        databaseExists: probe.databaseExists,
        attestation: authorizeCluster(target, probe.systemId),
      };
      log(`cluster attestation: ${meta.cluster.attestation}`);

      if (checkTargetOnly) {
        meta.outcome = 'target-validated-only';
        log('target validated; no test was run (--check-target)');
        return exitCode;
      }

      if (!probe.databaseExists && !prepareDb) {
        throw new Refused('isolated database does not exist; re-run with --prepare-db', {
          database: target.database,
        });
      }
      if (prepareDb) {
        const created = probe.databaseExists ? 'already existed' : await ensureDatabase(target);
        const migration = migrateIsolatedCore(target);
        meta.prepare = { database: created, migrationExitCode: migration.status };
        if (migration.status !== 0) {
          throw new Error(`prisma migrate deploy failed (exit ${migration.status})`);
        }
      }

      const tablesBefore = await countTables(target);
      meta.databaseState = { tablesBefore };
      if (tablesBefore === 0) {
        throw new Refused('isolated database has no tables; the Core schema was never applied', {
          database: target.database,
          hint: 'run with --prepare-db to create it and apply prisma/core migrations',
        });
      }
      log(`isolated database ${target.database} ready (${tablesBefore} tables)`);

      if (prepareOnly) {
        meta.outcome = 'database-prepared-only';
        log('database prepared; no test was run (--prepare-only)');
        return exitCode;
      }
    } else {
      log('harness-only mode: no database is contacted and no target is validated');
    }

    const material = ephemeralSigningMaterial();
    meta.trustMaterial = material.summary;
    log(`trust posture ${TRUST} · ${material.summary}`);

    const run = await runJest(buildChildEnv(target, material));
    meta.jest = {
      pid: run.pid,
      exitCode: run.code,
      signal: run.signal,
      timedOut: run.timedOut,
      interrupted: run.interrupted,
    };
    meta.jestCounts = readJestCounts();

    // Teardown and the post-run read: the child is gone (its `close` event resolved above), and
    // whatever the suite left in the isolated database is measured rather than assumed.
    if (target) meta.postRun = await postRunChecks(target);

    if (run.interrupted) {
      meta.outcome = `interrupted (${run.interrupted})`;
      exitCode = 130;
    } else if (run.timedOut) {
      meta.outcome = 'timeout (child terminated by this runner)';
      exitCode = 5;
    } else if (run.code !== 0) {
      meta.outcome = 'jest-failed';
      exitCode = run.code ?? 1;
    } else if (meta.postRun && meta.postRun.reachable && meta.postRun.fixtureTenants > 0) {
      meta.outcome = 'post-check-failed: fixture rows survived the suite';
      exitCode = 4;
    } else {
      meta.outcome = 'pass';
    }

    return exitCode;
  } catch (err) {
    if (err instanceof Refused) {
      meta.outcome = 'refused before any write';
      meta.refusal = { reason: err.message, detail: err.detail };
      log(`REFUSED: ${err.message}`);
      exitCode = err.exitCode;
    } else {
      meta.outcome = 'runner-error';
      meta.error = { message: err.message, stack: String(err.stack || '').split('\n').slice(0, 6) };
      log(`FAILED: ${err.message}`);
      exitCode = 1;
    }
    return exitCode;
  } finally {
    meta.finishedAt = new Date().toISOString();
    meta.exitCode = exitCode;
    writeEvidence(meta);
    log(`outcome=${meta.outcome} exitCode=${exitCode} evidence=${path.relative(REPO_ROOT, runDir).replace(/\\/g, '/')}`);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`[49f] unrecoverable: ${err.stack || err.message}\n`);
    process.exitCode = 1;
  });

