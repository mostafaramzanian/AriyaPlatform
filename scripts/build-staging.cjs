/**
 * BUILD THE STAGING ARTIFACTS — the only supported way to produce them.
 *
 *   node scripts/build-staging.cjs web     # production Next bundle  -> apps/web/.next-staging
 *   node scripts/build-staging.cjs api     # compiled API            -> apps/api/dist-staging
 *
 * WHY A SCRIPT RATHER THAN TYPED-BY-HAND VARIABLES OR `npm run build`. Two reasons, both measured.
 *
 * 1. `NEXT_PUBLIC_*` ARE INLINED into the browser bundle on the web side, and they are the difference
 *    between a page whose sign-in works everywhere and the original defect: a bundle built on the
 *    builder's machine that told every visitor's browser to call `localhost`. Reading them from the same
 *    `infrastructure/staging/env/web.env` that `run-staging.cjs` loads means the build and the runtime
 *    cannot disagree, and the whole build is one command a human can be told to run.
 *
 * 2. THE DEV RUNTIME OWNS `dist` AND `.next` ON THIS MACHINE. `npm run build:api` starts with
 *    `rimraf dist src/generated` and fails with EPERM, because the standing `nest start --watch` process
 *    holds the generated Prisma query-engine binaries open (one `query_engine-windows.dll.node` per
 *    generated client, under `dist/generated`). So staging compiles to its own directories
 *    (`dist-staging`, `.next-staging`) and neither build can disturb the running dev servers or the
 *    artifacts they are using.
 *
 * Documentation that must not be duplicated: `apps/web/scripts/validate-public-env.mjs` runs as the web
 * workspace's `prebuild` step and REFUSES a loopback or relative public value, so a staging build with a
 * `localhost` origin fails loudly instead of publishing the defect again.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const tier = (process.argv[2] || 'web').toLowerCase();
if (tier !== 'web' && tier !== 'api') {
  console.error('[build-staging] usage: node scripts/build-staging.cjs <web|api>');
  process.exit(2);
}

const repoRoot = path.resolve(__dirname, '..');
const envFile = path.join(repoRoot, 'infrastructure', 'staging', 'env', `${tier}.env`);

if (!fs.existsSync(envFile)) {
  console.error(
    `[build-staging] ${envFile} is missing — see infrastructure/staging/env.example/${tier}.env.`,
  );
  process.exit(1);
}

let applied = 0;
for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const line = rawLine.trim();
  if (line.length === 0 || line.startsWith('#')) continue;
  const eq = line.indexOf('=');
  if (eq <= 0) continue;
  const key = line.slice(0, eq).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
  // The file is the single source of truth for a staging build: a `NEXT_PUBLIC_API_PORT` exported in
  // the shell MUST NOT survive into the bundle, because inlining one is exactly the defect this build
  // exists to avoid.
  process.env[key] = line.slice(eq + 1).trim();
  applied += 1;
}
/*
 * THE API PORT MUST BE EMPTY, NOT DELETED — and the difference was measured, twice.
 *
 * This used to `delete process.env.NEXT_PUBLIC_API_PORT`, on the reasoning that an unset port is the
 * same-origin shape. It is not unset, because `next build` calls `loadEnvConfig`, which loads
 * `apps/web/.env.local` and fills any key that is `undefined`. `.env.local` is the local-dev file and
 * it sets `NEXT_PUBLIC_API_PORT=13001` (web 13000 / API 13001, no proxy), so deleting handed the port
 * straight back and the browser bundle was built split-origin:
 *
 *     let t="http://localhost:13001/api", n=`${t}/v1`      <- measured inside a shipped chunk
 *
 * Consequence through the tunnel: the page is https and the CAPTCHA/health calls went to
 * `http://localhost:13001/api/...`, which the browser refuses as mixed content. The login form showed
 * "کد امنیتی دریافت نشد / NetworkError when attempting to fetch resource" and the header reported the
 * server status as unknown, while every `curl` check of the same endpoints returned 200 — because curl
 * never executes the bundle.
 *
 * An EMPTY STRING is defined, so `loadEnvConfig` leaves it alone (verified with @next/env:
 * `delete -> PORT="13001"`, `PORT="" -> PORT=""`), and `configuredPublicApiPort()` in
 * apps/web/src/lib/constants.ts treats "" as "no port override" -> SAME ORIGIN.
 */
