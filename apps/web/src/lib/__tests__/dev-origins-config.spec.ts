/**
 * A SOURCE-LEVEL GUARD FOR THE DEV-ORIGIN GATE (measured, not assumed).
 *
 * MEASUREMENT THIS PINS. Next 16's dev server refuses cross-origin requests unless the origin is
 * listed in `allowedDevOrigins`. That refusal is invisible from loopback: Chrome at
 * `http://10.50.47.229:13000/login` received the same 49,957-byte document and the same 20 chunks
 * (all 200) as `http://localhost:13000`, but `ws://…/_next/hmr` was refused with
 * `ERR_INVALID_HTTP_RESPONSE`, React never hydrated, no login-surface or CAPTCHA request was ever
 * made, and the form sat on its server-rendered loading state. With the list in place the same
 * browser hydrated (`password → text` on the visibility toggle) and completed a real sign-in.
 *
 * WHY THIS ASSERTION SHAPE. `next.config.mjs` is ESM and read by the Next CLI, not by Jest, so this
 * test asserts the INVARIANTS a future edit must not break rather than executing the loader:
 *
 *   1. `allowedDevOrigins` is set at all;
 *   2. it is DERIVED from this machine (or from `NEXT_ALLOWED_DEV_ORIGINS`), so a laptop that changes
 *      network keeps working and CI/staging can add a tunnel hostname;
 *   3. NO literal IPv4 address is committed — hardcoding one developer's address would re-create, in
 *      configuration, the same defect this codebase removed from the browser bundle.
 */
import * as fs from 'fs';
import * as path from 'path';

const CONFIG_PATH = path.join(__dirname, '..', '..', '..', 'next.config.mjs');

const readConfig = (): string => fs.readFileSync(CONFIG_PATH, 'utf8');

describe('next.config.mjs — the dev-origin gate', () => {
  it('declares allowedDevOrigins, without which a LAN browser cannot hydrate', () => {
    expect(readConfig()).toMatch(/allowedDevOrigins\s*:/);
  });

  it('derives the list from this machine and from an environment override', () => {
    const config = readConfig();

    expect(config).toContain('os.networkInterfaces()');
    expect(config).toContain('NEXT_ALLOWED_DEV_ORIGINS');
    expect(config).toContain('os.hostname()');
  });

  it('commits no routable IPv4 address, so no single network is baked in', () => {
    // Loopback is not a network this file could bake in: it is the universal "this machine" name and
    // the dev-origin seed has to contain it. Anything else would be one developer's address.
    const literals = (readConfig().match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? []).filter(
      (address) => address !== '127.0.0.1' && address !== '0.0.0.0'
    );

    expect(literals).toEqual([]);
  });
});
