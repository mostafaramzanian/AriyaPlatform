#!/usr/bin/env node
/**
 * REFUSE TO PUBLISH A WEB BUNDLE THAT RESOLVES THE API OFF-ORIGIN.
 *
 * Usage:  node scripts/check-client-bundle.cjs <staticDir> [...moreStaticDirs]
 * Exit  0 = every chunk is same-origin.  1 = a chunk bakes in a host or port.  2 = bad usage.
 *
 * WHY THIS EXISTS, AND WHY IT IS A SEPARATE FILE.
 *
 * `next build` inlines every `NEXT_PUBLIC_*` variable into the browser bundle as a LITERAL, and the
 * bundler reads `apps/web/.env.local` on top of whatever the build script exported. `.env.local` is
 * the local-dev file and it sets `NEXT_PUBLIC_API_PORT=13001` (web 13000 / API 13001, no proxy).
 * `scripts/build-staging.cjs` therefore writes an EXPLICIT EMPTY STRING for that key — deleting it
 * leaves it `undefined`, which `.env.local` then supplies.
 *
 * What a split-origin bundle did through the public tunnel, measured rather than imagined:
 *
 *   * `apps/web/.next-staging/static/chunks/1bxt7qnu5cnff.js` contained
 *       let r="13001".trim();
 *       return r.length>0?`${window.location.protocol}//${window.location.hostname}:${r}${t}`:t
 *     so a browser on https://<tunnel-host>/login called
 *       https://<tunnel-host>:13001/api/v1/login-surface/status/stream   -> never connects
 *     The header badge showed "وضعیت سرور نامعلوم" and the sign-in form showed
 *     "NetworkError when attempting to fetch resource" — that is the CAPTCHA failing.
 *
 * Curl could not see any of it: curl never executes the bundle, and every endpoint answered 200 to
 * curl through the same tunnel at the same moment. The bytes on disk are the only place this defect
 * is visible, so they are what gets asserted.
 *
 * TWO SHAPES ARE REJECTED.
 *   1. An absolute loopback API base: `http://localhost:13001/api`. On an https page the browser
 *      blocks it as mixed content; for anyone else `localhost` is that reader's own machine.
 *   2. A NON-EMPTY inlined port that feeds the runtime hostname composition. There is no hostname in
 *      the substring to recognise, which is exactly why shape 1's pattern misses it: the chunk only
 *      carries `"13001"`. Both halves (the `${window.location.hostname}:${port}` template and a
 *      numeric `.trim()` literal) must appear before it counts, so an unrelated number in a chunk
 *      cannot fail a build.
 */

const fs = require('fs');
const path = require('path');

/** Shape 1: a loopback host baked into an API base. */
const LOOPBACK_API_BASE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+\/api/i;

/** Half of shape 2: the port is composed onto the page's own hostname at runtime. */
const HOSTNAME_PORT_COMPOSITION = /window\.location\.hostname\}?:\$\{|window\.location\.hostname\s*\+\s*['"`:]/;

/** Half of shape 2: a numeric port literal that the bundler inlined as a constant. */
const INLINED_NUMERIC_PORT = /["'`](\d{2,5})["'`]\s*\.trim\(\)/;

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** Returns an array of findings; empty means same-origin. */
function inspectStaticDirs(staticDirs) {
  const findings = [];
  for (const dir of staticDirs) {
    if (!fs.existsSync(dir)) {
      findings.push({ file: dir, state: 'ABSENT' });
      continue;
    }
    for (const file of walkJsFiles(dir)) {
      const text = fs.readFileSync(file, 'utf8');
      const loopback = LOOPBACK_API_BASE.exec(text);
      if (loopback) {
        findings.push({ file, state: 'OFF-ORIGIN', detail: `absolute base ${loopback[0]}` });
        continue;
      }
      if (HOSTNAME_PORT_COMPOSITION.test(text)) {
        const port = INLINED_NUMERIC_PORT.exec(text);
        if (port) {
          findings.push({
            file,
            state: 'OFF-ORIGIN',
            detail: `inlined API port ${port[1]} composed onto the page hostname`,
          });
        }
      }
    }
  }
  return findings;
}

function main() {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error('usage: node scripts/check-client-bundle.cjs <staticDir> [...moreStaticDirs]');
    process.exit(2);
  }

  const findings = inspectStaticDirs(dirs.map((d) => path.resolve(d)));
  const offOrigin = findings.filter((f) => f.state === 'OFF-ORIGIN');

  if (offOrigin.length > 0) {
    console.error(
      'REJECTED: the client bundle resolves the API off-origin, so any browser on a non-loopback\n' +
        'origin will fail every call (mixed content, or an unreachable host:port).\n' +
        offOrigin.map((f) => `  - ${f.file}\n      ${f.detail}`).join('\n') +
        '\nFix NEXT_PUBLIC_API_PORT (it must be EMPTY for the same-origin shape) and rebuild.',
    );
    process.exit(1);
  }

  const scanned = findings.length === 0 ? dirs.length : dirs.length;
  console.log(
    `OK: API base is SAME-ORIGIN in every chunk of ${scanned} static dir(s) — no host or port is baked in`,
  );
  process.exit(0);
}

/**
 * Programmatic API for `scripts/build-staging.cjs`: resolves everything to an absolute path, never
 * exits, and returns the findings so the caller decides how to report them.
 */
function checkClientBundle(staticDirs) {
  const dirs = [].concat(staticDirs).map((d) => path.resolve(d));
  const offOrigin = inspectStaticDirs(dirs).filter((f) => f.state === 'OFF-ORIGIN');
  return { ok: offOrigin.length === 0, dirs, offOrigin };
}

if (require.main === module) main();

module.exports = {
  checkClientBundle,
  inspectStaticDirs,
  LOOPBACK_API_BASE,
  HOSTNAME_PORT_COMPOSITION,
  INLINED_NUMERIC_PORT,
};