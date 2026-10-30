'use server';

import { revalidatePath } from 'next/cache';

/**
 * Busts the marketing blog's data cache so the next render re-reads the public
 * endpoints — `router.refresh()` alone does not clear `fetch` entries armed
 * with `revalidate: 60`.
 */
export async function revalidateBlog(): Promise<void> {
  revalidatePath('/blog');
  revalidatePath('/blog/[slug]', 'page');
}
