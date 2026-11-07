#!/usr/bin/env node
/**
 * BUILD-TIME GUARD FOR THE VALUES THAT ARE BAKED INTO THE BROWSER BUNDLE.
 *
 * WHY THIS EXISTS. `NEXT_PUBLIC_*` values are not configuration; they are SOURCE CODE. The Next
 * bundler inlines them into the JavaScript it emits, and that JavaScript is then handed to every
 * visitor. A `NEXT_PUBLIC_API_URL=http://localhost:13001/api` in a staging or production build
 * therefore produces an artifact whose every reader is told to call THEIR OWN machine — which is
 * unreachable for every reader but the one who built it. This is not hypothetical: it is the
 * defect that left the redesigned login page dead (no status, no CAPTCHA, no submit) for anyone
 * arriving over the LAN while looking perfect on the builder's own screen.
 *
 * WHY IT FAILS THE BUILD. The mistake is INVISIBLE in the environment that makes it. Nothing
 * errors, nothing logs, the page renders — the failure is only observable from a second machine,
 * which is exactly where the build's author is not. A fast failure at build time is the only
 * place the defect can be caught cheaply.
 *
 * THE RULES
 *   1. `NEXT_PUBLIC_API_URL` / `NEXT_PUBLIC_APP_URL`, when set and absolute, must not name the
 *      loopback interface (`localhost`, `127.0.0.1`, `0.0.0.0`, `::1`) or an internal service
 *      name (`api`, `web`, `nginx`, ...). Either is meaningful only inside the machine or the
 *      compose network that resolves it, never to a browser.
 *   2. A same-origin path (`/api`, or unset) is ALWAYS allowed, and is the shape recommended for
 *      staging and production: host-agnostic by construction, no rebuild per hostname, and the
 *      browser stays same-origin.
 *   3. `NEXT_PUBLIC_API_PORT` must be a usable TCP port number.
 *   4. `INTERNAL_API_URL` (server-only, never inlined) must be absolute and carry the API version
 *      segment, because `constants.ts` treats it as the fully-qualified base.
 *
 * THE ESCAPE HATCH. `NEXT_PUBLIC_ALLOW_LOOPBACK_ORIGINS=1` turns rules 1 and 3 into warnings. It
 * exists for the one legitimate case — a deliberately loopback-only build — and must be asked for
 * out loud.
 *
 * Run directly: `npm run validate:public-env --workspace=apps/web`
 * Run automatically before every build (npm's `prebuild` hook).
 */

import { readFileSync } from 'node:fs';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

/** Compose service names: resolvable inside the network, meaningless to a browser. */
const INTERNAL_SERVICE_NAMES = new Set([
  'api',
  'web',
  'nginx',
  'postgres',
  'redis',
  'rabbitmq',
  'minio',
  'mailpit',
]);

const errors = [];
const warnings = [];

const allowLoopback = /^(1|true|yes)$/i.test(
  (process.env.NEXT_PUBLIC_ALLOW_LOOPBACK_ORIGINS ?? '').trim(),
);

/**
 * THE FILES THIS GUARD MUST READ TOO, AND WHY.
 * `next build` loads .env files itself, so a loopback value living in `.env.local` IS inlined into
 * the bundle even though the process environment never mentioned it. A guard that read only
 * `process.env` would therefore approve the very build it exists to stop — it would print OK while
 * the artifact told every visitor to call their own machine. So the same files Next reads are read
 * here, in Next's precedence order (first match wins), with real environment variables still
 * winning over every file.
 *
 * Limits, stated rather than assumed: values are not variable-expanded and no file outside this
 * list is consulted. A deployment that supplies these values some other way should pass them in
 * the process environment, which is checked first.
 */
const NODE_ENV = process.env.NODE_ENV || 'production';
const ENV_FILES = [
  `.env.${NODE_ENV}.local`,
  ...(NODE_ENV === 'test' ? [] : ['.env.local']),
  `.env.${NODE_ENV}`,
  '.env',
];

