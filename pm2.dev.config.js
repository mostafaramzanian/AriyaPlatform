/**
 * PM2 development orchestration for Ariya ERP.
 *
 * Keeps the API and web dev servers alive: crashes restart automatically,
 * file changes are watched, and logs are persisted to ./logs/.
 */
module.exports = {
  apps: [
    {
      name: 'ariya-api',
      cwd: '.',
      script: 'scripts/run-api-dev.cjs',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false, // nest start --watch already watches and restarts internally
      max_restarts: 10,
      min_uptime: '10s',
      env: { NODE_ENV: 'development' },
      log_file: './logs/api-combined.log',
      out_file: './logs/api-out.log',
      error_file: './logs/api-error.log',
    },
    {
      name: 'ariya-web',
      cwd: '.',
      script: 'scripts/run-web-dev.cjs',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false, // next dev already watches
      max_restarts: 10,
      min_uptime: '10s',
      env: { NODE_ENV: 'development' },
      log_file: './logs/web-combined.log',
      out_file: './logs/web-out.log',
      error_file: './logs/web-error.log',
    },
    {
      // Tiny watchdog: if Docker Desktop pauses the dev containers, the API dies.
      // This script wakes them up every 30s so a restarted API can reconnect.
      name: 'ariya-docker-watch',
      cwd: '.',
      script: 'scripts/docker-watch.cjs',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      max_restarts: 20,
      min_uptime: '10s',
      log_file: './logs/docker-watch-combined.log',
    },
  ],
};
