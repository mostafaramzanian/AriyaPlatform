/**
 * The three posting dialogs of the stock screen — receipt, issue and adjustment.
 *
 * MOVED HERE VERBATIM from InventoryStockView.tsx when that screen was re-cut to the new
 * Stitch design: the dialogs are the one part of the screen the redesign did NOT touch, and
 * rewriting them by hand risked losing a rule (the per-opening idempotency key, the tracking
 * requirements, the double-submit guard) that the unit tests and the browser harness both
 * pin. Their markup, testids and behaviour are byte-for-byte what they were.
 *
 * ONE FORM SHAPE, THREE ACTS: the fields that differ are exactly the ones the API requires
 * per kind, and kind selects the call — there is no field a caller could use to lie about
 * what kind of movement was posted.
 */

import * as React from 'react';

import { CoreSelect } from '@/components/core/CoreSelect';
import { Button } from '@/components/ui/button';
import {
  INVENTORY_ADJUSTMENT_REASONS,
  createAdjustment,
  createIssue,
  postReceipt,
  type InventoryAdjustmentReason,
  type InventoryItem
} from '@/lib/inventory-api';
import { inventoryAdjustmentReasonLabel } from '@/lib/inventory-labels';
import {
  InventoryDialog,
  InventoryField,
  INVENTORY_INPUT_CLASS,
  ItemPicker,
  LocationPicker,
  WarehousePicker,
  unitsForItem,
  useInventoryLookups,
  useWarehouseLocations
} from './inventory-shared';

