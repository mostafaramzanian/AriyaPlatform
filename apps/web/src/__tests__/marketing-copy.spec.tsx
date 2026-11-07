/**
 * The public pages' copy, read back from the DOM.
 *
 * A source grep proves what was WRITTEN; this proves what RENDERS. The three pages
 * here are the ones whose copy was rewritten in the rebrand, and each states the new
 * identity in a different place — `/about` in a hero title, `/contact` in its
 * metadata description, `/resources` in a card body — so the cases assert on the
 * surface the words actually reach instead of on one shared string.
 *
 * The layout chain (`PublicLayout` → Header/Footer) is mocked. That is deliberate:
 * this describes the pages, and a failure here should mean "this page's words are
 * wrong", never "the header moved".
 *
 * FALSIFICATION. The `OLD` assertions fail if any of the previous identity survives
 * in either the body or the metadata; the `NEW_BAD` assertions fail if `کسب‌وکار`
 * renders with a plain space or with its letters joined, which looks identical in a
 * source diff and wrong on screen.
 */
import { render } from '@testing-library/react';

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    refresh: jest.fn(),
    prefetch: jest.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/components/common/PublicLayout', () => ({
  PublicLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

jest.mock('@/components/forms/ContactForm', () => ({
  ContactForm: () => <form aria-label="contact" />,
}));

// `require` rather than `import`: these are App Router modules whose default export is
// the page and whose `metadata` is a separate named export, and the table below needs
// both together.
const AboutModule = require('@/app/(marketing)/about/page');
const ContactModule = require('@/app/(marketing)/contact/page');
const ResourcesModule = require('@/app/(marketing)/resources/page');

const OLD = ['آریا سیستم', 'پلتفرم هوش سازمانی', 'سامانه هوش سازمانی'];
const NEW_GOOD = /کسب\u200cوکار/g;
const NEW_BAD = /کسب[\s\u200b]*وکار/g;
const PAGES = [
  {
    name: 'about',
    module: AboutModule,
    domCopy: /یکپارچگی کسب\u200cوکار/,
    metaCopy: /پلتفرم یکپارچه کسب\u200cوکار/,
  },
  {
    name: 'contact',
    module: ContactModule,
    // The descriptor on /contact lives in the page metadata, not in the body copy.
    domCopy: null,
    metaCopy: /پلتفرم یکپارچه کسب\u200cوکار/,
  },
  {
    name: 'resources',
    module: ResourcesModule,
    domCopy: /استقرار پلتفرم در سازمان/,
    metaCopy: null,
  },
];

describe('public pages after the rebrand', () => {
  it.each(PAGES)('$name', ({ module, domCopy, metaCopy }) => {
    const { container } = render(<module.default />);
    const text = container.textContent ?? '';
    for (const old of OLD) expect(text).not.toContain(old);
    expect(text.match(NEW_BAD) ?? []).toHaveLength(0);
    if (domCopy) expect(text).toMatch(domCopy);
    else expect(text.match(NEW_GOOD) ?? []).toHaveLength(0);

    const metadata = module.metadata;
    const metaText = `${metadata?.title ?? ''} ${metadata?.description ?? ''}`;
    expect(metaText.trim().length).toBeGreaterThan(0);
    for (const old of OLD) expect(metaText).not.toContain(old);
    expect(metaText.match(NEW_BAD) ?? []).toHaveLength(0);
    if (metaCopy) expect(metaText).toMatch(metaCopy);
  });
});
