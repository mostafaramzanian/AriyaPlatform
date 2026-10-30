import {
  COMMERCIAL_DOCUMENT_TYPE_META,
  COMMERCIAL_DOCUMENT_TYPES,
  COMMERCIAL_LIMITS,
  DOCUMENT_NUMBER_PATTERN,
  defaultValidityDays,
  documentNumberPrefix,
  formatDocumentNumber,
  hasConfiguredTax,
  numberingScope,
  pdfFontCandidatePaths,
  sellerProfile,
  unconfiguredSellerFields,
} from './commercial-document.constants';

/**
 * PHASE 8.4 §16 — DOMAIN TESTS: numbering, configuration readers and the honesty switches.
 *
 * THE POINT OF THESE TESTS IS THE *DEFAULTS*, not the happy path. Every reader below decides something
 * a reader of a commercial document will believe (a number, a validity window, a seller's address, the
 * presence of a tax rule), so each one is asserted for the case where configuration is MISSING — the
 * case that a live deployment is most likely to be in.
 */

describe('PHASE 8.4 numbering (§6)', () => {
  it('pads to four digits and keeps growing past 9 999 without reusing a number', () => {
    expect(formatDocumentNumber('CP', 2026, 1)).toBe('CP-2026-0001');
    expect(formatDocumentNumber('CP', 2026, 42)).toBe('CP-2026-0042');
    expect(formatDocumentNumber('PF', 2026, 9999)).toBe('PF-2026-9999');
    expect(formatDocumentNumber('PF', 2026, 10000)).toBe('PF-2026-10000');
  });

  it('round-trips through the pattern a stored number must satisfy', () => {
    for (const sequence of [1, 9, 10, 999, 1000, 12345, 999999]) {
      expect(DOCUMENT_NUMBER_PATTERN.test(formatDocumentNumber('CP', 2026, sequence))).toBe(true);
    }
  });

  it('rejects shapes this system never writes', () => {
    for (const bad of ['CP-26-0001', 'cp-2026-0001', 'CP-2026-', 'CP-2026-001', 'CP2026-0001', 'CP-2026-0001-']) {
      expect(DOCUMENT_NUMBER_PATTERN.test(bad)).toBe(false);
    }
  });

  it('keeps one counter per type per year', () => {
    expect(numberingScope('COMMERCIAL_PROPOSAL', 2026)).toBe('COMMERCIAL_PROPOSAL:2026');
    expect(numberingScope('PRO_FORMA_INVOICE', 2026)).toBe('PRO_FORMA_INVOICE:2026');
    expect(numberingScope('COMMERCIAL_PROPOSAL', 2027)).not.toBe(numberingScope('COMMERCIAL_PROPOSAL', 2026));
    expect(numberingScope('COMMERCIAL_PROPOSAL', 2026)).not.toBe(numberingScope('PRO_FORMA_INVOICE', 2026));
  });

  it('takes the prefix from configuration, upper-cases it, and falls back when it is nonsense', () => {
    expect(documentNumberPrefix('COMMERCIAL_PROPOSAL', {})).toBe('CP');
    expect(documentNumberPrefix('PRO_FORMA_INVOICE', {})).toBe('PF');
    expect(documentNumberPrefix('PRO_FORMA_INVOICE', { COMMERCIAL_DOCUMENT_PRO_FORMA_INVOICE_PREFIX: 'pro' })).toBe(
      'PRO',
    );
    for (const bad of ['', '   ', 'a b', 'x'.repeat(9), 'A-B']) {
      expect(documentNumberPrefix('COMMERCIAL_PROPOSAL', { COMMERCIAL_DOCUMENT_COMMERCIAL_PROPOSAL_PREFIX: bad })).toBe(
        'CP',
      );
    }
  });

  it('bounds the validity window an operator may configure', () => {
    expect(defaultValidityDays({})).toBe(30);
    expect(defaultValidityDays({ COMMERCIAL_DOCUMENT_VALIDITY_DAYS: '7' })).toBe(7);
    expect(defaultValidityDays({ COMMERCIAL_DOCUMENT_VALIDITY_DAYS: '0' })).toBe(COMMERCIAL_LIMITS.minValidityDays);
    expect(defaultValidityDays({ COMMERCIAL_DOCUMENT_VALIDITY_DAYS: '9999' })).toBe(COMMERCIAL_LIMITS.maxValidityDays);
    expect(defaultValidityDays({ COMMERCIAL_DOCUMENT_VALIDITY_DAYS: 'thirty' })).toBe(30);
  });
});

describe('PHASE 8.4 configuration readers (§9, §10)', () => {
  it('invents no seller detail when nothing is configured', () => {
    const profile = sellerProfile({});
    expect(Object.values(profile).every((value) => value === null)).toBe(true);
    expect(unconfiguredSellerFields(profile)).toEqual([
      'address',
      'bankAccount',
      'email',
      'legalName',
      'phone',
      'registrationNumber',
      'taxIdentifier',
    ]);
  });

  it('treats a whitespace-only value as unset, and reports only what is still missing', () => {
    const profile = sellerProfile({
      COMMERCIAL_SELLER_LEGAL_NAME: 'Aria',
      COMMERCIAL_SELLER_ADDRESS: '   ',
      COMMERCIAL_SELLER_EMAIL: 'sales@example.com',
    });
    expect(profile.legalName).toBe('Aria');
    expect(profile.address).toBeNull();
    expect(profile.email).toBe('sales@example.com');
    expect(unconfiguredSellerFields(profile)).not.toContain('legalName');
    expect(unconfiguredSellerFields(profile)).toContain('address');
  });

  it('reports tax as configured only with BOTH a tax line and a non-zero amount', () => {
    expect(hasConfiguredTax('0.00', 0)).toBe(false);
    expect(hasConfiguredTax('0.00', 1)).toBe(false);
    expect(hasConfiguredTax('900.00', 0)).toBe(false);
    expect(hasConfiguredTax('900.00', 1)).toBe(true);
  });

  it('calls NEITHER document type an official tax invoice', () => {
    for (const type of COMMERCIAL_DOCUMENT_TYPES) {
      expect(COMMERCIAL_DOCUMENT_TYPE_META[type].taxInvoice).toBe(false);
    }
  });

  it('resolves the Persian font from configuration first, then from the repository', () => {
    const withOverride = pdfFontCandidatePaths({ COMMERCIAL_PDF_FONT_PATH: 'C:\\fonts\\vazir.woff2' });
    expect(withOverride[0]).toBe('C:\\fonts\\vazir.woff2');
    expect(withOverride.length).toBeGreaterThan(1);

    const defaults = pdfFontCandidatePaths({});
    expect(defaults).toContain(
      '../../node_modules/@fontsource-variable/vazirmatn/files/vazirmatn-arabic-wght-normal.woff2',
    );
  });
});
