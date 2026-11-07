// components/forms/BookDemoForm.tsx
'use client';

import { useState, FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { bookDemoFormSchema, type BookDemoFormData } from '@/lib/validation';
import { Alert } from '@/components/ui/alert';

// Company size starts UNSELECTED: a pre-filled «۱۱ تا ۵۰ نفر» gets submitted unnoticed and poisons
// the lead record with a size the visitor never chose. The placeholder option forces the choice.
const EMPTY_FORM = { companySize: '', timeline: 'exploring' } as const;

/**
 * PHASE 8.1 — what this form says when something goes wrong.
 *
 * Before this phase the form could not fail: `/api/book-demo` answered `{ success: true }` after
 * logging the payload, so a request that reached nobody still produced "درخواست دموی سازمانی ارسال
 * شد!". The handler now reports what happened, and these two messages are the honest replacements —
 * one for input the server refused, one for a server that could not be reached. Neither claims the
 * request was received, and neither promises a response time the business has not published.
 */
const VALIDATION_MESSAGE = 'اطلاعات فرم کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.';
const NETWORK_MESSAGE = 'ارسال درخواست انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.';
const FALLBACK_SUCCESS = 'درخواست شما ثبت شد. تیم آریا برای هماهنگی گام بعدی با شما تماس می‌گیرد.';

export function BookDemoForm() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [formData, setFormData] = useState<
    Omit<Partial<BookDemoFormData>, 'companySize'> & { companySize?: string }
  >(EMPTY_FORM);
  /**
   * HONEYPOT. Kept OUTSIDE `formData` on purpose: it is not part of the form's contract, so it must
   * not be validated by the schema and must not appear in `BookDemoFormData`. A human never sees or
   * fills it; the API stores nothing when it arrives non-empty.
   */
  const [honeypot, setHoneypot] = useState('');

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');

    const parsed = bookDemoFormSchema.safeParse(formData);

    if (!parsed.success) {
      setError(VALIDATION_MESSAGE);
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/book-demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...parsed.data, companyWebsite: honeypot }),
      });

      const payload = (await response.json().catch(() => null)) as { message?: string } | null;

      if (!response.ok) {
        setError(payload?.message || NETWORK_MESSAGE);
        return;
      }

      setSuccessMessage(payload?.message || FALLBACK_SUCCESS);
      setFormData(EMPTY_FORM);
      setHoneypot('');
    } catch {
      setError(NETWORK_MESSAGE);
    } finally {
      setLoading(false);
    }
  }

  function handleChange(
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  }

  if (successMessage) {
    return (
      <div className="space-y-4">
        <Alert type="success" message={successMessage} />
        {/* `Button` in this project takes no `variant` prop (see components/ui/button.tsx), so the
            "submit another" action is the same button with an explicit handler. */}
        <Button type="button" onClick={() => setSuccessMessage('')}>
          ثبت درخواست دیگر
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Input
          label="نام"
          name="firstName"
          placeholder="محمد"
          value={formData.firstName || ''}
          onChange={handleChange}
          required
        />
        <Input
          label="نام خانوادگی"
          name="lastName"
          placeholder="احمدی"
          value={formData.lastName || ''}
          onChange={handleChange}
          required
        />
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Input
          label="ایمیل کاری"
          name="email"
          type="email"
          placeholder="ایمیل کاری"
          value={formData.email || ''}
          onChange={handleChange}
          required
        />
        <Input
          label="تلفن"
          name="phone"
          type="tel"
          placeholder="۰۹۱۲۳۴۵۶۷۸۹"
          value={formData.phone || ''}
          onChange={handleChange}
          required
        />
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Input
          label="شرکت"
          name="company"
          placeholder="شرکت خود"
          value={formData.company || ''}
          onChange={handleChange}
          required
        />
        <Input
          label="سمت شغلی (اختیاری)"
          name="jobTitle"
          placeholder="مدیر عملیات"
          value={formData.jobTitle || ''}
          onChange={handleChange}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Input
          label="صنعت (اختیاری)"
          name="industry"
          placeholder="تولید / لجستیک / انرژی"
          value={formData.industry || ''}
          onChange={handleChange}
        />
        <Select
          label="اندازه شرکت"
          name="companySize"
          value={formData.companySize || ''}
          onChange={handleChange}
          options={[
            { value: '', label: 'اندازه شرکت را انتخاب کنید' },
            { value: '1-10', label: '1-10 نفر' },
            { value: '11-50', label: '11-50 نفر' },
            { value: '51-200', label: '51-200 نفر' },
            { value: '201-1000', label: '201-1000 نفر' },
            { value: '1000+', label: '1000+ نفر' },
          ]}
          required
        />
      </div>

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Select
          label="جدول زمانی"
          name="timeline"
          value={formData.timeline || 'exploring'}
          onChange={handleChange}
          options={[
            { value: 'immediate', label: 'فوری (این ماه)' },
            { value: '1-3-months', label: '1-3 ماه' },
            { value: '3-6-months', label: '3-6 ماه' },
            { value: 'exploring', label: 'هنوز در حال بررسی' },
          ]}
          required
        />
      </div>

      <Textarea
        label="نیازها و اولویت‌های سازمان شما (اختیاری)"
        name="useCase"
        placeholder="در صورت تمایل، مهم‌ترین چالش‌ها یا قابلیت‌هایی را که مایلید در جلسه دمو بررسی شوند، توضیح دهید."
        value={formData.useCase || ''}
        onChange={handleChange}
        rows={4}
      />

      {/*
        HONEYPOT. Off-screen, out of the tab order and hidden from assistive technology, so it is
        unreachable by a person using a keyboard or a screen reader and invisible to a mouse user.
        Automated submitters fill every field they find; the API then stores nothing and still
        answers "accepted", which tells a bot nothing about why it failed.
      */}
      <div aria-hidden="true" className="absolute h-px w-px overflow-hidden opacity-0">
        <label htmlFor="demo-company-website">وب‌سایت شرکت</label>
        <input
          id="demo-company-website"
          name="companyWebsite"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
        />
      </div>

      {error && <Alert type="error" message={error} />}

      <Button type="submit" disabled={loading} className="w-full sm:w-auto">
        {loading ? 'در حال ارسال...' : 'ثبت درخواست دمو'}
      </Button>

      {/*
        No response-time promise. The form previously stated "در طی 24 ساعت", which is a service
        commitment the business had not published anywhere; until one is agreed, the honest sentence
        describes what happens (we contact you to arrange the demo) and not how fast.
      */}
      <p className="text-sm text-muted-foreground">
        پس از ثبت درخواست، تیم آریا برای هماهنگی زمان دمو با شما تماس می‌گیرد.
      </p>
    </form>
  );
}
