import { API_ENDPOINT } from './constants';
import type { RoiResultView } from './roi';

/**
 * PHASE 8.3 — the browser → Next.js → API leg of the ROI calculator, built on the SAME pattern
 * PHASE 8.1 established for the lead form (`@/lib/lead-intake`), and for the same reasons:
 *
 *   - THE BROWSER DOES NOT TALK TO THE API DIRECTLY. The public API origin is not the site's origin
 *     and the API's CORS allowlist is explicit, so routing the call through this server-side helper
 *     keeps the public surface on one origin;
 *   - IT REPORTS WHAT HAPPENED. A refusal is never dressed up as a result, an unavailable cost basis
 *     is handed to the page as an unavailable one, and the page decides what to show;
 *   - IT DOES NOT LOG THE REQUEST. An ROI submission is a prospect's cost structure: salaries,
 *     headcount, error rates. §9 forbids putting that in a log, so `fetch` is the only side effect.
 *
 * `INTERNAL_API_URL` (server-only, optional) is the same escape hatch the lead form uses: in the
 * containerised deployment the Next server reaches the API by its service name, so this must be the
 * FULL API base including the version segment.
 */
export type RoiSubmissionResult =
  | { ok: true; result: RoiResultView }
  | { ok: false; status: number; message: string };

const MESSAGES = {
  invalid: 'اطلاعات وارد‌شده کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.',
  rateLimited: 'تعداد محاسبه‌ها از این نشانی زیاد بوده است. لطفاً کمی بعد دوباره تلاش کنید.',
  unavailable: 'در حال حاضر محاسبه انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.',
} as const;

function apiBase(): string {
  const internal = process.env.INTERNAL_API_URL?.trim();
  return internal ? internal.replace(/\/+$/, '') : API_ENDPOINT;
}

export async function requestRoiEstimate(body: unknown): Promise<RoiSubmissionResult> {
  let response: Response;

  try {
    response = await fetch(`${apiBase()}/public/roi/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    return { ok: false, status: 503, message: MESSAGES.unavailable };
  }

  if (response.ok) {
    return { ok: true, result: (await response.json()) as RoiResultView };
  }

  if (response.status === 422 || response.status === 400) {
    return { ok: false, status: response.status, message: MESSAGES.invalid };
  }

  if (response.status === 429) {
    return { ok: false, status: 429, message: MESSAGES.rateLimited };
  }

  return { ok: false, status: response.status, message: MESSAGES.unavailable };
}
