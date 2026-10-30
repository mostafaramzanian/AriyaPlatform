/**
 * Dev-stack watchdog.
 *
 * Keeps Docker Desktop and the ariya-dev-* containers alive so the API and
 * web dev servers always have Postgres/Redis/Minio/Mailpit/RabbitMQ to talk
 * to. Runs forever, checking every 30 seconds.
 */
const { exec, execFile } = require('child_process');
const { promisify } = require('util');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const CONTAINERS = [
  'ariya-dev-postgres',
  'ariya-dev-redis',
  'ariya-dev-minio',
  'ariya-dev-mailpit',
  'ariya-dev-rabbitmq',
];
const DESKTOP_PATH = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe';
const CHECK_INTERVAL_MS = 30_000;

function log(...args) {
  console.log(`[docker-watch ${new Date().toISOString()}]`, ...args);
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function dockerInfo() {
  try {
    await execFileAsync('docker', ['info'], { timeout: 5_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function waitForDocker(maxSeconds = 120) {
  for (let i = 0; i < maxSeconds / 5; i += 1) {
    if (await dockerInfo()) return true;
    log('waiting for Docker daemon...');
    await sleep(5_000);
  }
  return false;
}

async function startDockerDesktop() {
  try {
    await execFileAsync(DESKTOP_PATH, [], { timeout: 5_000, windowsHide: true });
    log('Docker Desktop launch requested');
  } catch (err) {
    log('Docker Desktop already running or launch failed:', err.message);
  }
}

async function ensureContainers() {
  try {
    const { stdout } = await execAsync('docker ps --format "{{.Names}}"', {
      timeout: 10_000,
      windowsHide: true,
    });
    const running = stdout.split(/\r?\n/);
    const toStart = CONTAINERS.filter((name) => !running.includes(name));
    if (toStart.length === 0) return;
    log('starting containers:', toStart.join(', '));
    await execAsync(`docker start ${toStart.join(' ')}`, { timeout: 30_000, windowsHide: true });
    log('containers started');
  } catch (err) {
    log('container start error:', err.message);
  }
}

async function main() {
  log('watchdog started');
  while (true) {
    const ready = await dockerInfo();
    if (!ready) {
      await startDockerDesktop();
      const ok = await waitForDocker();
      if (!ok) {
        log('Docker daemon never became ready, retrying...');
        await sleep(CHECK_INTERVAL_MS);
        continue;
      }
    }
    await ensureContainers();
    await sleep(CHECK_INTERVAL_MS);
  }
}

main().catch((err) => {
  console.error('docker-watch crashed:', err);
  process.exit(1);
});
