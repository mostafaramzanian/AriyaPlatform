/**
 * RUN THE STAGING TIER — production build, production start mode, PM2-friendly, Windows-safe.
 *
 *   node scripts/run-staging.cjs web     # `next start -p 14000` from the staging build directory
 *   node scripts/run-staging.cjs api     # `node dist/main.js` on port 14001
 *
 * WHY A WRAPPER AND NOT A DIRECT pm2 COMMAND. The two processes must read the SAME env file the build
 * read (`infrastructure/staging/env/<tier>.env`), and PM2 on this machine cannot run `.ps1` shims
 * (execution policy) while `.cmd` shims cannot be spawned without a shell. Both facts are already true
 * of the dev wrappers this file is modelled on, so the same shape is used deliberately.
 *
 * THE ENV FILE WINS, BUT THE SHELL STILL WINS OVER THE FILE. Same rule as `run-api-dev.cjs`: an operator
 * can override any single value for one run (`$env:PORT=15000; node scripts/run-staging.cjs web`)
 * without editing anything, while the file supplies everything not already in the environment.
 *
 * FAIL-CLOSED ON A MISSING BUILD. `next start` with no build directory would fall back to the dev
 * artifact or die with a message about a missing production build; this checks first and says what to
 * run instead.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const tier = (process.argv[2] || '').toLowerCase();
if (tier !== 'web' && tier !== 'api') {
  console.error('[run-staging] usage: node scripts/run-staging.cjs <web|api>');
  process.exit(2);
}

const repoRoot = path.resolve(__dirname, '..');
const stagingEnvFile = path.join(repoRoot, 'infrastructure', 'staging', 'env', `${tier}.env`);

/**
 * Minimal `.env` reader, in file order.
 *
 * A key already present in the SHELL wins over the file (an operator can override one value for one run
 * without editing anything), but a key repeated INSIDE the file follows the last-wins rule every other
 * dotenv implementation uses. That second rule is load-bearing here: the staging API env is built by
 * appending the staging overrides to a copy of `apps/api/.env.local`, so "first wins" would silently keep
 * the development port and origins.
 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) {
    console.error(
      `[run-staging] ${file} is missing — copy infrastructure/staging/env.example/${tier}.env` +
        (tier === 'api' ? ' over apps/api/.env.local as described in that template.' : ' to that path.'),
    );
    process.exit(1);
  }

  const fromShell = new Set(Object.keys(process.env));
  let applied = 0;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (fromShell.has(key)) continue;
    process.env[key] = line.slice(eq + 1).trim();
    applied += 1;
  }
  console.log(`[run-staging] loaded ${applied} value(s) from ${path.relative(repoRoot, file)}`);
}

loadEnvFile(stagingEnvFile);

const distDir = (process.env.NEXT_DIST_DIR || '.next').trim();
const webPort = process.env.PORT || '14000';

if (tier === 'web') {
  const webRoot = path.join(repoRoot, 'apps', 'web');
  const buildId = path.join(webRoot, distDir, 'BUILD_ID');
  if (!fs.existsSync(buildId)) {
    console.error(
      `[run-staging] no production build in apps/web/${distDir} (expected ${buildId}).\n` +
        `[run-staging] build it first:  node scripts/build-staging.cjs`,
    );
    process.exit(1);
  }

  const nextBin = path.join(repoRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
  console.log(`[run-staging] next start -p ${webPort} (distDir=${distDir})`);
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(webPort)], {
    cwd: webRoot,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
  });
  child.on('exit', (code) => process.exit(code ?? 0));
  child.on('error', (err) => {
    console.error('[run-staging] failed to spawn next:', err);
    process.exit(1);
  });
} else {
  const apiRoot = path.join(repoRoot, 'apps', 'api');
  // The staging artifact, NOT `dist`: `dist` belongs to the standing `nest start --watch` dev process,
  // which holds its Prisma query engines open. See scripts/build-staging.cjs for the measurement.
  const main = path.join(apiRoot, 'dist-staging', 'main.js');
  if (!fs.existsSync(main)) {
    console.error(
      `[run-staging] no staging API artifact at ${main}.\n[run-staging] build it first:  node scripts/build-staging.cjs api`,
    );
    process.exit(1);
  }

  console.log(`[run-staging] node dist-staging/main.js (PORT=${process.env.PORT})`);
  const child = spawn(process.execPath, [main], {
    cwd: apiRoot,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production' },
  });
  child.on('exit', (code) => process.exit(code ?? 0));
  child.on('error', (err) => {
    console.error('[run-staging] failed to spawn api:', err);
    process.exit(1);
  });
}
