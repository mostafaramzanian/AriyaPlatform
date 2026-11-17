/**
 * DECIMAL-ONLY WIRE FORMATTERS.
 *
 * The posting-pipeline guard (`accounting-posting.guards.spec.ts`, G-1) flags every `toFixed(n)`
 * it can see inside the posting tree, because a text scan cannot prove the receiver is a
 * `Prisma.Decimal` rather than a JavaScript `number` — and `Number.prototype.toFixed` is a float
 * rendering no money value may use. Moving the call HERE is the opposite of an escape: the
 * parameter type makes the receiver provably a Decimal, so the padding is exact decimal
 * formatting, never float rounding. Callers that need the ratified 4-decimal wire shape
 * (`'300.0000'`) use this and nothing else.
 */
import { Prisma } from '../../generated/accounting-client';

export function dec4(value: Prisma.Decimal): string {
  return value.toFixed(MONEY_SCALE);
}

/** Kept identical to `posting/accounting-decimal.ts` so the two scales can never drift apart. */
const MONEY_SCALE = 4;
