// app/api/book-demo/route.ts
//
// PHASE 8.1: this handler used to answer `{ success: true }` after a `console.log`, so the site
// told visitors their demo request had been received while nothing anywhere kept it. It now
// validates against the same schema the form uses and forwards the submission to the platform's
// public lead intake, which stores it in `core_db."Lead"`. If that intake is unreachable or
// unconfigured, the visitor is told that instead of being told "received".
import { bookDemoFormSchema } from '@/lib/validation';
import { submitPublicLead } from '@/lib/lead-intake';
import { NextRequest, NextResponse } from 'next/server';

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

  const parsed = bookDemoFormSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { message: 'اطلاعات فرم کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.' },
      { status: 422 },
    );
  }

  const data = parsed.data;

  const result = await submitPublicLead({
    name: `${data.firstName} ${data.lastName}`.trim(),
    email: data.email,
    company: data.company,
    phone: data.phone,
    jobTitle: data.jobTitle,
    industry: data.industry,
    companySize: data.companySize,
    timeline: data.timeline,
    notes: data.useCase,
    leadSource: 'website:request-demo',
    honeypot: readHoneypot(body),
  });

  return NextResponse.json({ message: result.message }, { status: result.status });
}