/** Which posting the dialog is collecting. */
export type PostingKind = 'receipt' | 'issue' | 'adjustment';
export function PostingDialog({
  kind,
  lookups,
  onClose,
  onDone
}: {
  kind: PostingKind;
  lookups: ReturnType<typeof useInventoryLookups>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [itemId, setItemId] = React.useState('');
  const [warehouseId, setWarehouseId] = React.useState('');
  const [locationId, setLocationId] = React.useState('');
  const [quantity, setQuantity] = React.useState('');
  const [unit, setUnit] = React.useState('');
  const [issuedTo, setIssuedTo] = React.useState('');
  const [reason, setReason] = React.useState<InventoryAdjustmentReason>('CORRECTION');
  const [note, setNote] = React.useState('');
  const [lotNumber, setLotNumber] = React.useState('');
  const [serialNumber, setSerialNumber] = React.useState('');
  const [expiryDate, setExpiryDate] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  /** The idempotency key for manual receipts: minted ONCE per dialog opening —
   * a retried submit within this dialog posts the SAME key, never a new one. */
  const [receiptSourceId] = React.useState(() => crypto.randomUUID());

  const { locations } = useWarehouseLocations(warehouseId || null);

  const item: InventoryItem | undefined = lookups.itemsById.get(itemId);
  const unitOptions = unitsForItem(item);
  const tracking = item?.trackingMode ?? 'NONE';

  const titles: Record<PostingKind, string> = {
    receipt: 'ثبت ورود کالا',
    issue: 'ثبت خروج کالا',
    adjustment: 'تعدیل موجودی'
};

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!itemId || !warehouseId || !unit || !quantity.trim()) {
      setError('کالا، انبار، مقدار و واحد الزامی است.');
      return;
    }
    if (kind !== 'adjustment' && (!Number.isFinite(qty) || qty <= 0)) {
      setError('مقدار باید عددی مثبت باشد.');
      return;
    }
    if (kind === 'adjustment' && (!Number.isFinite(qty) || qty === 0)) {
      setError('مقدار تعدیل باید عددی غیر‌صفر باشد (مثبت: افزایش، منفی: کاهش).');
      return;
    }
    if (kind === 'issue' && !issuedTo.trim()) {
      setError('تحویل‌گیرنده الزامی است.');
      return;
    }
    if (tracking === 'LOT' && !lotNumber.trim()) {
      setError('این کالا ردیابی بچ دارد؛ شماره لات الزامی است.');
      return;
    }
    if (tracking === 'SERIAL' && !serialNumber.trim()) {
      setError('این کالا ردیابی سریال دارد؛ شماره سریال الزامی است.');
      return;
    }
    setPending(true);
    setError(null);
    const trackingFields = {
      ...(lotNumber.trim() ? { lotNumber: lotNumber.trim() } : {}),
      ...(serialNumber.trim() ? { serialNumber: serialNumber.trim() } : {}),
      ...(expiryDate ? { expiryDate } : {})
};
    try {
      if (kind === 'receipt') {
        await postReceipt({
          itemId,
          warehouseId,
          locationId: locationId || undefined,
          quantity: qty,
          unit,
          sourceType: 'manual.receipt',
          sourceId: receiptSourceId,
          note: note.trim() || undefined,
          ...trackingFields
});
        onDone(`ورود ${quantity} ${unit} ثبت شد — یک ردیف به دفتر گردش اضافه شد.`);
      } else if (kind === 'issue') {
        await createIssue({
          itemId,
          warehouseId,
          locationId: locationId || undefined,
          quantity: qty,
          unit,
          issuedTo: issuedTo.trim(),
          note: note.trim() || undefined,
          ...trackingFields
});
        onDone(`خروج ${quantity} ${unit} برای «${issuedTo.trim()}» ثبت شد.`);
      } else {
        await createAdjustment({
          itemId,
          warehouseId,
          locationId: locationId || undefined,
          quantity: qty,
          unit,
          reason,
          note: note.trim() || undefined,
          ...trackingFields
});
        onDone(`تعدیل ${inventoryAdjustmentReasonLabel(reason)} (${quantity} ${unit}) ثبت شد.`);
      }
    } catch (err) {
      // 409 from the idempotency guard or the availability guard is a fact —
      // surfaced verbatim, never a pretend success.
      setError(err instanceof Error ? err.message : 'ثبت ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  return (
    <InventoryDialog
      open
      title={titles[kind]}
      onClose={onClose}
      pending={pending}
      testId={`inventory-posting-${kind}`}
      footer={
        <>
          <Button type="button" onClick={onClose} disabled={pending} className="border border-border bg-background text-foreground hover:bg-secondary">
            انصراف
          </Button>
          <Button type="submit" form={`inventory-posting-form-${kind}`} disabled={pending} aria-busy={pending} className="bg-primary text-primary-foreground" data-testid="inventory-posting-submit">
            {pending ? 'در حال ثبت…' : 'ثبت'}
          </Button>
        </>
      }
    >
      <form id={`inventory-posting-form-${kind}`} onSubmit={submit}>
        <InventoryField label="کالا" htmlFor="post-item" required>
          <ItemPicker id="post-item" testId="inventory-posting-item" value={itemId} onChange={(v) => { setItemId(v); setUnit(''); }} items={lookups.items} stockedOnly disabled={pending} />
        </InventoryField>
        <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
          <InventoryField label="انبار" htmlFor="post-wh" required>
            <WarehousePicker id="post-wh" testId="inventory-posting-wh" value={warehouseId} onChange={(v) => { setWarehouseId(v); setLocationId(''); }} warehouses={lookups.warehouses} disabled={pending} />
          </InventoryField>
          <InventoryField label="محل نگهداری" htmlFor="post-loc" hint="در صورت تعریف محل در انبار.">
            <LocationPicker id="post-loc" value={locationId} onChange={setLocationId} locations={locations} disabled={pending || !warehouseId} />
          </InventoryField>
        </div>
        <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
          <InventoryField label={kind === 'adjustment' ? 'مقدار (علامت‌دار)' : 'مقدار'} htmlFor="post-qty" required>
            <input
              id="post-qty"
              type="number"
              inputMode="decimal"
              step="any"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-posting-qty"
              dir="ltr"
              required
            />
          </InventoryField>
          <InventoryField label="واحد" htmlFor="post-unit" required hint={item ? `واحد پایه: ${item.baseUnit}` : 'ابتدا کالا را انتخاب کنید.'}>
            <CoreSelect
              id="post-unit"
              testId="inventory-posting-unit"
              value={unit}
              onChange={setUnit}
              disabled={!item}
              options={[{ value: '', label: 'انتخاب واحد…' }, ...unitOptions]}
            />
          </InventoryField>
        </div>
        {kind === 'issue' && (
          <InventoryField label="تحویل‌گیرنده" htmlFor="post-issuedto" required>
            <input id="post-issuedto" value={issuedTo} onChange={(e) => setIssuedTo(e.target.value)} className={INVENTORY_INPUT_CLASS} data-testid="inventory-posting-issuedto" maxLength={128} placeholder="نام شخص یا واحد سازمانی" />
          </InventoryField>
        )}
        {kind === 'adjustment' && (
          <InventoryField label="علت تعدیل" htmlFor="post-reason" required>
            <CoreSelect
              id="post-reason"
              value={reason}
              onChange={(v) => setReason(v as InventoryAdjustmentReason)}
              options={INVENTORY_ADJUSTMENT_REASONS.map((r) => ({ value: r, label: inventoryAdjustmentReasonLabel(r) }))}
            />
          </InventoryField>
        )}
        {(tracking !== 'NONE' || item?.expiryTracked) && (
          <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
            {tracking === 'LOT' && (
              <InventoryField label="شماره لات" htmlFor="post-lot" required>
                <input id="post-lot" value={lotNumber} onChange={(e) => setLotNumber(e.target.value)} className={INVENTORY_INPUT_CLASS} dir="ltr" maxLength={64} />
              </InventoryField>
            )}
            {tracking === 'SERIAL' && (
              <InventoryField label="شماره سریال" htmlFor="post-serial" required hint="گردش سریال دقیقاً به مقدار ۱ باید باشد.">
                <input id="post-serial" value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} className={INVENTORY_INPUT_CLASS} dir="ltr" maxLength={128} />
              </InventoryField>
            )}
            {item?.expiryTracked && kind === 'receipt' && (
              <InventoryField label="تاریخ انقضا" htmlFor="post-expiry" required>
                <input id="post-expiry" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} className={INVENTORY_INPUT_CLASS} dir="ltr" />
              </InventoryField>
            )}
          </div>
        )}
        <InventoryField label="یادداشت" htmlFor="post-note">
          <input id="post-note" value={note} onChange={(e) => setNote(e.target.value)} className={INVENTORY_INPUT_CLASS} maxLength={500} />
        </InventoryField>
        {kind === 'receipt' && (
          <p className="mb-3 rounded-xl border border-border bg-secondary/40 px-3 py-2 text-[11px] text-muted-foreground">
            کلید یکتای این ثبت: <span dir="ltr" className="font-mono">{receiptSourceId.slice(0, 13)}…</span> — ارسال دوباره در همین پنجره به‌جای ایجاد ردیف دوم، توسط سرور به‌عنوان تکراری رد می‌شود.
          </p>
        )}
        {error && (
          <p className="mt-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert" data-testid="inventory-posting-error">
            {error}
          </p>
        )}
      </form>
    </InventoryDialog>
  );
}
