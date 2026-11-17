import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

import {
  toCommercePurchaseRead,
  type CommercePurchaseReadSource,
} from './accounting-commerce-read.bridge';
import type { CommerceReceiptLineFact } from '../../modules/commerce/integration/purchase-read.facade';

/**
 * OD-03 — the seam is measured on both halves of the claim, the same way WP-G measured its bridge.
 *
 * FIRST HALF, BEHAVIOUR: the port answers with FOUR facts and a `null` that the consumer reads as
 * "unknown". That is checked field by field — including that Commerce's other facts (document
 * number, supplier, unit, currency) do NOT reach the ledger — because a bridge that forwarded the
 * source's object would pass a looser assertion and still widen the ledger's vocabulary the next
 * time Commerce added a column.
 *
 * SECOND HALF, STATIC: the coupling that made `architecture-boundaries.spec.ts` red must not come
 * back by another name. Nothing under `modules/accounting/**` may name `/commerce/`; the facade
 * import must exist in exactly ONE directory, and that directory must be neither context; and the
 * bridge's CODE must name no Commerce persistence, because a bridge that could reach `commerce_db`
 * would be the second writer the ledger's rules forbid.
 */

const src = join(__dirname, '..', '..');

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(target);
    return entry.name.endsWith('.ts') ? [target] : [];
  });
}

/** A path relative to `src`, with forward slashes — the spelling the assertions below state. */
const scope = (file: string): string => relative(src, file).split('\\').join('/');

/** Every module specifier in a file's imports, as written. */
function specifiersOf(text: string): string[] {
  return [...text.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
}

const READ = (file: string): string => readFileSync(file, 'utf8');

const FACT: CommerceReceiptLineFact = {
  receiptId: 'receipt-1',
  receiptLineId: 'line-1',
  receivedAt: '2026-11-17T10:00:00.000Z',
  quantity: '12.5',
  purchaseLineId: 'po-line-1',
  purchaseDocumentId: 'po-1',
  documentNumber: 'PO-1001',
  supplierId: 'supplier-1',
  itemReference: 'SKU-9',
  unit: 'kg',
  unitPrice: '4.20',
  currency: 'IRR',
};

describe('accounting-commerce-read bridge (OD-03)', () => {
  it('asks the source with the tenant FIRST and answers with only the four ledger facts', async () => {
    const calls: Array<[string, string]> = [];
    const source: CommercePurchaseReadSource = {
      receiptLineFact: async (tenantId, receiptLineId) => {
        calls.push([tenantId, receiptLineId]);
        return FACT;
      },
    };

    const port = toCommercePurchaseRead(source);
    const fact = await port.receiptLineFact('tenant-1', 'line-1');

    expect(calls).toEqual([['tenant-1', 'line-1']]);
    expect(fact).toEqual({
      quantity: '12.5',
      purchaseLineId: 'po-line-1',
      purchaseDocumentId: 'po-1',
      unitPrice: '4.20',
    });
    // The narrowing is the point: the source's other facts must NOT cross the seam.
    expect(Object.keys(fact ?? {}).sort()).toEqual([
      'purchaseDocumentId',
      'purchaseLineId',
      'quantity',
      'unitPrice',
    ]);
  });

  it('passes "unknown reference" through as null — the consumer fails closed, never invents a price', async () => {
    const port = toCommercePurchaseRead({ receiptLineFact: async () => null });

    expect(await port.receiptLineFact('tenant-1', 'foreign-line')).toBeNull();
  });

  it('does not swallow a source failure: an outage is an exception, not a null', async () => {
    const port = toCommercePurchaseRead({
      receiptLineFact: async () => {
        throw new Error('commerce_db unreachable');
      },
    });

    await expect(port.receiptLineFact('tenant-1', 'line-1')).rejects.toThrow(
      'commerce_db unreachable'
    );
  });

  it('keeps the seam in ONE directory: nothing else outside Commerce imports the facade', () => {
    const importers = filesUnder(src)
      .filter((file) => !file.endsWith('.spec.ts'))
      .filter((file) => !scope(file).startsWith('modules/commerce/'))
      .filter((file) =>
        specifiersOf(READ(file)).some((specifier) =>
          specifier.endsWith('commerce/integration/purchase-read.facade')
        )
      )
      .map(scope)
      .sort();

    expect(importers).toEqual([
      'bridges/accounting-commerce-read/accounting-commerce-read.bridge.ts',
      'bridges/accounting-commerce-read/accounting-commerce-read.module.ts',
    ]);
  });

  it('leaves no commerce import under modules/accounting — the OD-03 violation stays closed', () => {
    const violations = filesUnder(join(src, 'modules', 'accounting'))
      .filter((file) => !file.endsWith('.spec.ts'))
      .flatMap((file) =>
        specifiersOf(READ(file))
          .filter((specifier) => specifier.includes('/commerce/'))
          .map((specifier) => `${scope(file)}: ${specifier}`)
      );

    expect(violations).toEqual([]);
  });

  it('names no commerce persistence in the bridge CODE — only the one read method', () => {
    const code = READ(join(__dirname, 'accounting-commerce-read.bridge.ts'))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');

    for (const forbidden of [
      'generated/commerce-client',
      'CommercePrismaService',
      'commerce-prisma',
      'commerce.module',
      '$queryRaw',
      '$transaction',
    ]) {
      expect({ forbidden, present: code.includes(forbidden) }).toEqual({
        forbidden,
        present: false,
      });
    }
    expect(specifiersOf(code)).toEqual([
      '../../modules/accounting/integration/accounting-commerce-read.port',
      '../../modules/commerce/integration/purchase-read.facade',
    ]);
  });

  it('declares the port in the CONSUMER and keeps the service one path for its importers', () => {
    const port = READ(
      join(src, 'modules', 'accounting', 'integration', 'accounting-commerce-read.port.ts')
    );
    const service = READ(
      join(src, 'modules', 'accounting', 'integration', 'accounting-integration-inbox.service.ts')
    );

    expect(port).toContain("export const COMMERCE_PURCHASE_READ = 'COMMERCE_PURCHASE_READ'");
    expect(port).toContain('export interface CommercePurchaseRead {');
    expect(service).toContain('export { COMMERCE_PURCHASE_READ };');
    expect(service).toContain('export type { CommercePurchaseRead };');
  });
});
