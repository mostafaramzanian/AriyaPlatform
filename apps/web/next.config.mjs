/**
 * @type {import('next').NextConfig}
 */
import os from 'node:os';

/**
 * THE DEV SERVER'S CROSS-ORIGIN GATE — DERIVED FROM THIS MACHINE, NOT HARDCODED.
 *
 * MEASURED, NOT ASSUMED. Next 16's development server refuses cross-origin requests unless the
 * origin is listed here. That gate is invisible when you browse `localhost`, which is why the whole
 * dev stack looked healthy while a real browser on the LAN could not use it: Chrome opened
 * `http://<this machine's LAN address>:13000/login`, received the SAME 49,957-byte document the
 * loopback origin serves (identical headers, identical chunk list, all 20 chunks 200), and then never
 * hydrated — `ws://…/_next/hmr` was refused with `ERR_INVALID_HTTP_RESPONSE`, the login-surface
 * probe never ran, the CAPTCHA challenge was never requested, and the page sat on its
 * server-rendered loading state forever. The control experiment is the proof: the same server, the
 * same build, at `http://localhost:13000` connects HMR, fetches the surface, renders the CAPTCHA
 * and enables the form's buttons — from loopback only.
 *
 * WHY THE LIST IS COMPUTED. Hardcoding one developer's address would re-create, in configuration,
 * exactly the defect this codebase just removed from the bundle: a value that is correct on the
 * machine that wrote it and wrong everywhere else. Every non-internal address of the machine that
 * RUNS this dev server is therefore allowed, together with its hostname — so a laptop that moves
 * between Wi-Fi networks keeps working without an edit, and no address is committed to the repo.
 * `NEXT_ALLOWED_DEV_ORIGINS` adds explicit extras (a tunnel hostname, a colleague's proxy), which
 * is what a CI/staging dev server needs.
 *
 * SCOPE. `allowedDevOrigins` is read by `next dev` only. `next build` produces the same artifact
 * with or without it and `next start` never consults it, so this cannot widen the production
 * surface — the production origin policy is the reverse proxy's `server_name` plus the sitemap's
 * canonical-origin rule in `src/lib/request-origin.ts`.
 */
function devOriginsForThisMachine() {
  const names = new Set(['localhost', '127.0.0.1', '[::1]']);
  const hostname = os.hostname();
  names.add(hostname);
  names.add(hostname.toLowerCase());

  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry && !entry.internal) names.add(entry.address);
    }
  }

  for (const extra of (process.env.NEXT_ALLOWED_DEV_ORIGINS ?? '').split(',')) {
    const trimmed = extra.trim();
    if (trimmed.length > 0) names.add(trimmed);
  }

  return [...names];
}

/**
 * WHERE THE BUILD OUTPUT GOES — OVERRIDABLE SO STAGING CANNOT OVERWRITE DEV.
 *
 * `next dev` and `next build` both write into `distDir`, and this repository runs a `next dev`
 * server on this machine as a standing service. A staging `next build` against the default `.next`
 * would therefore replace the artifacts of a live dev server (and the next dev-mode edit would
 * replace the staging build). `NEXT_DIST_DIR` separates the two: staging builds into its own
 * directory and starts from it, dev keeps `.next`. Unset, the default is unchanged, so nothing
 * about local development or the container images moves.
 */
const distDir = (process.env.NEXT_DIST_DIR ?? '').trim() || '.next';

const nextConfig = {
  reactStrictMode: true,
  distDir,
  allowedDevOrigins: devOriginsForThisMachine(),
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
    ],
  },
  headers: async () => {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'X-XSS-Protection',
            value: '1; mode=block',
          },
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
        ],
      },
    ];
  },
  redirects: async () => {
    return [
      {
        source: '/home/hr/attendance',
        destination: '/home/reporting/hr/personnel-traffic',
        permanent: true,
      },
      {
        source: '/home/hr/traffic-report',
        destination: '/home/reporting/hr/personnel-traffic',
        permanent: true,
      },
      /*
       * PHASE ROUTE-HOME: the panel's route space moved from /admin to /home.
       *
       * This entry is what keeps the move from breaking anything already in the world: links
       * in sent mail, bookmarks in a browser and the QA harnesses of earlier phases all spell
       * the old prefix. A prefix rewrite answers them with the same page under the new path
       * instead of a 404 — and because the destination is a PATH SUFFIX, every deep link keeps
       * its depth (`/admin/hr/employees/x` → `/home/hr/employees/x`).
       *
       * It is declared last on purpose: `/admin/:path*` cannot shadow the two rules above,
       * which own /home paths, and Next matches this array in order.
       *
       * Delete this entry, and nothing else, when the old prefix no longer needs to resolve.
       */
      { source: '/admin/:path*', destination: '/home/:path*', permanent: true },
    ];
  },
  rewrites: async () => {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
