import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * WP-F — THE AUDIT OUTBOX RELAY DETERMINATION, MADE EXECUTABLE.
 *
 * WHY THIS IS A TEST AND NOT A PARAGRAPH. WP-F asks for one bounded technical determination: can a NON-DRAINING
 * relay be built against the EXISTING `accounting_outbox` schema? The answer is no, and the reason is a fact about
 * the table rather than a preference:
 *
 *   * the model carries exactly nine columns — `id`, `tenant_id`, `book_id`, `audit_id`, `payload`, `attempts`,
 *     `next_at`, `created_at`, `updated_at` — and NONE of them is a delivery state;
 *   * the only mutable columns are `attempts`, `next_at` and `updated_at`, and each already means something else
 *     (`attempts` = attempts made, `next_at` = when to try next, `updated_at` = row touch time);
 *   * therefore "delivered and retained" has nowhere to be recorded, and every candidate encoding is an overload:
 *     a `next_at` sentinel lies to the next reader and is re-interpreted by any backfill; an `attempts` sentinel
 *     destroys the only counter an operator diagnoses failures with; and writing a marker into `payload` corrupts
 *     the audit event body the consumer digests.
 *
 * The Financial context's own relay (`audit-outbox-relay.service.ts`) resolves the same problem by DELETING the row
 * on a `recorded`/`duplicate` verdict. That remedy is explicitly unavailable here: WP-F requires the source row to
 * be RETAINED after delivery, so the Accounting outbox needs a column the schema does not have, and adding one is an
 * Accounting migration this work package is not authorised to write.
 *
 * THE DETERMINATION IS THEREFORE `G8_BLOCKED_EXISTING_SCHEMA_CANNOT_RECORD_RETAINED_DELIVERY`, and this suite keeps
 * the finding from rotting: if a later migration adds a delivery state the first test below fails and the blocker is
 * re-opened deliberately; and if a relay is written that deletes or drains outbox rows, the third fails.
 */
// `__dirname` is `src/modules/accounting/posting`, so the API root is FOUR levels up — this file lives one level
// deeper than the other Accounting guards, and a miscounted `..` is exactly the mistake that makes a path-based
// guard silently vacuous instead of failing loudly.
const API_ROOT = join(__dirname, '..', '..', '..', '..');
const SCHEMA = join(API_ROOT, 'prisma', 'accounting', 'schema.prisma');

/** The nine columns the approved schema declares, in declaration order. */
const DECLARED_COLUMNS = [
  'id',
  'tenantId',
  'bookId',
  'auditId',
  'payload',
  'attempts',
  'nextAt',
  'createdAt',
  'updatedAt',
] as const;

/** Field names that WOULD be a delivery state. None may exist while the blocker stands. */
const DELIVERY_STATE_FIELDS = [
  'deliveredAt',
  'delivered_at',
  'deliveredBy',
  'deliveryState',
  'status',
  'claimedAt',
  'leaseUntil',
  'acknowledgedAt',
] as const;

/** The `model Outbox { ... }` block, verbatim. */
function outboxModel(): string {
  const schema = readFileSync(SCHEMA, 'utf8');
  const start = schema.indexOf('model Outbox {');
  expect(start).toBeGreaterThan(-1);
  const end = schema.indexOf('\n}', start);
  expect(end).toBeGreaterThan(start);
  return schema.slice(start, end + 2);
}

/** Every non-spec `.ts` file under `src/modules/accounting`, with its CODE (comments stripped). */
function accountingFiles(): readonly { readonly path: string; readonly code: string }[] {
  const root = join(API_ROOT, 'src', 'modules', 'accounting');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory()
        ? walk(full)
        : full.endsWith('.ts') && !full.endsWith('.spec.ts')
          ? [full]
          : [];
    });
  return walk(root).map((path) => ({
    path: relative(API_ROOT, path).replace(/\\/g, '/'),
    // Comments removed: this repository's headers NAME the symbols they forbid, and a guard that punished
    // documentation would have to be disabled in exactly the files that explain the rule.
    code: readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, ''),
  }));
}

/** The detector, extracted so the counter-case below can call exactly the predicate the scan uses. */
function detectOutboxMutation(code: string): boolean {
  return [
    /\.outbox\.deleteMany\s*\(/,
    /\.outbox\.delete\s*\(/,
    /\.outbox\.updateMany\s*\(/,
    /\.outbox\.update\s*\(/,
  ].some((pattern) => pattern.test(code));
}

describe('WP-F — `accounting_outbox` cannot record retained delivery, and no relay drains it', () => {
  it('declares exactly the nine approved columns, none of which is a delivery state', () => {
    const model = outboxModel();
    const fields = [...model.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*)\s/gm)].map((match) => match[1]);
    expect(fields).toEqual([...DECLARED_COLUMNS]);
    for (const forbidden of DELIVERY_STATE_FIELDS) {
      expect({ model: 'Outbox', field: forbidden, present: model.includes(forbidden) }).toEqual({
        model: 'Outbox',
        field: forbidden,
        present: false,
      });
    }
  });

  it('keeps the retained-row identity: the unique `(tenant_id, audit_id)` is the only dedup key there is', () => {
    expect(outboxModel()).toContain('@@unique([tenantId, auditId])');
    expect(outboxModel()).toContain('@@map("accounting_outbox")');
  });

  it('contains NO code that deletes, drains or marks an outbox row delivered', () => {
    const files = accountingFiles();
    // A vacuous walk would pass by finding nothing, so the scan proves it looked at the module first.
    expect(files.length).toBeGreaterThanOrEqual(10);
    const offences: string[] = [];
    for (const file of files) {
      if (detectOutboxMutation(file.code)) offences.push(file.path);
    }
    // The detector is exercised on a counter-case, so a passing scan is not a vacuous one.
    expect(detectOutboxMutation('await tx.outbox.deleteMany({ where: {} });')).toBe(true);
    expect(detectOutboxMutation('await tx.outbox.create({ data: { tenantId } });')).toBe(false);
    expect(offences).toEqual([]);
  });

  it('still WRITES the outbox row inside the posting transaction, which is what makes the effect durable', () => {
    const writer = accountingFiles().find((file) =>
      file.path.endsWith('accounting-post-writer.service.ts')
    );
    expect(writer).toBeDefined();
    expect(writer?.code).toContain('createOutboxRow');
  });
});