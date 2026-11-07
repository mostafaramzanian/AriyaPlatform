/**
 * ONE COMMAND TO BUILD THE STAGING ENVIRONMENT FILES.
 *
 *   node scripts/bootstrap-staging-env.cjs
 *
 * WHY THIS IS A SCRIPT AND NOT A CHECKLIST. A staging tier that boots only because someone once typed the
 * right exports is the same failure this whole exercise started from — a deployment that works on the
 * machine that built it. Everything a staging run needs is therefore derived here, from files that are
 * either committed or already on this host:
 *
 *   * `infrastructure/staging/env/web.env`   — copied from the committed template (no secrets in it).
 *   * `infrastructure/staging/env/api.env`   — a COPY OF `apps/api/.env.local` (so database, broker,
 *                                              object-storage and mail credentials stay in exactly one
 *                                              place on this machine and never enter version control)
 *                                              with the committed staging overrides appended.
 *   * signing + encryption material           — GENERATED HERE, because the production build refuses
 *                                              placeholders: `src/config/env.validation.ts` rejected the
 *                                              development `JWT_SECRET` with "appears to be a placeholder"
 *                                              and an empty `AI_CONFIG_ENCRYPTION_KEY` with "required in
 *                                              production and must be at least 32 bytes/characters". Both
 *                                              refusals are controls, so the fix is real material for this
 *                                              tier rather than a weakened check.
 *
 * NOTHING GENERATED IS EVER PRINTED OR COMMITTED: the report below names keys and lengths only. The values
 * live in `infrastructure/staging/env/`, which `.gitignore` excludes.
 *
 * SAFE TO RE-RUN. An existing `api.env` is never overwritten (an operator may have edited it), and a value
 * that is already present, long enough and not placeholder-like is left exactly as it is.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const stagingDir = path.join(repoRoot, 'infrastructure', 'staging');
const envDir = path.join(stagingDir, 'env');
const exampleDir = path.join(stagingDir, 'env.example');

const webTarget = path.join(envDir, 'web.env');
const apiTarget = path.join(envDir, 'api.env');
const devEnv = path.join(repoRoot, 'apps', 'api', '.env.local');

fs.mkdirSync(envDir, { recursive: true });

// ── web.env ────────────────────────────────────────────────────────────────────────────────────────
if (!fs.existsSync(webTarget)) {
  fs.copyFileSync(path.join(exampleDir, 'web.env'), webTarget);
  console.log('created  infrastructure/staging/env/web.env (from the committed template)');
} else {
  console.log('kept     infrastructure/staging/env/web.env (already present)');
}

// ── api.env ────────────────────────────────────────────────────────────────────────────────────────
if (!fs.existsSync(apiTarget)) {
  if (!fs.existsSync(devEnv)) {
    console.error(`[bootstrap-staging-env] ${devEnv} is missing: there is no development environment to`);
    console.error('[bootstrap-staging-env] derive the staging credentials from. Create it first.');
    process.exit(1);
  }
  const base = fs.readFileSync(devEnv, 'utf8');
  const overrides = fs.readFileSync(path.join(exampleDir, 'api.env.overrides'), 'utf8');
  fs.writeFileSync(apiTarget, `${base}\r\n${overrides}`, 'utf8');
  console.log('created  infrastructure/staging/env/api.env (apps/api/.env.local + staging overrides)');
} else {
  console.log('kept     infrastructure/staging/env/api.env (already present — not overwritten)');
}

// ── effective values, last-wins, which is the rule `run-staging.cjs` reads the file with ───────────
function effective(file) {
  const result = new Map();
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    result.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return result;
}

const looksLikePlaceholder = /(dev|test|secret|change|placeholder|example|sample)/i;
function strongValue() {
  let value;
  do {
    value = crypto.randomBytes(48).toString('base64url');
  } while (looksLikePlaceholder.test(value));
  return value;
}

const requirements = [
  { key: 'JWT_SECRET', minLength: 32, why: 'rejected as a placeholder by the production env gate' },
  { key: 'JWT_REFRESH_SECRET', minLength: 32, why: 'rejected as a placeholder by the production env gate' },
  {
    key: 'AI_CONFIG_ENCRYPTION_KEY',
    minLength: 32,
    why: 'required in production and must be at least 32 bytes/characters',
  },
];

const current = effective(apiTarget);
const appended = [];
for (const { key, minLength, why } of requirements) {
  const value = current.get(key) ?? '';
  const alreadyUsable = value.length >= minLength && !looksLikePlaceholder.test(value);
  if (alreadyUsable) {
    console.log(`kept     ${key} (length ${value.length})`);
    continue;
  }
  const generated = strongValue();
  const reason =
    value.length === 0 ? 'was empty' : value.length < minLength ? `was ${value.length} characters` : why;
  appended.push(
    `# STAGING-ONLY ${key} — generated by scripts/bootstrap-staging-env.cjs (the inherited value ${reason}).`,
    `${key}=${generated}`,
  );
  console.log(`generated ${key} (length ${generated.length})`);
}

if (appended.length > 0) {
  fs.appendFileSync(apiTarget, `\r\n${appended.join('\r\n')}\r\n`, 'utf8');
  console.log(`appended ${appended.length / 2} staging-only value(s) to infrastructure/staging/env/api.env`);
}

console.log('staging environment files ready — no value was printed, and none is committed.');
