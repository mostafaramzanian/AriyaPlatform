import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ProductionBomItemDialog } from '../ProductionBomItemDialog';
import { createProductionBomItem, updateProductionBomItem } from '@/lib/production-api';

jest.mock('@/lib/production-api', () => ({
  ...jest.requireActual('@/lib/production-api'),
  createProductionBomItem: jest.fn(),
  updateProductionBomItem: jest.fn(),
}));

const createMock = createProductionBomItem as jest.MockedFunction<typeof createProductionBomItem>;
const updateMock = updateProductionBomItem as jest.MockedFunction<typeof updateProductionBomItem>;

/**
 * Phase PRODUCTION-BOM + THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md).
 *
 * This dialog had NEITHER dismissal path before the rule was centralised — no Escape, no
 * backdrop — so it is the sharpest case for the two claims worth pinning:
 *
 *  1. Escape and a click on the EMPTY area around the form both close it, and a click
 *     inside the form does not (a mis-click must never throw away a half-typed item).
 *  2. Once the save has been sent, neither path may abandon the request.
 */
function renderDialog({ editing = false }: { editing?: boolean } = {}) {
  const onClose = jest.fn();
  const onSaved = jest.fn();
  render(
    <ProductionBomItemDialog
      bomId="bom-1"
      item={
        editing
          ? {
              id: 'item-1',
              bomId: 'bom-1',
              projectRef: 'proj-100',
              productTreeRef: 'tree-10',
              partName: 'قطعهٔ یک',
              industryPartName: null,
              standardPartCode: null,
              partType: 'STRUCTURAL',
              specifications: null,
              manufacturer: null,
              material: 'فولاد',
              measurementUnit: 'عدد',
              drawingConsumptionCoefficient: 1,
              spareConsumptionCoefficient: 0,
              suggestedSupplier: null,
              suggestedSupplierPrice: null,
              controlPlan: null,
              notes: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            }
          : null
      }
      onClose={onClose}
      onSaved={onSaved}
    />
  );
  return { onClose, onSaved };
}

const DIALOG = 'production-item-dialog';

/** The five REQUIRED fields, filled so the form can actually be submitted. */
async function fillRequired(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('نام قطعه *'), 'قطعهٔ نیمهساخته');
  await user.type(screen.getByLabelText('جنس قطعه *'), 'فولاد');
  await user.type(screen.getByLabelText(/واحد اندازه/), 'عدد');
  await user.type(screen.getByLabelText(/ضریب مصرف \(در نقشه\)/), '1');
  await user.type(screen.getByLabelText(/ضریب مصرف \(یدکی\/تست\)/), '0');
}

describe('ProductionBomItemDialog — platform dismissal rule', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('closes on Escape, and never on a click inside the form', async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    await fillRequired(user);
    await user.click(screen.getByLabelText('نام قطعه *'));
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a click on the empty area around the form', () => {
    const { onClose } = renderDialog();

    // `fireEvent` dispatches ON the overlay itself — the empty area, not the form.
    fireEvent.click(screen.getByTestId(DIALOG));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('keeps the dialog (and the request) put while the save is in flight', async () => {
    const user = userEvent.setup();
    let resolveCreate: (() => void) | undefined;
    createMock.mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof createProductionBomItem>>>((resolve) => {
          resolveCreate = () => resolve({} as Awaited<ReturnType<typeof createProductionBomItem>>);
        })
    );

    const { onClose, onSaved } = renderDialog();

    await fillRequired(user);
    await user.click(screen.getByTestId('production-item-dialog-save'));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));

    await user.keyboard('{Escape}');
    fireEvent.click(screen.getByTestId(DIALOG));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId(DIALOG)).toBeInTheDocument();
    expect(createMock).toHaveBeenCalledTimes(1);

    resolveCreate?.();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(updateMock).not.toHaveBeenCalled();
  });
});
