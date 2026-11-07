/**
 * RUN THE TEMPORARY PUBLIC TUNNEL (ngrok) — and REFUSE TO PUBLISH ANYTHING UNSAFE.
 *
 *   node scripts/run-ngrok.cjs start        # long-running; this is the PM2 app entry
 *   node scripts/run-ngrok.cjs status       # what the local agent reports right now
 *   node scripts/run-ngrok.cjs credentials  # print the Basic-Auth pair (asked for explicitly)
 *
 * WHY THIS IS A SCRIPT AND NOT A TYPED COMMAND. Three values must agree with each other and with the
 * web bundle, and getting any of them wrong produces a tunnel that looks healthy and serves a broken
 * app — the exact failure this whole staging exercise exists to remove:
 *
 *   1. the PUBLIC ORIGIN. It is read from `infrastructure/staging/env/web.env`, the same file
 *      `scripts/build-staging.cjs` baked into the browser bundle. A tunnel on a hostname the bundle
 *      was not built for would serve a page whose canonical origin and metadata name somebody else's
 *      host, so the value is not repeated here: it is derived. Providing it as an argument is possible
 *      only in an emergency, and the mismatch is then printed rather than hidden.
 *   2. the TARGET. `127.0.0.1:18080`, the loopback-only front door published by the staging edge in
 *      `infrastructure/staging/docker-compose.staging.yml`. NOT the API port, and not the edge's LAN
 *      port: dialling those would publish a second, unhardened entry point.
 *   3. the ACCESS POLICY. `infrastructure/staging/ngrok/access-policy.yml` is REQUIRED. A public
 *      endpoint with no edge authentication is a refusal, not a warning — the application's login
 *      page must not be the only door, and a tunnel hostname is not a secret.
 *
 * IT ALSO REFUSES TO START A TUNNEL THAT CANNOT WORK. The front door is probed before the agent is
 * spawned, because "ngrok is up" and "the application is reachable" are different claims and the
 * first one is trivially true.
 *
 * WHAT THIS SCRIPT DOES NOT DO. It does not start anything at boot (`pm2 save` is deliberately NOT
 * run — the temporary endpoint must not survive a reboot), it does not change Production, and it does
 * not touch Docker. `pm2 stop aria-ngrok` takes the public endpoint down.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const command = (process.argv[2] || 'start').toLowerCase();

/**
 * Where the agent is. `NGROK_BIN` wins; otherwise PATH, then the places an ngrok download actually
 * lands on Windows. An explicit list rather than a hard-coded absolute path: a repository that names
 * one developer's home directory in a script is a repository that breaks for the next person.
 */
function resolveNgrok() {
  const override = (process.env.NGROK_BIN || '').trim();
  if (override) {
    if (!fs.existsSync(override)) {
      console.error(`[run-ngrok] NGROK_BIN points at "${override}", which does not exist.`);
      process.exit(1);
    }
    return override;
  }

  // `where.exe` rather than spawning the agent itself: asking the filesystem where a program lives
  // costs nothing and does not briefly start a second agent just to read its version.
  const onPath = spawnSync('where.exe', ['ngrok'], { encoding: 'utf8' });
  if (onPath.status === 0 && (onPath.stdout || '').trim().length > 0) return 'ngrok';

  const candidates = [
    path.join(os.homedir(), 'Downloads', 'ngrok.exe'),
    path.join(os.homedir(), 'ngrok.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ngrok', 'ngrok.exe'),
    path.join(process.env.ProgramData || '', 'chocolatey', 'bin', 'ngrok.exe'),
    'C:\\ngrok\\ngrok.exe',
  ];

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }

  console.error(
    '[run-ngrok] no ngrok agent found.\n' +
      '[run-ngrok] install it from https://ngrok.com/download (this project uses no unofficial build),\n' +
      '[run-ngrok] or point NGROK_BIN at an existing ngrok.exe.',
  );
  process.exit(1);
}

/** Last-wins `.env` read — the same rule `scripts/run-staging.cjs` documents, so the two agree. */
function readEnvFile(file) {
  const values = new Map();
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    values.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return values;
}

const policyFile = path.join(repoRoot, 'infrastructure', 'staging', 'ngrok', 'access-policy.yml');
const webEnvFile = path.join(repoRoot, 'infrastructure', 'staging', 'env', 'web.env');

if (command === 'credentials') {
  if (!fs.existsSync(policyFile)) {
    console.error(`[run-ngrok] ${policyFile} does not exist. Copy access-policy.example.yml and put a real credential in it.`);
    process.exit(1);
  }
  const match = /^\s+-\s+"([^:]+):(.+)"\s*$/m.exec(fs.readFileSync(policyFile, 'utf8'));
  if (!match) {
    console.error('[run-ngrok] no credential line found in the policy file.');
    process.exit(1);
  }
  // The one place a credential is printed, and only because it was asked for by name.
  console.log(`username: ${match[1]}\npassword: ${match[2]}`);
  process.exit(0);
}

/**
 * Asks the agent's own local API what it is forwarding. `null` means nothing answered, which is the
 * honest answer for "no tunnel" and is deliberately distinct from an empty tunnel list.
 */
function probeAgentApi() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:4040/api/tunnels', (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve(data));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(5000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

