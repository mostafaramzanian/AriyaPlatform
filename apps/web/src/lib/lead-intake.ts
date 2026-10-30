import { API_ENDPOINT } from './constants';

/**
 * PHASE 8.1 — the browser → Next.js → API leg of public lead capture.
 *
 * WHY THE FORMS DO NOT CALL THE API DIRECTLY. The public API origin is not the public site's
 * origin, and the API's CORS allowlist is explicit (`buildCorsOrigin` in the API rejects a
 * wildcard when credentials are enabled). Routing the submission through this server-side helper
 * keeps the public surface on one origin, keeps the API's allowlist unchanged, and gives the
 * site ONE place that knows how a refusal is worded.
 *
 * WHAT IT MAY NOT DO. It must not report success it did not obtain, and it must not log the
 * submission: a lead contains a person's name, email and telephone number, and a log line is not
 * a place to keep them. `fetch` is therefore the only side effect, and the caller is told which
 * of five outcomes happened.
 *
 * `INTERNAL_API_URL` (server-only, optional) exists because in the containerised deployment the
 * Next server reaches the API by its service name, not by `localhost`. It must be the FULL API
 * base INCLUDING the version segment — e.g. `http://api:3001/api/v1` — because that is what
 * `NEXT_PUBLIC_API_URL` + the `/v1` suffix resolves to for the browser. When it is unset, the
 * public base is used, which is correct for local development.
 */
export type PublicLeadSource = 'website:request-demo' | 'website:contact' | 'website:newsletter';

export interface PublicLeadSubmission {
  /**
   * The submitter's name. OPTIONAL because a newsletter opt-in supplies no name, and the API
   * stores `null` for one rather than a manufactured value ("newsletter subscriber"). Every other
   * form on this site requires it, and the API enforces that per source.
   */
  name?: string;
  email: string;
  company?: string;
  phone?: string;
  industry?: string;
  companySize?: string;
  modulesInterested?: string;
  notes?: string;
  jobTitle?: string;
  timeline?: string;
  leadSource: PublicLeadSource;
  /** Honeypot. A human never fills it; the API stores nothing when it is non-empty. */
  honeypot?: string;
}

export interface LeadIntakeResult {
  ok: boolean;
  /** The HTTP status the route handler should answer with. */
  status: number;
  /** A message that is true for the visitor: it never claims a lead was kept when it was not. */
  message: string;
}

const MESSAGES = {
  ok: 'درخواست شما ثبت شد. تیم آریا برای هماهنگی گام بعدی با شما تماس می‌گیرد.',
  invalid: 'اطلاعات فرم کامل یا معتبر نیست. لطفاً موارد لازم را بررسی و دوباره ارسال کنید.',
  rateLimited: 'تعداد درخواست‌ها از این نشانی زیاد بوده است. لطفاً کمی بعد دوباره تلاش کنید.',
  notConfigured:
    'ثبت درخواست در این نسخه از سایت فعال نیست. لطفاً از راه‌های تماس دیگری که در صفحهٔ تماس آمده است استفاده کنید.',
  unavailable: 'در حال حاضر ارتباط با سرور برقرار نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.',
} as const;

function apiBase(): string {
  const internal = process.env.INTERNAL_API_URL?.trim();
  if (internal) {
    return internal.replace(/\/+$/, '');
  }
  return API_ENDPOINT;
}

export async function submitPublicLead(submission: PublicLeadSubmission): Promise<LeadIntakeResult> {
  const { honeypot, ...lead } = submission;

  let response: Response;

  try {
    response = await fetch(`${apiBase()}/public/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(honeypot ? { ...lead, companyWebsite: honeypot } : lead),
      cache: 'no-store',
    });
  } catch {
    return { ok: false, status: 503, message: MESSAGES.unavailable };
  }

  if (response.ok) {
    return { ok: true, status: 202, message: MESSAGES.ok };
  }

  if (response.status === 422) {
    return { ok: false, status: 422, message: MESSAGES.invalid };
  }

  if (response.status === 429) {
    return { ok: false, status: 429, message: MESSAGES.rateLimited };
  }

  if (response.status === 503) {
    // The API distinguishes "intake is not configured on this deployment" (503) from everything
    // else, and so does this message: an unconfigured intake must look unconfigured rather than
    // look like a temporary glitch the visitor should retry forever.
    return { ok: false, status: 503, message: MESSAGES.notConfigured };
  }

  return { ok: false, status: 502, message: MESSAGES.unavailable };
}
