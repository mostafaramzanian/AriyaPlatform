import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { AuditService } from '../common/audit.service';
import { calculatePricingEstimate, type EngineVersion } from '../pricing/pricing-engine';
import type { IStorageProvider } from '../storage/i-storage.provider';
import { CommercialDocumentError } from './commercial-document.errors';
import { COMMERCIAL_LIMITS, PRO_FORMA_DISCLAIMER_FA } from './commercial-document.constants';
import type {
  CommercialDocumentRepository,
  CreateDocumentInput,
  DocumentRow,
  NewLineInput,
  SnapshotRow,
} from './commercial-document.repository';
import type { StoredDocumentLine } from './commercial-document.view';
import { STATUS_LABELS_FA } from './commercial-document.view';
import type { PdfRenderRequest, PdfRenderer } from './pdf-renderer.port';
import {
  COMMERCIAL_DOCUMENT_ACTIONS,
  CommercialDocumentService,
  type CommercialDocumentActor,
} from './commercial-document.service';

/**
 * PHASE 8.4 §11/§6/§8: the ORCHESTRATION's tests — the one file that decides what a document becomes.
 *
 * WHY EVERY DEPENDENCY HERE IS A FAKE, AND WHY THAT IS THE POINT. The claims this phase makes are
 * behaviours, not queries: "a storage failure leaves NOTHING issued — not even a number", "an
 * unauthorized caller cannot read another tenant's document", "an issued document cannot be edited,
 * only superseded", "a retry after a lost race does not consume a second number". Every one of those
 * is decided in `commercial-document.service.ts`, and every one of them is tested here with a
 * hand-written repository, a renderer that returns fixed bytes and a storage provider that can be
 * made to fail — so the properties are asserted directly rather than inferred from a database's state.
 *
 * WHAT IS *NOT* MOCKED, DELIBERATELY: the pricing engine and 8.2's snapshot reader. The snapshot the
 * service copies is produced by the REAL `calculatePricingEstimate` and read back by the REAL
 * `reconstructEstimate`, so "the document's amounts are the snapshot's amounts" is asserted against
 * numbers this system actually calculated rather than against literals a test invented.
 *
 * THE FONT IS MOCKED AT THE `node:fs` BOUNDARY, not by pretending. `existsSync` is the only question
 * the service asks about the filesystem, and answering it both ways is what makes the two deployment
 * facts testable: a font was found (issuance proceeds) and no font exists (issuance is refused before
 * a number is allocated).
 */

jest.mock('node:fs', () => ({
  ...(jest.requireActual('node:fs') as Record<string, unknown>),
  existsSync: jest.fn(),
}));

const fontLookup = existsSync as unknown as jest.Mock;

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const DOCUMENT_ID = 'doc-1';
const ESTIMATE_ID = 'estimate-1';

/** A fixed "now": noon UTC, so a 30-day window ends at a date this spec can name exactly. */
const NOW = new Date('2030-01-10T12:00:00.000Z');
const VALID_UNTIL = new Date('2030-02-09T00:00:00.000Z');

const STAFF: CommercialDocumentActor = {
  tenantId: TENANT,
  platformAdmin: false,
  actorId: 'user-1',
  actorType: 'STAFF',
};
const PLATFORM_ADMIN: CommercialDocumentActor = { ...STAFF, actorId: 'root', platformAdmin: true };
const VISITOR: CommercialDocumentActor = {
  tenantId: null,
  platformAdmin: false,
  actorId: null,
  actorType: 'CUSTOMER',
};

// -------------------------------------------------------------------------------------------------
// The snapshot every document is built from: a REAL estimate, stored the way the columns store it
// -------------------------------------------------------------------------------------------------

const engineVersion = (): EngineVersion => ({
  id: 'b7f0a2c1-0000-4000-8000-000000000001',
  catalogCode: 'aria-erp-standard',
  version: 4,
  currencyCode: 'USD',
  currencyScale: 2,
  roundingMode: 'HALF_UP',
  items: [
    {
      refCode: 'core',
      kind: 'BASE_PACKAGE',
      displayName: 'Aria ERP core',
      chargeModel: 'PERPETUAL',
      recurrence: 'NONE',
      quantityBasis: 'PER_LICENSED_USER',
      unitPrice: '100.0000',
      includedUsers: 5,
      minUsers: null,
      maxUsers: null,
      unitLabel: 'per named user',
      requiresRefs: [],
      sortOrder: 0,
    },
    {
      refCode: 'hr',
      kind: 'MODULE',
      displayName: 'Human resources',
      chargeModel: 'SUBSCRIPTION',
      recurrence: 'MONTHLY',
      quantityBasis: 'PER_LICENSED_USER',
      unitPrice: '10.0000',
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      unitLabel: 'per named user / month',
      requiresRefs: ['core'],
      sortOrder: 1,
    },
    {
      refCode: 'implementation',
      kind: 'SERVICE',
      displayName: 'Implementation',
      chargeModel: 'ONE_TIME',
      recurrence: 'NONE',
      quantityBasis: 'FLAT',
      unitPrice: '25000.0000',
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      unitLabel: null,
      requiresRefs: [],
      sortOrder: 2,
    },
  ],
  discounts: [
    {
      code: 'partner',
      displayName: 'Partner discount',
      kind: 'PERCENT',
      value: '0.1250',
      appliesTo: 'RECURRING',
      minUsers: null,
      appliesToRefs: [],
    },
  ],
  taxes: [{ code: 'vat', displayName: 'VAT', rate: '0.090000', appliesTo: 'RECURRING' }],
});

const selection = {
  packageCode: 'core',
  moduleCodes: ['hr'],
  serviceCodes: ['implementation'],
  licensedUsers: 25,
  contractMonths: 18,
};

/** Calculated ONCE, by the real engine, and reused by every fixture below. */
const estimate = calculatePricingEstimate(engineVersion(), selection);

/**
 * The snapshot row exactly as `findEstimate` hands it over: 8.2's reader shape, plus the two facts
 * the copy takes from the ROW (`tenantId` decides the document's owner, `leadReference` is the
 * document's default reference).
 */
