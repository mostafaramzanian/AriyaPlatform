import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommerceQuotationsSection } from '../purchase/CommerceQuotationsSection';
import {
  createCommerceQuotation,
  decideCommerceQuotation,
  fetchCommerceQuotationAttachmentUrl,
  uploadCommerceQuotationAttachment,
  type CommerceQuotationsRead,
} from '@/lib/commerce-api';
import type { SectionState } from '../purchase/section-state';
import { priceQuotation, quotationsRead } from './commerce-fixtures';

jest.mock('@/lib/commerce-api', () => ({
  ...jest.requireActual('@/lib/commerce-api'),
  createCommerceQuotation: jest.fn(),
  decideCommerceQuotation: jest.fn(),
  uploadCommerceQuotationAttachment: jest.fn(),
  fetchCommerceQuotationAttachmentUrl: jest.fn(),
}));

const createMock = createCommerceQuotation as jest.MockedFunction<typeof createCommerceQuotation>;
const decideMock = decideCommerceQuotation as jest.MockedFunction<typeof decideCommerceQuotation>;
const uploadMock = uploadCommerceQuotationAttachment as jest.MockedFunction<
  typeof uploadCommerceQuotationAttachment
>;
const fetchAttachmentMock = fetchCommerceQuotationAttachmentUrl as jest.MockedFunction<
  typeof fetchCommerceQuotationAttachmentUrl
>;

function ready(data: CommerceQuotationsRead): SectionState<CommerceQuotationsRead> {
  return { status: 'ready', data, error: null };
}

const PROPS = {
  documentId: 'doc-1',
  canManage: true,
  // The session user; the pending fixture's recorder is `u-actor`, so the default
  // tests exercise the decision path a NON-recorder takes.
  currentUserId: 'u-decider',
  onRetry: jest.fn(),
  onMutated: jest.fn(),
};

/**
 * PHASE GAP-6: the quotations section — the two writes (record a version, decide
 * the pending one) and the honest states around them: no form while a PENDING
 * quotation exists, no writes on a CLOSED document, the two mutually exclusive
 * entry modes, and a RETURN that cannot leave without its reason.
 */
