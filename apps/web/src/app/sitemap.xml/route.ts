import { NextResponse } from 'next/server';
import { PUBLIC_SITEMAP_PATHS } from '@/lib/sitemap-paths';
import { resolveCanonicalOrigin } from '@/lib/request-origin';
/**
 * The sitemap: the serialisation of `PUBLIC_SITEMAP_PATHS`.
 *
 * The list itself, and why it holds only routes that exist (PHASE 8.6.1, R-3),
 * live in `src/lib/sitemap-paths.ts`.
 *
 * THE ORIGIN IS RESOLVED, NEVER ASSUMED. The previous handler published a loopback origin on the
 * default Next.js port to every crawler whenever the variable was unset — a host the reader cannot
 * reach, on a DIFFERENT PORT than the app was served on. A sitemap naming an unreachable host is
 * worse than no sitemap: it is an instruction to index and then fail.
 *
 * The resolution — a reachable configured origin, then a trusted-proxy request, then (in
 * development only) the visitor's own host — lives in `src/lib/request-origin.ts` together with the
 * measurements that ruled out the shortcuts.
 *
 * PRODUCTION FAILS CLOSED. `Host` and `X-Forwarded-Host` are visitor-supplied, so a public
 * deployment that published them would let anyone choose the domain this site's pages are indexed
 * under. With no canonical origin configured the handler therefore answers 500 with the exact
 * variable to set, and marks the failure `no-store`/`noindex` so no crawler caches it. Development
 * keeps answering with the requesting host, which is what makes a LAN address work.
 */
export async function GET(request: Request) {
  const canonical = resolveCanonicalOrigin(request);

  if (!canonical.ok) {
    return new NextResponse(`sitemap unavailable: ${canonical.reason}\n`, {
      status: 500,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    });
  }

  const baseUrl = canonical.origin;

  const urls = PUBLIC_SITEMAP_PATHS.map((path) => {
    const loc = `${baseUrl}${path}`;
    return `<url><loc>${loc}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`;
  }).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>`;

  return new NextResponse(xml, {
    status: 200,
    headers: { 'Content-Type': 'application/xml' },
  });
}