const snapshotRow = (over: Partial<SnapshotRow> = {}): SnapshotRow => ({
  id: ESTIMATE_ID,
  source: 'INTERNAL',
  catalogCode: estimate.catalogCode,
  catalogVersion: estimate.catalogVersion,
  catalogVersionId: estimate.catalogVersionId,
  currencyCode: estimate.currencyCode,
  currencyScale: estimate.currencyScale,
  roundingMode: estimate.roundingMode,
  engineVersion: estimate.engineVersion,
  formulaVersion: estimate.formulaVersion,
  input: {
    packageCode: estimate.selection.packageCode,
    moduleCodes: estimate.selection.moduleCodes,
    serviceCodes: estimate.selection.serviceCodes,
    supportCode: estimate.selection.supportCode,
    licensedUsers: estimate.selection.licensedUsers,
    contractMonths: estimate.selection.contractMonths,
    currencyCode: estimate.currencyCode,
  },
  lines: JSON.parse(JSON.stringify(estimate.lines)) as unknown,
  adjustments: JSON.parse(JSON.stringify(estimate.adjustments)) as unknown,
  assumptions: [...estimate.assumptions],
  subtotalAmount: estimate.totals.subtotalAmount,
  discountAmount: estimate.totals.discountTotal,
  taxAmount: estimate.totals.taxTotal,
  oneTimeTotal: estimate.totals.oneTimeTotal,
  recurringMonthlyTotal: estimate.totals.monthlyRecurringTotal,
  recurringAnnualTotal: estimate.totals.annualRecurringTotal,
  firstYearTotal: estimate.totals.firstYearTotal,
  createdAt: new Date('2030-01-01T00:00:00.000Z'),
  tenantId: TENANT,
  leadReference: 'LEAD-77',
  ...over,
});

// -------------------------------------------------------------------------------------------------
// The stored rows, and the fakes the service is assembled from
// -------------------------------------------------------------------------------------------------

/** The document row as the repository decodes it: strings for money, `Date`s for instants. */
const documentRow = (over: Partial<DocumentRow> = {}): DocumentRow => ({
  id: DOCUMENT_ID,
  documentType: 'COMMERCIAL_PROPOSAL',
  status: 'DRAFT',
  documentNumber: null,
  version: 1,
  rootDocumentId: null,
  supersedesDocumentId: null,
  replacedByDocumentId: null,
  tenantId: TENANT,
  estimateId: ESTIMATE_ID,
  catalogCode: estimate.catalogCode,
  catalogVersion: estimate.catalogVersion,
  currencyCode: estimate.currencyCode,
  currencyScale: estimate.currencyScale,
  contractMonths: 18,
  recurrence: 'MONTHLY',
  customerName: 'شرکت نمونه',
  customerCompany: null,
  customerEmail: null,
  customerPhone: null,
  customerAddress: null,
  customerReference: 'LEAD-77',
  notes: null,
  validUntil: VALID_UNTIL,
  issueDate: null,
  issuedAt: null,
  subtotalAmount: estimate.totals.subtotalAmount,
  discountAmount: estimate.totals.discountTotal,
  taxAmount: estimate.totals.taxTotal,
  oneTimeTotal: estimate.totals.oneTimeTotal,
  recurringMonthlyTotal: estimate.totals.monthlyRecurringTotal,
  recurringAnnualTotal: estimate.totals.annualRecurringTotal,
  firstYearTotal: estimate.totals.firstYearTotal,
  pdfObjectKey: null,
  pdfSha256: null,
  pdfBytes: null,
  pdfGeneratedAt: null,
  createdByActorId: STAFF.actorId,
  createdAt: new Date('2030-01-10T08:00:00.000Z'),
  taxLinesApplied: 1,
  ...over,
});

/** The document's lines, projected from the SAME estimate, so the view and the snapshot agree. */
const documentLines = (): StoredDocumentLine[] =>
  estimate.lines.map((line, index) => ({
    lineNumber: index + 1,
    refCode: line.refCode,
    kind: line.kind,
    displayName: line.displayName,
    chargeModel: line.chargeModel,
    bucket: line.bucket,
    recurrence: line.recurrence,
    quantity: String(line.quantity),
    unitPrice: line.unitPrice,
    includedUsers: line.includedUsers,
    unitLabel: line.unitLabel,
    lineTotal: line.lineTotal,
  }));

/** The transaction client the fake repository hands to its work function. Nothing is behind it. */
const TX = {} as never;

const artifactColumns = (artifact: {
  objectKey: string;
  sha256: string;
  bytes: number;
  generatedAt: Date;
}): Partial<DocumentRow> => ({
  pdfObjectKey: artifact.objectKey,
  pdfSha256: artifact.sha256,
  pdfBytes: artifact.bytes,
  pdfGeneratedAt: artifact.generatedAt,
});

interface Harness {
  service: CommercialDocumentService;
  repository: Record<string, jest.Mock>;
  renderer: { version: string; render: jest.Mock };
  storage: { upload: jest.Mock; getUrl: jest.Mock; delete: jest.Mock };
  audit: { log: jest.Mock };
  document: DocumentRow;
}

/**
 * The service under test, with everything around it written by hand.
 *
 * THE FAKE REPOSITORY BEHAVES LIKE THE REAL ONE WHERE BEHAVIOUR IS UNDER TEST: `transition` refuses
 * when the row is not in the state the caller expected (which is how the concurrency contract is
 * asserted), `findEstimate` can be pointed at any tenant's snapshot, and `findAggregate` returns
 * `null` for a document a caller may not see — because that is what the real scope does.
 */