process.env.NEXT_PUBLIC_API_PORT = '';
console.log(`[build-staging] applied ${applied} value(s) from infrastructure/staging/env/${tier}.env`);

/*
 * WHY A POST-BUILD ASSERTION, IN A SEPARATE SCRIPT: the empty port above stops `.env.local` from
 * supplying 13001, but nothing yet proves the artifact came out same-origin. This is the check that
 * would have caught the defect the tunnel exposed — a chunk inlining `"13001"` and composing it onto
 * `window.location.hostname`, which curl cannot see because curl never executes the bundle.
 * `node scripts/check-client-bundle.cjs <dir>` is also runnable by hand against any static dir.
 */
const { checkClientBundle } = require('./check-client-bundle.cjs');

if (tier === 'web') {
  const distDir = (process.env.NEXT_DIST_DIR || '.next').trim();
  console.log(`[build-staging] NEXT_PUBLIC_APP_URL=${process.env.NEXT_PUBLIC_APP_URL}`);
  console.log(
    `[build-staging] NEXT_PUBLIC_API_URL=${process.env.NEXT_PUBLIC_API_URL} ` +
      `NEXT_PUBLIC_API_PORT=${process.env.NEXT_PUBLIC_API_PORT || '(empty — same origin)'}`,
  );
  console.log(`[build-staging] distDir=${distDir}`);

  const nextBin = path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
  const result = spawnSync(process.execPath, [nextBin, 'build'], {
    cwd: path.join(repoRoot, 'apps', 'web'),
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
  });
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);

  const staticDirs = [path.join(repoRoot, 'apps', 'web', distDir, 'static')];
  const bundleCheck = checkClientBundle(staticDirs);
  if (!bundleCheck.ok) {
    console.error(
      '[build-staging] REFUSING THIS BUILD — the client bundle resolves the API off-origin, so any\n' +
        'browser on a non-loopback origin will fail every call (mixed content, or unreachable host:port):\n' +
        bundleCheck.offOrigin.map((f) => `  - ${f.file}\n      ${f.detail}`).join('\n'),
    );
    process.exit(1);
  }
  console.log(
    '[build-staging] client bundle check: API base is SAME-ORIGIN — no host or port is baked in',
  );
  process.exit(0);
}

/*
 * THE API. `tsc` against a staging tsconfig, which is what `nest build` runs underneath (this
 * workspace ships no `nest-cli.json`, so Nest's own default is `tsconfig.build.json`); the staging
 * tsconfig points `outDir` at `dist-staging` instead. NODE_ENV=production is set here as well as at
 * runtime, because the compiler is not the only thing that reads it.
 */
const apiRoot = path.join(repoRoot, 'apps', 'api');
const tscBin = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
console.log('[build-staging] tsc -p tsconfig.staging.json  (outDir=apps/api/dist-staging)');

const compiled = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.staging.json'], {
  cwd: apiRoot,
  stdio: 'inherit',
  windowsHide: true,
  env: { ...process.env, NODE_ENV: 'production' },
});

if ((compiled.status ?? 1) !== 0) {
  console.error(
    `[build-staging] tsc exited with ${compiled.status} — refusing to publish a partial API artifact.`,
  );
  process.exit(compiled.status ?? 1);
}

/*
 * THE POSTBUILD STEP, REPRODUCED. `tsc` emits `.js` for `.ts` but never COPIES anything, and the
 * generated Prisma clients are `.js` plus a per-platform query-engine binary that no compiler
 * produces. `apps/api/package.json` has the same step for `dist`; this is it for `dist-staging`, and
 * without it the process starts and then fails on its first query.
 */
const sourceGenerated = path.join(apiRoot, 'src', 'generated');
const targetGenerated = path.join(apiRoot, 'dist-staging', 'generated');
if (fs.existsSync(sourceGenerated)) {
  fs.rmSync(targetGenerated, { recursive: true, force: true });
  fs.mkdirSync(targetGenerated, { recursive: true });
  fs.cpSync(sourceGenerated, targetGenerated, { recursive: true });
  console.log('[build-staging] copied src/generated -> dist-staging/generated');
} else {
  console.error('[build-staging] src/generated is missing — run `npm run prisma:generate` first.');
  process.exit(1);
}

console.log('[build-staging] API artifact ready: apps/api/dist-staging/main.js');
