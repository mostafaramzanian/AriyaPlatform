import { NextResponse } from 'next/server';
import { PUBLIC_SITEMAP_PATHS } from '@/lib/sitemap-paths';

/**
 * The sitemap: the serialisation of `PUBLIC_SITEMAP_PATHS`.
 *
 * The list itself, and why it holds only routes that exist (PHASE 8.6.1, R-3),
 * live in `src/lib/sitemap-paths.ts`.
 */
export async function GET() {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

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