function createHarness(subjects: { document?: Partial<DocumentRow> } = {}): Harness {
  const document = documentRow(subjects.document);

  const repository: Record<string, jest.Mock> = {
    findEstimate: jest.fn(async () => snapshotRow()),
    // THE REAL SCOPE, in five lines: a platform administrator sees every tenant; everyone else sees
    // exactly their own tenant; and a null scope is NOT a wildcard — it sees nothing.
    findAggregate: jest.fn(async (id: string, scope: { tenantId: string | null; platformAdmin: boolean }) => {
      if (id !== document.id) return null;
      if (scope.platformAdmin) return { document, lines: documentLines(), events: [] };
      return scope.tenantId !== null && scope.tenantId === document.tenantId
        ? { document, lines: documentLines(), events: [] }
        : null;
    }),
    list: jest.fn(async () => ({ items: [], hasMore: false })),
    findNumber: jest.fn(async () => null),
    createDocument: jest.fn(async (_tx: unknown, input: object) =>
      documentRow({ id: 'doc-new', ...input }),
    ),
    createLines: jest.fn(async () => documentLines().length),
    appendEvent: jest.fn(async () => undefined),
    allocateDocumentNumber: jest.fn(async () => ({
      documentNumber: 'CP-2030-0001',
      sequence: 1,
      scope: 'COMMERCIAL_PROPOSAL:2030',
    })),
    transition: jest.fn(
      async (
        _tx: unknown,
        _id: string,
        from: string,
        to: string,
        fields: { documentNumber?: string; issueDate?: Date; issuedAt?: Date; artifact?: never },
      ) => {
        if (document.status !== from) return null;
        return documentRow({
          ...document,
          status: to as DocumentRow['status'],
          ...(fields.documentNumber !== undefined ? { documentNumber: fields.documentNumber } : {}),
          ...(fields.issueDate !== undefined ? { issueDate: fields.issueDate } : {}),
          ...(fields.issuedAt !== undefined ? { issuedAt: fields.issuedAt } : {}),
          ...(fields.artifact ? artifactColumns(fields.artifact) : {}),
        });
      },
    ),
    markReplaced: jest.fn(async () => undefined),
    transaction: jest.fn(async (work: (tx: never) => Promise<unknown>) => work(TX)),
    updateDraft: jest.fn(async (_tx: unknown, _id: string, fields: object) =>
      documentRow({ ...document, ...fields }),
    ),
  };

  const renderer = {
    version: '8.4.0-test',
    render: jest.fn(async () => Buffer.from('%PDF-1.7 aria')),
  };
  const storage = {
    upload: jest.fn(async () => 'etag-1'),
    getUrl: jest.fn(async () => 'https://storage.example/commercial-documents/signed.pdf'),
    delete: jest.fn(async () => true),
  };
  const audit = { log: jest.fn(async () => ({ id: 'audit-1' })) };

  const service = new CommercialDocumentService(
    repository as unknown as CommercialDocumentRepository,
    renderer as unknown as PdfRenderer,
    storage as unknown as IStorageProvider,
    audit as unknown as AuditService,
  );

  return { service, repository, renderer, storage, audit, document };
}

beforeEach(() => {
  // Every test decides for itself whether a Persian font is on disk. The default is "it is".
  fontLookup.mockReset();
  fontLookup.mockReturnValue(true);
  // The default validity window must come from the CODE's default, not from an operator's shell.
  delete process.env.COMMERCIAL_DOCUMENT_VALIDITY_DAYS;
});

const draft = (
  over: Partial<Parameters<CommercialDocumentService['createFromSnapshot']>[1]> = {},
) => ({
  documentType: 'COMMERCIAL_PROPOSAL' as const,
  customerName: 'شرکت نمونه',
  ...over,
});

/** The refusal, asserted by CODE — which is what the API's consumer switches on, not the wording. */
const expectRefusal = async (work: Promise<unknown>, code: string): Promise<void> => {
  await expect(work).rejects.toBeInstanceOf(CommercialDocumentError);
  await expect(work).rejects.toMatchObject({ code });
};

