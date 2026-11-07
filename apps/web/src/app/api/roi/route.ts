import { NextRequest, NextResponse } from 'next/server';
import { requestRoiEstimate } from '@/lib/roi-api';
import { roiCalculatorSchema } from '@/lib/validation';
import { buildRoiRequest } from '@/lib/roi-request';

/**
 * PHASE 8.3 — the website leg of the ROI calculation.
 *
 * IT VALIDATES TWICE, AND THAT IS NOT REDUNDANCY. This handler validates the form with the SAME zod
 * schema the component uses, so a malformed body is refused before it costs a request; the API then
 * validates the same body again against its own DTO, which is the boundary that actually matters
 * (§13: "Do not use client-side validation as the sole security boundary").
 *
 * IT REWRITES NOTHING. `buildRoiRequest` converts the form's percentages into fractions and its
 * Persian digits into ASCII, and it invents no amount: every figure the calculator sees is one the
 * visitor typed, or one the price list published.
 *
 * IT DOES NOT LOG THE BODY. What arrives here is a prospect's cost structure; the handler reports a
 * status and nothing else.
 */
export async function POST(request: NextRequest) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'درخواست نامعتبر است.' }, { status: 400 });
  }

  const parsed = roiCalculatorSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { message: 'اطلاعات وارد‌شده کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.' },
      { status: 422 },
    );
  }

  const result = await requestRoiEstimate(buildRoiRequest(parsed.data));

  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }

  return NextResponse.json({ result: result.result }, { status: 200 });
}
