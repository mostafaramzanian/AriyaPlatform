/**
 * PM2-friendly wrapper for `nest start --watch` on Windows.
 *
 * Spawns the NestJS CLI with `windowsHide: true` so no visible console window
 * pops up while the dev server runs in the background.
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const nestBin = path.resolve(__dirname, '../node_modules/@nestjs/cli/bin/nest.js');
const cwd = path.resolve(__dirname, '../apps/api');

/**
 * Load `apps/api/.env.local` into THIS process before Nest boots, so every key in
 * that file reaches the API's `process.env` — not only the keys declared in the Zod
 * schema of `src/config/env.validation.ts`.
 *
 * Why this is necessary rather than an optimization: `ConfigModule.forRoot({ validate })`
 * hands the Zod output to `assignVariablesToProcess` (`@nestjs/config`), and a Zod
 * object schema STRIPS every property it does not declare. Keys such as `MINIO_ENDPOINT`,
 * `MINIO_HOST`, `MINIO_PORT`, `SMTP_HOST` and `SMTP_PORT` are read from `process.env`
 * directly (see `src/storage/minio.provider.ts` and the MinIO/Redis/RabbitMQ readiness
 * probe), but are not part of the schema — so they survived in the file and were lost
 * on the way into the running process. The observable effect was a dev platform whose
 * `/api/v1/ready` reported `storage: not-configured` (and whose MinIO client fell back
 * to the in-cluster `minio:9000` default, which does not resolve on the host).
 *
 * `override: false` is deliberate and matches `assignVariablesToProcess`: a variable
 * already exported in the shell still wins over the file, so an operator can override
 * any value for one run without editing anything.
 *
 * The require is guarded: if `dotenv` (hoisted to the workspace root by npm workspaces)
 * is ever missing, the dev server still starts — it simply loses these undeclared keys,
 * never the ability to boot.
 */
function preloadEnvFile() {
  const envPath = path.join(cwd, '.env.local');
  if (!fs.existsSync(envPath)) return;
  try {
    require('dotenv').config({ path: envPath });
  } catch {
    // dotenv unavailable: leave process.env untouched.
  }
}

preloadEnvFile();

/**
 * Regenerate the Prisma clients and sync them into `dist/generated` before Nest
 * boots. `tsc` never copies generated `.js` files, so without this step the
 * watch server runs whatever `dist/generated` a previous full `npm run build`
 * left behind — the stale-client failure seen when `Announcement` existed in
 * `src/generated/core-client` but not in `dist/generated/core-client`.
 *
 * Runs ONCE per `run-api-dev` invocation, not per watch reload: mid-session
 * schema changes still require the usual `npm run prisma:generate` + restart.
 * A generation or sync failure aborts startup rather than booting knowingly
 * stale clients.
 */
function prepareGeneratedClients() {
  return new Promise((resolve) => {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const gen = spawn(npmCmd, ['run', 'prisma:generate'], {
      cwd,
      windowsHide: true,
      stdio: 'inherit',
      // `.cmd` shims cannot be spawned directly on Windows — EINVAL without a shell.
      shell: process.platform === 'win32',
      env: { ...process.env },
    });
    gen.on('error', (err) => {
      console.error('[run-api-dev] failed to spawn prisma:generate:', err);
      process.exit(1);
    });
    gen.on('exit', (code) => {
      if (code !== 0) {
        console.error(`[run-api-dev] prisma:generate exited with code ${code} — refusing to boot with a stale client.`);
        process.exit(code ?? 1);
      }
      try {
        const src = path.join(cwd, 'src', 'generated');
        const dst = path.join(cwd, 'dist', 'generated');
        if (fs.existsSync(src)) {
          fs.rmSync(dst, { recursive: true, force: true });
          fs.mkdirSync(dst, { recursive: true });
          fs.cpSync(src, dst, { recursive: true });
        }
        resolve();
      } catch (err) {
        console.error('[run-api-dev] generated-client sync to dist failed:', err);
        process.exit(1);
      }
    });
  });
}

prepareGeneratedClients().then(() => {
const child = spawn(process.execPath, [nestBin, 'start', '--watch'], {
  cwd,
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
  },
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[run-api-dev] failed to spawn:', err);
  process.exit(1);
});
});