describe('PHASE 8.4 commercial documents: the orchestration', () => {
  describe('every read is scoped by the caller, never by the request', () => {
    it("hands the repository the caller's tenant scope and platform flag", async () => {
      const { service, repository } = createHarness();

      await service.list({}, STAFF, NOW);
      expect(repository.list).toHaveBeenCalledWith(
        { tenantId: TENANT, platformAdmin: false },
        {},
      );

      await service.list({}, PLATFORM_ADMIN, NOW);
      expect(repository.list).toHaveBeenLastCalledWith(
        { tenantId: TENANT, platformAdmin: true },
        {},
      );
    });

    it("answers another tenant's document with the same 404 as a document that does not exist", async () => {
      const { service } = createHarness({ document: { tenantId: OTHER_TENANT } });

      await expectRefusal(service.get(DOCUMENT_ID, STAFF, NOW), 'DOCUMENT_NOT_FOUND');
    });

    it('lets a platform administrator read it, because the offer is still the tenant’s record', async () => {
      const { service } = createHarness({ document: { tenantId: OTHER_TENANT } });

      const response = await service.get(DOCUMENT_ID, PLATFORM_ADMIN, NOW);

      expect(response.document.documentId).toBe(DOCUMENT_ID);
    });

    it('refuses an actor with no tenant, so a tenant-less document is not reachable by everyone', async () => {
      const { service } = createHarness();

      await expectRefusal(service.get(DOCUMENT_ID, VISITOR, NOW), 'DOCUMENT_NOT_FOUND');
    });

    it('publishes an exact key list per list item — the storage key is not one of them', async () => {
      const { service, repository } = createHarness();
      repository.list.mockResolvedValue({
        items: [
          documentRow({
            status: 'ISSUED',
            documentNumber: 'CP-2030-0001',
            issueDate: VALID_UNTIL,
            pdfObjectKey: 'commercial-documents/tenant-a/doc-1/v1-deadbeef.pdf',
          }),
        ],
        hasMore: true,
      });

      const page = await service.list({}, STAFF, NOW);

      expect(Object.keys(page.items[0]).sort()).toEqual(
        [
          'createdAt',
          'currencyCode',
          'customerCompany',
          'customerName',
          'documentNumber',
          'documentType',
          'firstYearTotal',
          'hasArtifact',
          'id',
          'issueDate',
          'oneTimeTotal',
          'recurringMonthlyTotal',
          'status',
          'validUntil',
          'version',
        ].sort(),
      );
      expect(page.items[0].hasArtifact).toBe(true);
      expect(page.hasMore).toBe(true);
    });

    it('reports a lapsed offer as EXPIRED on read, and writes nothing to say so', async () => {
      const { service, repository } = createHarness();
      repository.list.mockResolvedValue({
        items: [
          documentRow({
            status: 'ISSUED',
            documentNumber: 'CP-2030-0001',
            validUntil: new Date('2030-01-01T00:00:00.000Z'),
            pdfObjectKey: 'key',
          }),
          documentRow({
            id: 'doc-2',
            status: 'DRAFT',
            validUntil: new Date('2030-01-01T00:00:00.000Z'),
          }),
        ],
        hasMore: false,
      });

      const page = await service.list({}, STAFF, NOW);

      // An issued offer whose window ended is expired; a DRAFT is a working paper and is not.
      expect(page.items[0].status).toBe('EXPIRED');
      expect(page.items[1].status).toBe('DRAFT');
      expect(repository.transition).not.toHaveBeenCalled();
    });
  });

  describe('creating a draft copies a snapshot once, and never derives it again', () => {
    it("writes the snapshot's own amounts, versions and term onto the document", async () => {
      const { service, repository } = createHarness();

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);

      const input = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(input.subtotalAmount).toBe(estimate.totals.subtotalAmount);
      expect(input.discountAmount).toBe(estimate.totals.discountTotal);
      expect(input.taxAmount).toBe(estimate.totals.taxTotal);
      expect(input.oneTimeTotal).toBe(estimate.totals.oneTimeTotal);
      expect(input.recurringMonthlyTotal).toBe(estimate.totals.monthlyRecurringTotal);
      expect(input.recurringAnnualTotal).toBe(estimate.totals.annualRecurringTotal);
      expect(input.firstYearTotal).toBe(estimate.totals.firstYearTotal);
      // The versions are copied because they are what makes the document explainable later.
      expect(input.engineVersion).toBe(estimate.engineVersion);
      expect(input.formulaVersion).toBe(estimate.formulaVersion);
      expect(input.catalogCode).toBe(estimate.catalogCode);
      expect(input.catalogVersion).toBe(estimate.catalogVersion);
      expect(input.currencyCode).toBe(estimate.currencyCode);
      expect(input.currencyScale).toBe(estimate.currencyScale);
      expect(input.contractMonths).toBe(18);
      expect(input.recurrence).toBe('MONTHLY');
      expect(input.estimateId).toBe(ESTIMATE_ID);
      // A first version has no chain behind it.
      expect(input.version).toBe(1);
      expect(input.rootDocumentId).toBeNull();
      expect(input.supersedesDocumentId).toBeNull();
    });

    it('copies every priced line verbatim, numbered from one', async () => {
      const { service, repository } = createHarness();

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);

      const lines = repository.createLines.mock.calls[0][2] as NewLineInput[];
      expect(lines.map((line) => line.lineNumber)).toEqual([1, 2, 3]);
      expect(lines.map((line) => line.refCode)).toEqual(estimate.lines.map((line) => line.refCode));
      expect(lines.map((line) => line.lineTotal)).toEqual(
        estimate.lines.map((line) => line.lineTotal),
      );
      expect(lines.map((line) => line.unitPrice)).toEqual(
        estimate.lines.map((line) => line.unitPrice),
      );
      // The recurring line keeps ITS bucket and period: one-time and recurring never merge (§10).
      expect(lines.map((line) => `${line.bucket}:${line.recurrence}`)).toEqual([
        'ONE_TIME:NONE',
        'RECURRING:MONTHLY',
        'ONE_TIME:NONE',
      ]);
    });

    it('records the creation as an event that MOVED NOTHING, with the audit hand-over recorded', async () => {
      const { service, repository } = createHarness();

      const response = await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);

      expect(repository.appendEvent).toHaveBeenCalledTimes(1);
      expect(repository.appendEvent.mock.calls[0][2]).toMatchObject({
        // A creation is the one event with no `from`: nothing transitioned, the document started here.
        fromStatus: null,
        toStatus: 'DRAFT',
        action: COMMERCIAL_DOCUMENT_ACTIONS.created,
        actorType: 'STAFF',
        actorId: STAFF.actorId,
        note: null,
        platformAuditWritten: true,
      });
      expect(response.history).toHaveLength(1);
      expect(response.history[0].platformAuditWritten).toBe(true);
      expect(response.artifact).toEqual({ url: null, expiresInSeconds: 0, fileName: null });
    });

    it('hands the platform audit identifiers and changed fields — never an amount', async () => {
      const { service, audit } = createHarness();

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);

      const payload = audit.log.mock.calls[0][0] as Record<string, unknown>;
      expect(payload).toMatchObject({
        action: COMMERCIAL_DOCUMENT_ACTIONS.created,
        resource: 'commercial_document',
        // The audit row names the document that was CREATED, not the snapshot it came from.
        resourceId: 'doc-new',
        tenantId: TENANT,
        userId: STAFF.actorId,
      });

      const serialised = JSON.stringify(payload);
      expect(serialised).not.toContain(estimate.totals.firstYearTotal);
      expect(serialised).not.toContain(estimate.totals.oneTimeTotal);
      expect(serialised).not.toContain('شرکت نمونه');
    });

    it('stores a blank optional field as NULL, because "not given" has one representation', async () => {
      const { service, repository } = createHarness();

      await service.createFromSnapshot(
        ESTIMATE_ID,
        draft({ customerCompany: '', customerEmail: '   ', notes: '' }),
        STAFF,
        NOW,
      );

      const input = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(input.customerCompany).toBeNull();
      expect(input.customerEmail).toBeNull();
      expect(input.notes).toBeNull();
    });

    it("defaults the reference to the snapshot's lead reference, and honours a typed one", async () => {
      const { service, repository } = createHarness();

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);
      await service.createFromSnapshot(ESTIMATE_ID, draft({ customerReference: 'PO-9' }), STAFF, NOW);

      const first = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      const second = repository.createDocument.mock.calls[1][1] as CreateDocumentInput;
      expect(first.customerReference).toBe('LEAD-77');
      expect(second.customerReference).toBe('PO-9');
    });

    it("refuses another tenant's snapshot with the SAME 404 as a missing one", async () => {
      const { service, repository } = createHarness();

      repository.findEstimate.mockResolvedValue(snapshotRow({ tenantId: OTHER_TENANT }));
      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW),
        'DOCUMENT_SNAPSHOT_NOT_FOUND',
      );

      repository.findEstimate.mockResolvedValue(null);
      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW),
        'DOCUMENT_SNAPSHOT_NOT_FOUND',
      );
    });

    it('documenting a PUBLIC snapshot puts the document in the acting tenant, or in none', async () => {
      const { service, repository } = createHarness();
      repository.findEstimate.mockResolvedValue(snapshotRow({ tenantId: null, source: 'PUBLIC' }));

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);
      await service.createFromSnapshot(ESTIMATE_ID, draft(), VISITOR, NOW);

      // A staff member's offer belongs to their tenant; a visitor's has no tenant to belong to.
      const staff = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      const visitor = repository.createDocument.mock.calls[1][1] as CreateDocumentInput;
      expect(staff.tenantId).toBe(TENANT);
      expect(visitor.tenantId).toBeNull();
    });

    it("inherits the snapshot's tenant even for a platform administrator", async () => {
      const { service, repository } = createHarness();
      repository.findEstimate.mockResolvedValue(snapshotRow({ tenantId: OTHER_TENANT }));

      await service.createFromSnapshot(ESTIMATE_ID, draft(), PLATFORM_ADMIN, NOW);

      // Overseeing every tenant does not mean writing one tenant's commercial record into another's.
      const input = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(input.tenantId).toBe(OTHER_TENANT);
    });

    it('uses the configured window by default, and refuses a window outside the bounds', async () => {
      const { service, repository } = createHarness();

      await service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW);
      const created = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(created.validUntil).toEqual(VALID_UNTIL);

      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft({ validUntil: '2032-01-01' }), STAFF, NOW),
        'DOCUMENT_VALIDITY_INVALID',
      );
      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft({ validUntil: '2030-01-01' }), STAFF, NOW),
        'DOCUMENT_VALIDITY_INVALID',
      );
      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft({ validUntil: 'not-a-date' }), STAFF, NOW),
        'DOCUMENT_VALIDITY_INVALID',
      );
    });

    it('refuses a snapshot that prices no lines, or whose currency cannot be printed', async () => {
      const { service, repository } = createHarness();

      repository.findEstimate.mockResolvedValue(snapshotRow({ lines: [] }));
      await expectRefusal(
        service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW),
        'DOCUMENT_SNAPSHOT_INVALID',
      );

      repository.findEstimate.mockResolvedValue(snapshotRow({ currencyCode: 'usd' }));
      await expect(
        service.createFromSnapshot(ESTIMATE_ID, draft(), STAFF, NOW),
      ).rejects.toMatchObject({ code: expect.stringMatching(/^DOCUMENT_SNAPSHOT_/) });
    });
  });

  describe('issuing is one commit: the number, the artifact and the state', () => {
    const issuable = { status: 'APPROVED' as const, validUntil: VALID_UNTIL };

    it('refuses without a Persian font BEFORE any number is allocated', async () => {
      const { service, repository, storage } = createHarness({ document: issuable });
      fontLookup.mockReturnValue(false);

      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'PDF_FONT_NOT_CONFIGURED');

      // The refusal consumes nothing: no counter advanced, no transaction, no bytes written.
      expect(repository.transaction).not.toHaveBeenCalled();
      expect(repository.allocateDocumentNumber).not.toHaveBeenCalled();
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('renders the ROW IT IS ABOUT TO WRITE, at the number it is about to receive', async () => {
      const { service, renderer } = createHarness({ document: issuable });

      await service.issue(DOCUMENT_ID, STAFF, NOW);

      const request = renderer.render.mock.calls[0][0] as PdfRenderRequest;
      // The allocated number and the ISSUED state are in the page: not a placeholder, not a draft.
      expect(request.html).toContain('CP-2030-0001');
      expect(request.html).toContain('صادر‌شده');
      expect(request.html).toContain('شرکت نمونه');
      expect(request.footerHtml).toContain('CP-2030-0001');
      // And the font is a PATH the implementation inlines, never a URL (the template cannot fetch).
      expect(String(request.fontWoff2Path)).toContain('vazirmatn');
    });

    it("stores the bytes at a content-addressed key and records the artifact's own facts", async () => {
      const { service, repository, storage, renderer } = createHarness({ document: issuable });

      await service.issue(DOCUMENT_ID, STAFF, NOW);

      const bytes = Buffer.from('%PDF-1.7 aria');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const expectedKey = `commercial-documents/${TENANT}/${DOCUMENT_ID}/v1-${sha256.slice(0, 16)}.pdf`;

      expect(storage.upload).toHaveBeenCalledWith(expectedKey, bytes, 'application/pdf');

      const [tx, id, from, to, fields] = repository.transition.mock.calls[0] as [
        unknown,
        string,
        string,
        string,
        {
          documentNumber: string;
          issueDate: Date;
          issuedAt: Date;
          issuedByActorId: string;
          artifact: Record<string, unknown>;
        },
      ];
      expect(tx).toBe(TX);
      expect(id).toBe(DOCUMENT_ID);
      // The status it EXPECTS is the one it read — that is the compare-and-set.
      expect(from).toBe('APPROVED');
      expect(to).toBe('ISSUED');
      expect(fields.documentNumber).toBe('CP-2030-0001');
      expect(fields.issueDate).toEqual(new Date('2030-01-10T00:00:00.000Z'));
      expect(fields.issuedAt).toBe(NOW);
      expect(fields.issuedByActorId).toBe(STAFF.actorId);
      expect(fields.artifact).toEqual({
        objectKey: expectedKey,
        sha256,
        bytes: bytes.byteLength,
        generatedAt: NOW,
        rendererVersion: renderer.version,
      });
    });

    it('opens ONE transaction that carries the number, the lines, the event and the audit', async () => {
      const { service, repository } = createHarness({ document: issuable });

      await service.issue(DOCUMENT_ID, STAFF, NOW);

      expect(repository.transaction).toHaveBeenCalledTimes(1);
      // The number is allocated INSIDE it, so a rollback gives the number back.
      expect(repository.allocateDocumentNumber).toHaveBeenCalledTimes(1);
      expect(repository.allocateDocumentNumber.mock.calls[0][0]).toBe(TX);
      expect(repository.appendEvent).toHaveBeenCalledTimes(1);
      expect(repository.appendEvent.mock.calls[0][2]).toMatchObject({
        fromStatus: 'APPROVED',
        toStatus: 'ISSUED',
        action: COMMERCIAL_DOCUMENT_ACTIONS.issued,
        actorId: STAFF.actorId,
        note: null,
        platformAuditWritten: true,
      });
    });

    it('issues NOTHING when the bytes cannot be stored, and clears the half-written object', async () => {
      const { service, repository, storage } = createHarness({ document: issuable });
      storage.upload.mockRejectedValue(new Error('the bucket refused the write'));

      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'PDF_STORAGE_FAILED');

      // NO NUMBER AND NO STATE: the customer cannot hold a number whose document was never stored.
      expect(repository.transition).not.toHaveBeenCalled();
      expect(repository.appendEvent).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledTimes(1);
    });

    it('answers a lost race as ALREADY ISSUED rather than writing a second issuance', async () => {
      const { service, repository } = createHarness({ document: issuable });
      repository.transition.mockResolvedValue(null);

      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'DOCUMENT_ALREADY_ISSUED');

      // The event is not written either: the transaction that would contain it goes back.
      expect(repository.appendEvent).not.toHaveBeenCalled();
    });

    it("passes the renderer's refusals through, and refuses an unclassified crash as a render failure", async () => {
      const { service, renderer } = createHarness({ document: issuable });

      renderer.render.mockRejectedValueOnce(
        new CommercialDocumentError('PDF_RENDERER_UNAVAILABLE', 'No browser is installed.'),
      );
      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'PDF_RENDERER_UNAVAILABLE');

      renderer.render.mockRejectedValueOnce(new Error('the renderer crashed'));
      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'PDF_RENDER_FAILED');
    });

    it('refuses to issue a document that was never approved, and opens no transaction', async () => {
      const { service, repository } = createHarness();

      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'DOCUMENT_TRANSITION_NOT_ALLOWED');

      expect(repository.transaction).not.toHaveBeenCalled();
    });

    it('refuses to issue an approval whose window has ended', async () => {
      const { service } = createHarness({
        document: { status: 'APPROVED', validUntil: new Date('2030-01-09T00:00:00.000Z') },
      });

      await expectRefusal(service.issue(DOCUMENT_ID, STAFF, NOW), 'DOCUMENT_EXPIRED');
    });

    it('answers the issued document as a reader sees it, with the artifact and the history', async () => {
      const { service } = createHarness({ document: issuable });

      const response = await service.issue(DOCUMENT_ID, STAFF, NOW);

      expect(response.document.status).toBe('ISSUED');
      expect(response.document.documentNumber).toBe('CP-2030-0001');
      expect(response.document.issueDate).toBe('2030-01-10');
      // Nothing in this phase claims to be an official tax invoice.
      expect(response.document.isOfficialTaxInvoice).toBe(false);
      expect(response.history.at(-1)).toMatchObject({
        fromStatus: 'APPROVED',
        toStatus: 'ISSUED',
        action: COMMERCIAL_DOCUMENT_ACTIONS.issued,
        actorId: STAFF.actorId,
      });
      expect(response.artifact.fileName).toBe('CP-2030-0001.pdf');
      expect(response.document.artifact.sha256).toBe(
        createHash('sha256').update(Buffer.from('%PDF-1.7 aria')).digest('hex'),
      );
    });
  });

  describe('the lifecycle edges the service is allowed to write', () => {
    it('refuses ISSUED as a plain transition, before it even reads the document', async () => {
      const { service, repository } = createHarness();

      await expectRefusal(
        service.transition(DOCUMENT_ID, 'ISSUED' as never, STAFF, null, NOW),
        'DOCUMENT_TRANSITION_NOT_ALLOWED',
      );

      // A generic route that could issue would produce a numbered document with no PDF.
      expect(repository.findAggregate).not.toHaveBeenCalled();
      expect(repository.transition).not.toHaveBeenCalled();
    });

    it('submits a draft, keeping the step’s note on the EVENT rather than in the offer', async () => {
      const { service, repository } = createHarness();

      const response = await service.transition(
        DOCUMENT_ID,
        'PENDING_REVIEW',
        STAFF,
        'Sent for review',
        NOW,
      );

      const [, , from, to, fields] = repository.transition.mock.calls[0] as [
        unknown,
        string,
        string,
        string,
        Record<string, unknown>,
      ];
      expect(from).toBe('DRAFT');
      expect(to).toBe('PENDING_REVIEW');
      // ONLY attribution columns move with a transition — the note is not an edit of the offer.
      expect(fields).toEqual({});
      expect(repository.appendEvent.mock.calls[0][2]).toMatchObject({
        fromStatus: 'DRAFT',
        toStatus: 'PENDING_REVIEW',
        action: COMMERCIAL_DOCUMENT_ACTIONS.submitted,
        note: 'Sent for review',
      });
      expect(response.document.status).toBe('PENDING_REVIEW');
      expect(response.history.at(-1)?.note).toBe('Sent for review');
    });

    it('records an approval WITH the approving actor, and stamps it on the row', async () => {
      const { service, repository } = createHarness({ document: { status: 'PENDING_REVIEW' } });

      await service.transition(DOCUMENT_ID, 'APPROVED', STAFF, null, NOW);

      expect(repository.transition.mock.calls[0][4]).toEqual({ approvedByActorId: STAFF.actorId });
      expect(repository.appendEvent.mock.calls[0][2]).toMatchObject({
        fromStatus: 'PENDING_REVIEW',
        toStatus: 'APPROVED',
        action: COMMERCIAL_DOCUMENT_ACTIONS.approved,
      });
    });

    it('refuses an edge the table does not have, and writes nothing', async () => {
      const { service, repository } = createHarness();

      await expectRefusal(
        service.transition(DOCUMENT_ID, 'ACCEPTED', STAFF, null, NOW),
        'DOCUMENT_TRANSITION_NOT_ALLOWED',
      );

      expect(repository.transition).not.toHaveBeenCalled();
      expect(repository.appendEvent).not.toHaveBeenCalled();
    });

    it('refuses to materialise an UNISSUED document as expired', async () => {
      const { service, repository } = createHarness({ document: { status: 'APPROVED' } });

      // Every read already reports a lapsed approval as expired; writing the state would claim a PDF.
      await expectRefusal(
        service.transition(DOCUMENT_ID, 'EXPIRED', STAFF, null, NOW),
        'DOCUMENT_NOT_ISSUED',
      );

      expect(repository.transition).not.toHaveBeenCalled();
    });

    it('expires an issued offer that time ran out, and refuses a decision that came too late', async () => {
      const expired = {
        status: 'ISSUED' as const,
        documentNumber: 'CP-2030-0001',
        validUntil: new Date('2030-01-01T00:00:00.000Z'),
      };

      const { service } = createHarness({ document: expired });
      const response = await service.transition(DOCUMENT_ID, 'EXPIRED', STAFF, null, NOW);
      expect(response.document.status).toBe('EXPIRED');

      const late = createHarness({ document: expired });
      await expectRefusal(
        late.service.transition(DOCUMENT_ID, 'ACCEPTED', STAFF, null, NOW),
        'DOCUMENT_EXPIRED',
      );
    });

    it('reports a lost race as a CONFLICT, not as a second approval in the log', async () => {
      const { service, repository } = createHarness({ document: { status: 'PENDING_REVIEW' } });
      repository.transition.mockResolvedValue(null);

      await expectRefusal(
        service.transition(DOCUMENT_ID, 'APPROVED', STAFF, null, NOW),
        'DOCUMENT_REVISION_CONFLICT',
      );

      expect(repository.appendEvent).not.toHaveBeenCalled();
    });
  });

  describe('a draft may be edited — and nothing else may', () => {
    it('refuses an edit to a document that is no longer a draft', async () => {
      const { service, repository } = createHarness({
        document: { status: 'ISSUED', documentNumber: 'CP-2030-0001' },
      });

      await expectRefusal(
        service.updateDraft(DOCUMENT_ID, { notes: 'a quiet change' }, STAFF, NOW),
        'DOCUMENT_NOT_EDITABLE',
      );

      expect(repository.updateDraft).not.toHaveBeenCalled();
    });

    it('refuses an edit that changes nothing', async () => {
      const { service, repository } = createHarness();

      await expectRefusal(service.updateDraft(DOCUMENT_ID, {}, STAFF, NOW), 'DOCUMENT_NOT_EDITABLE');

      expect(repository.updateDraft).not.toHaveBeenCalled();
    });

    it('edits the words and the window — never an amount, a line, a version or a number', async () => {
      const { service, repository } = createHarness();

      await service.updateDraft(
        DOCUMENT_ID,
        { customerCompany: '', customerEmail: 'buyer@example.com', validUntil: '2030-02-20' },
        STAFF,
        NOW,
      );

      const fields = repository.updateDraft.mock.calls[0][2] as Record<string, unknown>;
      expect(Object.keys(fields).sort()).toEqual(['customerCompany', 'customerEmail', 'validUntil']);
      expect(fields.customerCompany).toBeNull();
      expect(fields.validUntil).toEqual(new Date('2030-02-20T00:00:00.000Z'));
      // There is no key in this patch that an amount could travel in.
      expect(JSON.stringify(fields)).not.toContain(estimate.totals.firstYearTotal);
    });

    it('reports an edit that lost the race to a state change', async () => {
      const { service, repository } = createHarness();
      repository.updateDraft.mockResolvedValue(null);

      await expectRefusal(
        service.updateDraft(DOCUMENT_ID, { notes: 'too late' }, STAFF, NOW),
        'DOCUMENT_NOT_EDITABLE',
      );
    });
  });

  describe('superseding an issued document — the only way one changes', () => {
    const issued = {
      status: 'ISSUED' as const,
      documentNumber: 'CP-2030-0001',
      pdfObjectKey: 'commercial-documents/tenant-a/doc-1/v1-abcdef.pdf',
      validUntil: VALID_UNTIL,
    };

    it('creates version N+1, points back at the source and points the source forward', async () => {
      const { service, repository } = createHarness({ document: issued });

      await service.replace(DOCUMENT_ID, {}, STAFF, {}, NOW);

      const input = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(input.version).toBe(2);
      // The chain is walkable in BOTH directions, and the root is carried, not recomputed.
      expect(input.supersedesDocumentId).toBe(DOCUMENT_ID);
      expect(input.rootDocumentId).toBe(DOCUMENT_ID);
      expect(input.documentType).toBe('COMMERCIAL_PROPOSAL');
      // The NEW version earns its own number later: the source keeps its own, and its artifact.
      expect(repository.appendEvent).toHaveBeenCalledTimes(2);
      expect(repository.markReplaced).toHaveBeenCalledWith(TX, DOCUMENT_ID, 'doc-new');
    });

    it("starts from the older version's own words, so a partial edit is not data loss", async () => {
      const { service, repository } = createHarness({
        document: { ...issued, customerAddress: 'تهران' },
      });

      await service.replace(DOCUMENT_ID, { customerCompany: 'خریدار' }, STAFF, {}, NOW);

      const input = repository.createDocument.mock.calls[0][1] as CreateDocumentInput;
      expect(input.customerCompany).toBe('خریدار');
      expect(input.customerAddress).toBe('تهران');
      expect(input.customerName).toBe('شرکت نمونه');
      expect(input.customerReference).toBe('LEAD-77');
    });

    it('re-prices from a NEWER snapshot when one is named, and from its own otherwise', async () => {
      const { service, repository } = createHarness({ document: issued });

      await service.replace(DOCUMENT_ID, {}, STAFF, {}, NOW);
      expect(repository.findEstimate).toHaveBeenLastCalledWith(ESTIMATE_ID);

      await service.replace(DOCUMENT_ID, {}, STAFF, { estimateId: 'estimate-2' }, NOW);
      expect(repository.findEstimate).toHaveBeenLastCalledWith('estimate-2');
    });

    it('refuses to supersede a document that was never issued', async () => {
      const { service, repository } = createHarness();

      await expectRefusal(service.replace(DOCUMENT_ID, {}, STAFF, {}, NOW), 'DOCUMENT_NOT_ISSUED');

      expect(repository.createDocument).not.toHaveBeenCalled();
    });

    it('refuses to supersede a document that already has a successor', async () => {
      const { service, repository } = createHarness({
        document: { ...issued, replacedByDocumentId: 'doc-2' },
      });

      await expectRefusal(
        service.replace(DOCUMENT_ID, {}, STAFF, {}, NOW),
        'DOCUMENT_ALREADY_REPLACED',
      );

      // Two successors to one number would make the chain ambiguous.
      expect(repository.createDocument).not.toHaveBeenCalled();
    });

    it('refuses to revise a cancelled commitment', async () => {
      const { service } = createHarness({ document: { ...issued, status: 'CANCELLED' } });

      await expectRefusal(service.replace(DOCUMENT_ID, {}, STAFF, {}, NOW), 'DOCUMENT_NOT_EDITABLE');
    });
  });

  describe('the signed artifact link, and what a read does without one', () => {
    const issued = {
      status: 'ISSUED' as const,
      documentNumber: 'CP-2030-0001',
      pdfObjectKey: 'commercial-documents/tenant-a/doc-1/v1-abcdef.pdf',
      validUntil: VALID_UNTIL,
    };

    it('signs a short-lived URL, from the STORED key, named after the number', async () => {
      const { service, storage } = createHarness({ document: issued });

      const link = await service.downloadUrl(DOCUMENT_ID, STAFF);

      expect(link.fileName).toBe('CP-2030-0001.pdf');
      expect(link.expiresInSeconds).toBe(COMMERCIAL_LIMITS.pdfUrlTtlSeconds);
      expect(link.url).toBe('https://storage.example/commercial-documents/signed.pdf');
      expect(storage.getUrl).toHaveBeenCalledWith(issued.pdfObjectKey, {
        fileName: 'CP-2030-0001.pdf',
        mimeType: 'application/pdf',
        expirySeconds: COMMERCIAL_LIMITS.pdfUrlTtlSeconds,
      });
    });

    it('refuses a download for a document that was never issued', async () => {
      const { service, storage } = createHarness();

      await expectRefusal(service.downloadUrl(DOCUMENT_ID, STAFF), 'DOCUMENT_NOT_ISSUED');
      expect(storage.getUrl).not.toHaveBeenCalled();
    });

    it('refuses a download when the row records no artifact', async () => {
      const { service } = createHarness({ document: { ...issued, pdfObjectKey: null } });

      // A numbered document without bytes is a row to investigate, not a link to follow.
      await expectRefusal(service.downloadUrl(DOCUMENT_ID, STAFF), 'PDF_ARTIFACT_MISSING');
    });

    it('refuses LOUDLY when the store cannot sign a download', async () => {
      const { service, storage } = createHarness({ document: issued });
      storage.getUrl.mockRejectedValue(new Error('the store is down'));

      await expectRefusal(service.downloadUrl(DOCUMENT_ID, STAFF), 'PDF_STORAGE_FAILED');
    });

    it('still answers a READ when the store cannot sign, without publishing a link', async () => {
      const { service, storage } = createHarness({ document: issued });
      storage.getUrl.mockRejectedValue(new Error('the store is down'));

      const response = await service.get(DOCUMENT_ID, STAFF, NOW);

      // Every fact is in the row; a page an operator can read beats a 503.
      expect(response.artifact).toEqual({
        url: null,
        expiresInSeconds: 0,
        fileName: 'CP-2030-0001.pdf',
      });
      expect(response.document.artifact.sha256).toBeNull();
      expect(response.document.documentNumber).toBe('CP-2030-0001');
    });
  });

  describe('the preview is the same template the artifact is built from', () => {
    it('renders the stored row, stores nothing, and says a draft is not an offer', async () => {
      const { service, storage } = createHarness();

      const preview = await service.previewHtml(DOCUMENT_ID, STAFF, NOW);

      expect(preview.html).toContain('شرکت نمونه');
      expect(preview.html).toContain(STATUS_LABELS_FA.DRAFT);
      expect(preview.footerHtml.length).toBeGreaterThan(0);
      expect(storage.upload).not.toHaveBeenCalled();
    });

    it('carries the pro forma disclaimer on a pro forma, and never on a proposal', async () => {
      const proposal = await createHarness().service.previewHtml(DOCUMENT_ID, STAFF, NOW);
      const proForma = await createHarness({
        document: { documentType: 'PRO_FORMA_INVOICE' },
      }).service.previewHtml(DOCUMENT_ID, STAFF, NOW);

      expect(proForma.html).toContain(PRO_FORMA_DISCLAIMER_FA);
      expect(proposal.html).not.toContain(PRO_FORMA_DISCLAIMER_FA);
    });
  });
});
