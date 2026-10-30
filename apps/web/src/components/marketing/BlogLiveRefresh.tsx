'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { API_ENDPOINT } from '@/lib/constants';
import { revalidateBlog } from '@/app/(marketing)/blog/actions';

/**
 * Phase RT-4.8 — public live invalidation for the marketing blog.
 *
 * An anonymous reader cannot hold the authenticated socket, so the server
 * exposes ONE public SSE channel (`GET /blog/live`) carrying a content-free
 * tick: "published content changed". On each tick we call `router.refresh()`,
 * which re-runs the server components' public reads in place — no full-page
 * reload, no leaked ids, no draft data.
 */
export function BlogLiveRefresh() {
  const router = useRouter();

  useEffect(() => {
    const source = new EventSource(`${API_ENDPOINT}/blog/events/live`);
    source.addEventListener('cms.published_changed', () => {
      void revalidateBlog().then(() => router.refresh());
    });
    return () => source.close();
  }, [router]);

  return null;
}