const fileValues = new Map();
const filesRead = [];
for (const file of ENV_FILES) {
  let contents;
  try {
    contents = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  } catch {
    continue; // Absent is normal: an image build copies the source without the local .env files.
  }
  filesRead.push(file);
  for (const line of contents.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, name, rawValue] = match;
    if (fileValues.has(name)) continue; // An earlier file wins, as in Next.
    fileValues.set(name, rawValue.replace(/^(['"])(.*)\1$/, '$2'));
  }
}

/** The value as the bundler will inline it: the process environment first, then the .env files. */
const read = (name) => (process.env[name] ?? fileValues.get(name) ?? '').trim();

/** True when the value is a same-origin path, which is always acceptable. */
const isSameOriginPath = (value) => value.startsWith('/') && !value.startsWith('//');

const isAbsoluteHttpUrl = (value) => /^https?:\/\//i.test(value);

/**
 * Rule 1: a baked absolute URL must be resolvable by a browser on another machine. The error
 * names the exact variable, because "which value is wrong" must never be the reader's puzzle.
 */
function checkBakedOrigin(name, value) {
  if (value === '') {
    return {
      configured: false,
      effective:
        name === 'NEXT_PUBLIC_APP_URL'
          ? 'unset (canonical/OpenGraph fall back to the brand domain; the sitemap uses the origin of each request)'
          : 'same origin (unset)',
    };
  }

  if (isSameOriginPath(value)) {
    return { configured: true, effective: `same origin (${value})` };
  }

  if (!isAbsoluteHttpUrl(value)) {
    errors.push(
      `${name}="${value}" is neither an absolute http(s) URL nor a same-origin path. Use "/api" ` +
        '(same origin, recommended) or a full URL such as https://app.example.com/api.',
    );
    return { configured: true, effective: value };
  }

  let hostname;
  try {
    hostname = new URL(value).hostname.toLowerCase();
  } catch {
    errors.push(`${name}="${value}" cannot be parsed as a URL.`);
    return { configured: true, effective: value };
  }

  const problem = LOOPBACK.has(hostname)
    ? `it names the loopback interface ("${hostname}"), which in a browser means THE VISITOR'S ` +
      'OWN MACHINE rather than the server'
    : INTERNAL_SERVICE_NAMES.has(hostname)
      ? `it names the internal service "${hostname}", which only resolves inside the compose network`
      : null;

  if (!problem) {
    return { configured: true, effective: value };
  }

  const message =
    `${name}="${value}" will be INLINED into the browser bundle, but ${problem}. Every visitor ` +
    `who is not on this machine will fail to reach it. Set ${name} to "/api" (or leave it unset) ` +
    'and let the browser use the origin it was served from, or set it to the public origin that ' +
    'actually serves this deployment.';

  if (allowLoopback) {
    warnings.push(`${message} (allowed because NEXT_PUBLIC_ALLOW_LOOPBACK_ORIGINS is set)`);
  } else {
    errors.push(message);
  }

  return { configured: true, effective: value };
}


checkBakedOrigin('NEXT_PUBLIC_API_URL', read('NEXT_PUBLIC_API_URL'));
const appUrl = checkBakedOrigin('NEXT_PUBLIC_APP_URL', read('NEXT_PUBLIC_APP_URL'));

/** Rule 3: the split-origin port, which the browser splices onto its own hostname. */
const apiPort = read('NEXT_PUBLIC_API_PORT');
if (apiPort !== '') {
  const port = Number(apiPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`NEXT_PUBLIC_API_PORT="${apiPort}" is not a TCP port between 1 and 65535.`);
  }
}

/** Rule 4: the server-side base. Deliberately allowed to name an internal service — that is its job. */
const internalApiUrl = read('INTERNAL_API_URL');
if (internalApiUrl !== '') {
  if (!isAbsoluteHttpUrl(internalApiUrl)) {
    errors.push(
      `INTERNAL_API_URL="${internalApiUrl}" must be an absolute URL; a server-side fetch() cannot ` +
        'resolve a relative path.',
    );
  } else if (!/\/v\d+\/?$/.test(internalApiUrl)) {
    warnings.push(
      `INTERNAL_API_URL="${internalApiUrl}" has no version segment. constants.ts expects the ` +
        'fully-qualified base (e.g. http://api:3001/api/v1) and appends /v1 itself, so a base ' +
        'without it resolves to the wrong path.',
    );
  }
}

const configuredApiUrl = read('NEXT_PUBLIC_API_URL');
const browserBase =
  configuredApiUrl !== '' && !isSameOriginPath(configuredApiUrl)
    ? configuredApiUrl
    : apiPort === ''
      ? '/api (same origin as the page)'
      : `//<hostname the visitor is on>:${apiPort}/api`;

console.log('[validate-public-env] values that will be inlined into the browser bundle:');
console.log(
  `  sources              : ${
    filesRead.length > 0 ? `process.env + ${filesRead.join(', ')}` : 'process.env only (no .env files)'
  }`,
);
console.log(`  NEXT_PUBLIC_API_URL  : ${configuredApiUrl || '(unset)'}`);
console.log(`  NEXT_PUBLIC_API_PORT : ${apiPort || '(unset)'}`);
console.log(`  NEXT_PUBLIC_APP_URL  : ${appUrl.effective}`);
console.log(`  -> the browser calls : ${browserBase}/v1/...`);
console.log(`  INTERNAL_API_URL     : ${internalApiUrl || '(unset; server-side fallback applies)'}`);

for (const warning of warnings) console.warn(`[validate-public-env] WARNING: ${warning}`);

if (errors.length > 0) {
  console.error('');
  for (const error of errors) console.error(`[validate-public-env] ERROR: ${error}`);
  console.error(
    '\n[validate-public-env] Refusing to build: these values would ship a bundle that cannot ' +
      'reach the API from any other machine. See the header of apps/web/src/lib/constants.ts.',
  );
  process.exit(1);
}

console.log('[validate-public-env] OK');
