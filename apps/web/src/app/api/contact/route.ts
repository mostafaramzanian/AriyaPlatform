// app/api/contact/route.ts
//
// PHASE 8.1: this handler used to answer `{ success: true }` after a `console.log`, so a message
// sent from the contact page was discarded while the visitor was told it had been received. It now
// forwards the submission to the platform's public lead intake (`core_db."Lead"`, source
// `website:contact`) and reports what actually happened. The message is stored verbatim in
// `Lead.notes`; nothing about the sender is written to a log.
import { NextRequest, NextResponse } from 'next/server';
import { contactFormSchema } from '@/lib/validation';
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

  const parsed = contactFormSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { message: 'اطلاعات فرم کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.' },
      { status: 422 },
    );
  }

  const data = parsed.data;

  const result = await submitPublicLead({
    name: data.name,
    email: data.email,
    company: data.company,
    phone: data.phone,
    notes: data.message,
    leadSource: 'website:contact',
    honeypot: readHoneypot(body),
  });

  return NextResponse.json({ message: result.message }, { status: result.status });
}
