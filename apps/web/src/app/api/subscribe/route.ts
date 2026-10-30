// app/api/subscribe/route.ts
//
// PHASE 8.1: this handler used to answer `{ success: true, message: 'Subscribed successfully…' }`
// after a `console.log`, promising a confirmation email that no code could send and storing the
// address nowhere. A newsletter opt-in is a real marketing fact, so it is now kept: it is written
// to `core_db."Lead"` with `status = 'newsletter'` and source `website:newsletter`, and a
// subscriber who gave only an address is stored with a null name rather than a manufactured one.
import { NextRequest, NextResponse } from 'next/server';
import { newsletterFormSchema } from '@/lib/validation';
import { submitPublicLead } from '@/lib/lead-intake';

function readHoneypot(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const value = (body as Record<string, unknown>).companyWebsite;
  return typeof value === 'string' ? value : '';
}

export async function POST(request: NextRequest) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'درخواست نامعتبر است.' }, { status: 400 });
  }

  const parsed = newsletterFormSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { message: 'نشانی ایمیل معتبر نیست. لطفاً آن را بررسی کنید.' },
      { status: 422 },
    );
  }

  const result = await submitPublicLead({
    email: parsed.data.email,
    leadSource: 'website:newsletter',
    honeypot: readHoneypot(body),
  });

  return NextResponse.json({ message: result.message }, { status: result.status });
}