describe('CommerceQuotationsSection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    createMock.mockResolvedValue(priceQuotation());
    decideMock.mockResolvedValue(priceQuotation({ status: 'CONFIRMED' }));
    uploadMock.mockResolvedValue(
      priceQuotation({ hasAttachment: true, attachmentDownloadable: true })
    );
    fetchAttachmentMock.mockResolvedValue({
      url: 'https://signed.example/scan.png?sig=abc',
      fileName: 'scan.png',
    });
  });

  it('renders the section error without any form', () => {
    render(
      <CommerceQuotationsSection
        {...PROPS}
        state={{ status: 'error', data: null, error: 'بار‌گذاری ناموفق' }}
      />
    );

    expect(screen.getByText('بار‌گذاری ناموفق')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-quotation-create-submit')).not.toBeInTheDocument();
  });

  it('shows the empty state and, for a viewer without the grant, no create form', () => {
    render(
      <CommerceQuotationsSection
        {...PROPS}
        canManage={false}
        state={ready(quotationsRead({ items: [] }))}
      />
    );

    expect(screen.getByTestId('commerce-quotations-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-quotation-create-submit')).not.toBeInTheDocument();
  });

  it('refuses new quotations on a CLOSED document — the closed notice, no form', () => {
    render(
      <CommerceQuotationsSection
        {...PROPS}
        state={ready(
          quotationsRead({
            document: { id: 'doc-1', status: 'CLOSED' },
            items: [
              priceQuotation({ status: 'CONFIRMED', decidedByUserId: 'u-1', decidedAt: '2026-10-03T00:00:00.000Z' }),
            ],
          })
        )}
      />
    );

    expect(screen.getByTestId('commerce-quotations-closed')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-quotation-create-submit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('commerce-quotation-confirm-quotation-1')).not.toBeInTheDocument();
  });

  it('offers the decision pair — not the create form — while a PENDING quotation exists', () => {
    render(<CommerceQuotationsSection {...PROPS} state={ready(quotationsRead())} />);

    expect(screen.getByTestId('commerce-quotation-confirm-quotation-1')).toBeInTheDocument();
    expect(screen.getByTestId('commerce-quotation-return-quotation-1')).toBeInTheDocument();
    expect(screen.queryByTestId('commerce-quotation-create-submit')).not.toBeInTheDocument();
  });

  it('renders the cash/non-cash routing badge from the confirmed total projection', () => {
    const { unmount } = render(
      <CommerceQuotationsSection
        {...PROPS}
        state={ready(
          quotationsRead({
            paymentRouting: {
              basis: 'confirmedQuotationTotal',
              cashMaxAmount: '30000000.0000',
              classification: 'CASH',
              sourceQuotationId: 'quotation-1',
            },
          })
        )}
      />
    );

    const routing = screen.getByTestId('commerce-quotation-routing');
    expect(routing).toHaveTextContent('نقدی');
    // The ceiling renders through `decimalDisplayLabel` — Persian digits and the
    // Persian thousands separator, exactly what the badge shows a reader.
    expect(routing).toHaveTextContent('۳۰٬۰۰۰٬۰۰۰');
    // No badge for a document without a confirmed total — a FRESH render, so the
    // first document's badge cannot satisfy (or poison) the negative assertion.
    unmount();
    render(<CommerceQuotationsSection {...PROPS} state={ready(quotationsRead())} />);
    expect(screen.queryByTestId('commerce-quotation-routing')).not.toBeInTheDocument();
  });

  it('hides the decision pair from the quotation’s own recorder and says why', () => {
    // The pending fixture's recorder is `u-actor` — the server refuses that decision
    // with QUOTATION_SELF_DECISION, so the control must not even be offered.
    render(
      <CommerceQuotationsSection {...PROPS} currentUserId="u-actor" state={ready(quotationsRead())} />
    );

    expect(screen.getByTestId('commerce-quotation-self-note')).toBeInTheDocument();
    expect(
      screen.queryByTestId('commerce-quotation-confirm-quotation-1')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('commerce-quotation-return-quotation-1')
    ).not.toBeInTheDocument();
  });

  it('CONFIRMs through the dialog and refetches', async () => {
    const user = userEvent.setup();
    const onMutated = jest.fn();
    render(<CommerceQuotationsSection {...PROPS} onMutated={onMutated} state={ready(quotationsRead())} />);

    await user.click(screen.getByTestId('commerce-quotation-confirm-quotation-1'));
    await user.click(screen.getByTestId('commerce-quotation-decide-dialog-confirm'));

    await waitFor(() =>
      expect(decideMock).toHaveBeenCalledWith('quotation-1', { decision: 'CONFIRM' })
    );
    expect(onMutated).toHaveBeenCalled();
    expect(await screen.findByTestId('commerce-quotations-message')).toBeInTheDocument();
  });

  it('does not RETURN without a reason — and sends the trimmed reason when given', async () => {
    const user = userEvent.setup();
    render(<CommerceQuotationsSection {...PROPS} state={ready(quotationsRead())} />);

    await user.click(screen.getByTestId('commerce-quotation-return-quotation-1'));
    await user.click(screen.getByTestId('commerce-quotation-decide-dialog-confirm'));
    expect(decideMock).not.toHaveBeenCalled();
    expect(await screen.findByTestId('commerce-quotations-error')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/دلیل/), ' مدل سنسور اشتباه است ');
    await user.click(screen.getByTestId('commerce-quotation-decide-dialog-confirm'));

    await waitFor(() =>
      expect(decideMock).toHaveBeenCalledWith('quotation-1', {
        decision: 'RETURN',
        comment: 'مدل سنسور اشتباه است',
      })
    );
  });

  it('records an itemised version — lines only, totals derived by the server', async () => {
    const user = userEvent.setup();
    const onMutated = jest.fn();
    render(
      <CommerceQuotationsSection
        {...PROPS}
        onMutated={onMutated}
        state={ready(quotationsRead({ items: [priceQuotation({ status: 'CONFIRMED' })] }))}
      />
    );

    await user.click(screen.getByTestId('commerce-quotation-add-line'));
    await user.type(screen.getByLabelText('شرح ردیف'), 'پلیت');
    await user.type(screen.getByLabelText('تعداد'), '2');
    await user.type(screen.getByLabelText('قیمت واحد'), '50000');
    await user.click(screen.getByTestId('commerce-quotation-create-submit'));

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith({
        purchaseDocumentId: 'doc-1',
        lines: [{ description: 'پلیت', quantity: 2, unitPrice: 50000 }],
      })
    );
    expect(onMutated).toHaveBeenCalled();
  });

  it('records the scan-only stated total when there are no line rows', async () => {
    const user = userEvent.setup();
    render(
      <CommerceQuotationsSection
        {...PROPS}
        state={ready(quotationsRead({ items: [priceQuotation({ status: 'CONFIRMED' })] }))}
      />
    );

    await user.type(screen.getByLabelText(/جمع کل فاکتور/), '8000000');
    await user.click(screen.getByTestId('commerce-quotation-create-submit'));

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith({
        purchaseDocumentId: 'doc-1',
        totalAmount: 8000000,
      })
    );
  });

  it('renders every version with its status label, reason and itemised lines', () => {
    render(
      <CommerceQuotationsSection
        {...PROPS}
        state={ready(
          quotationsRead({
            items: [
              priceQuotation(),
              priceQuotation({
                id: 'quotation-2',
                version: 2,
                status: 'RETURNED',
                decisionComment: 'مدل سنسور اشتباه است',
                decidedByUserId: 'u-1',
                decidedAt: '2026-10-04T00:00:00.000Z',
                // Distinct line ids so the row-scoped queries address ONE element.
                lines: [
                  {
                    id: 'quotation-line-9',
                    lineNumber: 1,
                    description: 'پلیت',
                    quantity: '1.0000',
                    unitPrice: '50000.0000',
                    lineTotal: '50000.0000',
                  },
                ],
              }),
            ],
          })
        )}
      />
    );

    expect(screen.getByTestId('commerce-quotation-row-quotation-2')).toHaveTextContent('نسخه 2');
    expect(screen.getByTestId('commerce-quotation-row-quotation-2')).toHaveTextContent('نیازمند اصلاح');
    expect(screen.getByTestId('commerce-quotation-reason-quotation-2')).toHaveTextContent(
      'مدل سنسور اشتباه است'
    );
    expect(screen.getByTestId('commerce-quotation-line-row-quotation-line-1')).toHaveTextContent('سنسور');
  });

  // ---------------------------------------------------------------------------
  // PHASE GAP-6 follow-up 3.3 — the scanned document: upload, secured opening,
  // and the scan-only confirmation gate.
  // ---------------------------------------------------------------------------
  it('uploads the scan to the pending version, exactly one `file` field, and re-reads the trail', async () => {
    const onMutated = jest.fn();
    render(
      <CommerceQuotationsSection
        {...PROPS}
        onMutated={onMutated}
        state={ready(quotationsRead())}
      />
    );

    const input = await screen.findByTestId('commerce-quotation-upload-quotation-1');
    const file = new File(['png-bytes'], 'scan.png', { type: 'image/png' });
    await userEvent.setup().upload(input, file);

    await waitFor(() => expect(uploadMock).toHaveBeenCalledWith('quotation-1', file));
    expect(onMutated).toHaveBeenCalled();
    expect(await screen.findByTestId('commerce-quotations-message')).toHaveTextContent(
      /بار‌گذاری شد/
    );
  });

  it('surfaces a refused upload as the section error, with no mutation signal', async () => {
    const onMutated = jest.fn();
    // The mocked client stands in for ANY server-side refusal (size, MIME allowlist,
    // decided row, lost race) — the MIME-specific refusal itself is pinned by the
    // API unit suite and e2e G6-D; what this test proves is the SECTION's honesty:
    // the refusal reaches the reader, and no refetch signal fires for a write that
    // never happened.
    uploadMock.mockRejectedValue(
      new Error('The MIME type "text/html" is not an allowed attachment type.')
    );
    render(
      <CommerceQuotationsSection
        {...PROPS}
        onMutated={onMutated}
        state={ready(quotationsRead())}
      />
    );

    const input = await screen.findByTestId('commerce-quotation-upload-quotation-1');
    await userEvent
      .setup()
      .upload(input, new File(['x'], 'scan.png', { type: 'image/png' }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByTestId('commerce-quotations-error')).toHaveTextContent(
      /not an allowed attachment type|بار‌گذاری/
    );
    expect(onMutated).not.toHaveBeenCalled();
  });

  it('opens the scan through the signed-url route — the browser receives only a URL', async () => {
    const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
    try {
      render(
        <CommerceQuotationsSection
          {...PROPS}
          state={ready(
            quotationsRead({
              items: [priceQuotation({ hasAttachment: true, attachmentDownloadable: true })],
            })
          )}
        />
      );

      const user = userEvent.setup();
      await user.click(
        await screen.findByTestId('commerce-quotation-open-attachment-quotation-1')
      );

      await waitFor(() => expect(fetchAttachmentMock).toHaveBeenCalledWith('quotation-1'));
      expect(openSpy).toHaveBeenCalledWith(
        'https://signed.example/scan.png?sig=abc',
        '_blank',
        'noopener,noreferrer'
      );
    } finally {
      openSpy.mockRestore();
    }
  });

  it('gates CONFIRM on a scan-only quotation until its scan exists — and says why', () => {
    render(
      <CommerceQuotationsSection
        {...PROPS}
        state={ready(quotationsRead({ items: [priceQuotation({ lines: [] })] }))}
      />
    );

    expect(screen.getByTestId('commerce-quotation-scan-required')).toBeInTheDocument();
    expect(screen.getByTestId('commerce-quotation-confirm-quotation-1')).toBeDisabled();
    // The correction loop is never blocked: RETURN stays available.
    expect(screen.getByTestId('commerce-quotation-return-quotation-1')).not.toBeDisabled();
    // The upload affordance lives on the pending row itself.
    expect(
      screen.getByTestId('commerce-quotation-upload-quotation-1')
    ).toBeInTheDocument();
  });

  it('an ITEMISED quotation confirms without any scan — the gate is about the evidence', () => {
    render(<CommerceQuotationsSection {...PROPS} state={ready(quotationsRead())} />);

    expect(screen.queryByTestId('commerce-quotation-scan-required')).not.toBeInTheDocument();
    expect(screen.getByTestId('commerce-quotation-confirm-quotation-1')).not.toBeDisabled();
  });

});
