/**
 * PM2-friendly wrapper for `next dev` on Windows.
 *
 * Spawns Next.js with `windowsHide: true` so no visible console window/tab
 * pops up, and suppresses the interactive TUI/telemetry in a background runner.
 */
const { spawn } = require('child_process');
const path = require('path');

const nextBin = path.resolve(__dirname, '../node_modules/next/dist/bin/next');
const cwd = path.resolve(__dirname, '../apps/web');

const child = spawn(process.execPath, [nextBin, 'dev', '-p', '13000'], {
  cwd,
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'development',
    CI: 'true',
    NEXT_TELEMETRY_DISABLED: '1',
  },
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[run-web-dev] failed to spawn:', err);
  process.exit(1);
});