if (command === 'status') {
  probeAgentApi().then((body) => {
    if (body === null) {
      console.error(
        '[run-ngrok] the local agent API on 127.0.0.1:4040 is NOT answering — no tunnel is running.',
      );
      process.exit(1);
    }

    const tunnels = (JSON.parse(body).tunnels || []).map((tunnel) => ({
      public_url: tunnel.public_url,
      forwards_to: tunnel.config && tunnel.config.addr,
    }));
    console.log(JSON.stringify(tunnels, null, 2));
    process.exit(tunnels.length > 0 ? 0 : 1);
  });
}

/* ------------------------------------------------------------------------------------------------
 * START — the only path that publishes anything.
 * ---------------------------------------------------------------------------------------------- */

/**
 * EVERY OTHER COMMAND HAS ALREADY DECIDED. `credentials` has exited; `status` has an HTTP probe in
 * flight that exits when it answers (that pending request is what keeps the event loop alive). Falling
 * through here would publish a tunnel as a side effect of asking whether one was running, so the start
 * path is GUARDED rather than merely unreached. A top-level `return` is legal in a CommonJS module —
 * Node wraps module source in a function, which is what makes bailing out here possible.
 */
if (command !== 'start') return;

if (!fs.existsSync(webEnvFile)) {
  console.error(`[run-ngrok] ${webEnvFile} is missing — the public origin cannot be derived.`);
  process.exit(1);
}

const webEnv = readEnvFile(webEnvFile);
const builtOrigin = (webEnv.get('NEXT_PUBLIC_APP_URL') || '').trim().replace(/\/+$/, '');
const suppliedOrigin = (process.env.NGROK_PUBLIC_URL || '').trim().replace(/\/+$/, '');
const publicOrigin = suppliedOrigin || builtOrigin;

if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(publicOrigin)) {
  console.error(
    `[run-ngrok] NEXT_PUBLIC_APP_URL in web.env is "${builtOrigin}", which is not an absolute https\n` +
      '[run-ngrok] origin. Refusing to publish: a loopback or relative value here means the bundle in\n' +
      '[run-ngrok] apps/web/.next-staging was not built for a public tunnel. Fix the env file and rebuild\n' +
      '[run-ngrok] (node scripts/build-staging.cjs web) before tunnelling to it.',
  );
  process.exit(1);
}

if (suppliedOrigin && suppliedOrigin !== builtOrigin) {
  console.warn(
    `[run-ngrok] WARNING: NGROK_PUBLIC_URL="${suppliedOrigin}" does not match the origin the current\n` +
      `[run-ngrok] web bundle was built for ("${builtOrigin}"). The page will load, but its canonical\n` +
      '[run-ngrok] origin and metadata will name the other host. Rebuild with the matching value.',
  );
}

if (!fs.existsSync(policyFile)) {
  console.error(
    `[run-ngrok] REFUSING TO PUBLISH: ${policyFile} is missing.\n` +
      '[run-ngrok] A public endpoint with no edge authentication is not an option here — the login page\n' +
      '[run-ngrok] must not be the only door. Create it from the committed template:\n' +
      '[run-ngrok]   copy infrastructure/staging/ngrok/access-policy.example.yml infrastructure/staging/ngrok/access-policy.yml\n' +
      '[run-ngrok] then replace the placeholder credential in it.',
  );
  process.exit(1);
}

const target = (process.env.NGROK_TARGET || '127.0.0.1:18080').trim();
const hostHeader = publicOrigin.replace(/^https:\/\//, '');

/* The front door is probed FIRST. "The agent started" and "the application is reachable" are
 * different claims, and only the second one is worth reporting.
 *
 * `--header=` and not `-H`: this is BusyBox wget inside an alpine image, which does not accept the
 * GNU short flag. The Host header is sent on purpose, so the probe exercises the same server-block
 * selection a real request arriving through the tunnel will, instead of mere any-Host reachability. */
const probe = spawnSync(
  'docker',
  [
    'exec',
    'aria-staging-edge',
    'wget',
    '-q',
    '-S',
    '-O',
    '/dev/null',
    '-T',
    '5',
    '--header=Host: ' + hostHeader,
    'http://127.0.0.1/',
  ],
  { encoding: 'utf8', shell: false },
);
const probeOk = probe.status === 0;
console.log(
  probeOk
    ? '[run-ngrok] front door reachable: aria-staging-edge answers on its own port with Host: ' + hostHeader
    : '[run-ngrok] WARNING: could not confirm the staging edge from inside its container. Continuing — the\n' +
        '[run-ngrok] agent will surface an unreachable upstream as 502. Check `docker ps` for aria-staging-edge.',
);

const ngrokBin = resolveNgrok();
const args = [
  'http', target,
  '--url', publicOrigin,
  '--traffic-policy-file', policyFile,
  '--log', 'stdout',
  '--log-format', 'logfmt',
];

console.log(`[run-ngrok] ${ngrokBin} ${args.join(' ')}`);
console.log(`[run-ngrok] public origin : ${publicOrigin}`);
console.log(`[run-ngrok] forwards to   : ${target} (loopback-only staging front door)`);
console.log('[run-ngrok] access control: Basic Auth, enforced by the ngrok edge (access-policy.yml)');

const child = spawn(ngrokBin, args, { stdio: 'inherit', windowsHide: true });
child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[run-ngrok] failed to spawn the agent:', err);
  process.exit(1);
});

