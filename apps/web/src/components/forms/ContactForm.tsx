// components/forms/ContactForm.tsx
'use client';

import { useState, FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { contactFormSchema, type ContactFormData } from '@/lib/validation';
import { Alert } from '@/components/ui/alert';

const EMPTY_FORM: Partial<ContactFormData> = {};

/**
 * PHASE 8.1 — honest outcomes.
 *
 * The message a visitor writes is stored verbatim in `core_db."Lead".notes` (source
 * `website:contact`) by the route handler, which is why the success text may say the message
 * arrived. It may NOT say when someone will answer, and it may not swallow a failure: before this
 * phase `/api/contact` answered `{ success: true }` after a `console.log`, so every message —
 * including ones sent while nothing was listening — produced "پیام با موفقیت ارسال شد!".
 */
const VALIDATION_MESSAGE = 'اطلاعات فرم کامل یا معتبر نیست. لطفاً موارد لازم را بررسی کنید.';
const NETWORK_MESSAGE = 'ارسال پیام انجام نشد. لطفاً چند لحظه بعد دوباره تلاش کنید.';
const FALLBACK_SUCCESS = 'پیام شما ثبت شد.';

export function ContactForm() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [formData, setFormData] = useState<Partial<ContactFormData>>(EMPTY_FORM);
  /** Honeypot — see `BookDemoForm` for why it lives outside `formData`. */
  const [honeypot, setHoneypot] = useState('');

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');

    const parsed = contactFormSchema.safeParse(formData);

    if (!parsed.success) {
      setError(VALIDATION_MESSAGE);
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/contact', {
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
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  }

  if (successMessage) {
    return (
      <div className="space-y-4">
        <Alert type="success" message={successMessage} />
        <Button type="button" onClick={() => setSuccessMessage('')}>
          ارسال پیام دیگر
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
        <Input
          label="نام"
          name="name"
          placeholder="نام خود را وارد کنید"
          value={formData.name || ''}
          onChange={handleChange}
          required
        />
        <Input
          label="ایمیل"
          name="email"
          type="email"
          placeholder="ایمیل شما"
          value={formData.email || ''}
          onChange={handleChange}
          required
        />
      </div>

      <Input
        label="شرکت (اختیاری)"
        name="company"
        placeholder="شرکت خود"
        value={formData.company || ''}
        onChange={handleChange}
      />

      <Input
        label="تلفن (اختیاری)"
        name="phone"
        type="tel"
        placeholder="۰۹۱۲۳۴۵۶۷۸۹"
        value={formData.phone || ''}
        onChange={handleChange}
      />

      <Textarea
        label="پیام"
        name="message"
        placeholder="چگونه می‌توانیم کمک کنیم..."
        value={formData.message || ''}
        onChange={handleChange}
        rows={5}
        required
      />

      {/* Honeypot — off-screen, out of the tab order, hidden from assistive technology. */}
      <div aria-hidden="true" className="absolute h-px w-px overflow-hidden opacity-0">
        <label htmlFor="contact-company-website">وب‌سایت شرکت</label>
        <input
          id="contact-company-website"
          name="companyWebsite"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
        />
      </div>

      {error && <Alert type="error" message={error} />}

      <Button
        type="submit"
        disabled={loading}
        className="w-full sm:w-auto"
      >
        {loading ? 'در حال ارسال...' : 'ارسال پیام'}
      </Button>
    </form>
  );
}
