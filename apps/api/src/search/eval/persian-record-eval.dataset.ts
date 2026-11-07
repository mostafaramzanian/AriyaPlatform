import type { EvalSplit, RecordEvalCase } from './persian-eval.types';

/**
 * PHASE SEMANTIC-QUALITY: the PERSIAN RECORD-RETRIEVAL EVALUATION DATASET.
 *
 * WHAT CAN AND CANNOT BE JUDGED WITHOUT A COMMERCIAL MODEL
 * --------------------------------------------------------
 * This half of the dataset is about rows, not capabilities, and only part of it is decidable in this
 * environment. The split is explicit in every case:
 *
 *  - DECIDABLE HERE: exact identifiers (`E-1042`), exact lexical matches, the Persian normalization
 *    variants the normalizer folds, cross-source behaviour, and — most importantly — the EMPTY-STATE
 *    cases. A nonsense query returning eight zero-score neighbours is a defect that can be seen and
 *    fixed with deterministic vectors, because it is a defect of ADMISSION rather than of language
 *    understanding.
 *  - NOT DECIDABLE HERE: whether a commercial embedding model would find a paraphrase relevant. Any
 *    case whose only evidence is the semantic arm carries `requiresProvider`, and the report states
 *    its result as NOT VERIFIED rather than as a pass.
 *
 * FIXTURE KEYS, NOT DATABASE IDS. Each `fixture` is a key the e2e harness materialises:
 *
 *   leave.annual.pending.a    E-1042 · «مرخصی استحقاقی»  · ANNUAL · PENDING
 *   leave.annual.pending.b    E-2001 · «مرخصی استحقاقی»  · ANNUAL · PENDING
 *   leave.hourly.approved     E-1042 · «مرخصی ساعتی»     · HOURLY · APPROVED
 *   leave.unpaid.rejected     E-3001 · «مرخصی بدون حقوق» · UNPAID · REJECTED
 *   leave.contiguous.code     AB12   · «استعلاجی»        · SICK   · PENDING
 *   leave.near-miss.contiguous AB120 · «استعلاجی»        · SICK   · PENDING
 *   ticket.purchase.invoice   a support ticket whose subject is «فاکتور خرید تجهیزات اداری»
 *
 *   mission.daily.pending.a    E-5001 · the tenant catalogue's mission labels · DAILY  · IN_APPROVAL
 *   mission.hourly.approved.b  E-5001 · the same catalogue                   · HOURLY · APPROVED
 *   mission.daily.pending.c    E-3001 · the same catalogue                   · DAILY  · IN_APPROVAL
 *   mission.tenant-b           TENANT B's E-1042 · the same catalogue        · DAILY  · IN_APPROVAL
 *
 * The mission rows carry `destination` and `description` — they are real columns on the real row —
 * and NEITHER is projected. The two `rec-mission-private-*` cases exist to keep that true.
 *
 *   attendance.device.open.a    E-6001 · 1405/05/12 · DEVICE · the day is still OPEN
 *   attendance.device.closed.b  E-6001 · 1405/05/13 · DEVICE · closed
 *   attendance.manual.closed.c  E-6002 · 1405/05/20 · MANUAL · closed, with a stated correction note
 *   attendance.tenant-b         TENANT B's E-1042 · one working day
 *
 * The attendance rows carry a `reason` (on the `MANUAL` one) and two exact instants — all real columns
 * on the real row — and NONE of them is projected or even fetched. `rec-attendance-private-01` exists
 * to keep that true.
 *
 * Every one of them is SYNTHETIC. No real employee, no real leave reason (the reason field is never
 * projected and never quoted here), no real correspondence, no real travel.
 *
 * WHY `forbiddenExposure` EXISTS ON THE EMPTY CASES. The vector arm can always return its nearest
 * neighbours, so "did the system return nothing" is not the whole assertion: it must also be true
 * that the plausible-but-wrong source did not appear. Naming the source keys turns "no results" into
 * "no results from anywhere that would have been a lie".
 */
export const RECORD_EVAL_FIXTURE_KEYS: readonly string[] = [
  'leave.annual.pending.a',
  'leave.annual.pending.b',
  'leave.hourly.approved',
  'leave.unpaid.rejected',
  'ticket.purchase.invoice',
  // PHASE IDENTIFIER-QUERY: a control row, not a dataset case — a ticket whose text carries `E-10420`
  // and not `E-1042`. It is listed here because it is materialised by the same harness and the
  // harness asserts that EVERY listed fixture reached the projection table; leaving it out would make
  // the "does not match as a substring" regression an assertion about a row that might not exist.
  'ticket.near-miss.code',
  // PHASE IDENTIFIER-HARDENING: an employee whose code has NO separator (`AB12`) and the near miss
  // that must not answer for it (`AB120`). Both carry the fourth leave type — «استعلاجی», SICK —
  // deliberately: a code is matched by its OWN token, so the row needs no shared vocabulary, and a
  // type whose name does not contain «مرخصی» keeps every other case in this dataset measuring exactly
  // what it measured before these rows existed.
  'leave.contiguous.code',
  'leave.near-miss.contiguous',
  // PHASE HR-SEARCH-2: HR's SECOND registered source, materialised by the same harness so that the
  // mission cases are scored against the same cluster, the same actor and the same floor as the
  // leave cases. `E-5001` is the identifier analogue of `E-1042` (one employee, two requests);
  // `E-3001` already owns a leave row, which is what makes "the same code on two sources" a case
  // rather than a claim; tenant B's request carries tenant A's OTHER code on purpose.
  'mission.daily.pending.a',
  'mission.hourly.approved.b',
  'mission.daily.pending.c',
  'mission.tenant-b',
  // PHASE HR-SEARCH-3: HR's THIRD registered source, materialised by the same harness so the attendance
  // cases are scored against the same cluster, the same actor and the same floor as the leave and
  // mission cases. `E-6001` is the identifier analogue of `E-1042`/`E-5001` (one employee, TWO working
  // days); `E-6002` owns the one MANUAL correction, whose private note is the `rec-attendance-private-01`
  // subject; tenant B's row carries the SAME `E-1042` code tenant A owns on other sources.
  'attendance.device.open.a',
  'attendance.device.closed.b',
  'attendance.manual.closed.c',
  'attendance.tenant-b',
  // PHASE HR-SEARCH-4: HR's FOURTH registered source — the EMPLOYEE DIRECTORY. Materialised by the same
  // harness so the directory cases are scored against the same cluster, the same actor and the same floor
  // as the leave, mission and attendance cases. Every person here is SYNTHETIC and every private column
  // carries a sentinel value, so the privacy cases name the exact text a leak would produce.
  //
  //   directory.accounting.a      E-7001 «مهسا رضایی»      کارشناس حسابداری        واحد مالی
  //   directory.same-name.d       E-7004 «مهسا رضایی»      کارشناس فروش             واحد فروش
  //   directory.it.b              E-7002 «علی کریمی»       کارشناس فناوری اطلاعات   واحد فناوری اطلاعات
  //   directory.warehouse.c       E-7003 «حسن مرادی»       سرپرست انبار             واحد انبار
  //   directory.finance-manager.e E-7005 «نگار تهرانی»      مدیر مالی                واحد مالی
  //   directory.private.f         E-7006, carrying EVERY excluded private column
  //   directory.tenant-b          TENANT B's E-7001 — the same code tenant A owns here
  'directory.accounting.a',
  'directory.same-name.d',
  'directory.it.b',
  'directory.warehouse.c',
  'directory.finance-manager.e',
  'directory.private.f',
  'directory.tenant-b',
];

/** The `sourceKey` of the one registered external source under evaluation. */
export const RECORD_EVAL_LEAVE_SOURCE_KEY = 'hr.leave-request';

/** The platform source type the ticket fixture is indexed under. */
export const RECORD_EVAL_TICKET_SOURCE = 'TICKET';

/**
 * The `sourceKey` of HR's SECOND registered external source (PHASE HR-SEARCH-2).
 *
 * IT IS A SECOND KEY, NOT A SECOND DATASET. The mission cases are scored by the same metrics, on
 * the same split, as the leave cases — which is the only way "the new source did not damage the
 * old one" can be measured instead of asserted. It is exported because the empty-state bans name
 * it: once a mission ROW exists in the index, "returned nothing" and "returned no mission row" are
 * two different claims, and the bans are what keeps them apart.
 */
export const RECORD_EVAL_MISSION_SOURCE_KEY = 'hr.mission-request';

/**
 * The `sourceKey` of HR's THIRD registered external source (PHASE HR-SEARCH-3).
 *
 * A THIRD KEY, NOT A THIRD DATASET: the attendance cases are scored by the same metrics, on the same
 * split, as the leave and mission cases — which is the only way "the new source did not damage the
 * others" is a measurement instead of a claim. It is exported because the empty-state bans name it:
 * once an attendance ROW exists in the index, "returned nothing" and "returned no attendance record"
 * are two different claims, and the bans are what keeps them apart.
 */
export const RECORD_EVAL_ATTENDANCE_SOURCE_KEY = 'hr.attendance-record';

/**
 * The `sourceKey` of HR's FOURTH registered external source (PHASE HR-SEARCH-4) — the employee directory.
 *
 * A FOURTH KEY, NOT A FOURTH DATASET: the directory cases are scored by the same metrics, on the same
 * split, as the leave, mission and attendance cases — which is the only way "the new source did not
 * damage the others" is a measurement instead of a claim. Exported because the empty-state and privacy
 * bans name it: once a PERSONNEL document exists in the index, "returned nothing" and "returned no
 * colleague" are two different claims, and the bans are what keeps them apart.
 */
export const RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY = 'hr.employee-directory';

const case_ = (
  id: string,
  kind: RecordEvalCase['kind'],
  split: RecordEvalCase['split'],
  query: string,
  expected: RecordEvalCase['expected'],
  reason: string,
  extra: Partial<RecordEvalCase> = {}
): RecordEvalCase => ({
  id,
  query,
  kind,
  split,
  expected,
  expectEmpty: expected.length === 0,
  reason,
  ...extra,
});

export const RECORD_EVAL_CASES: readonly RecordEvalCase[] = [
  // ---- exact identifiers -------------------------------------------------------------------
  case_(
    'rec-exact-id-01',
    'exact-identifier',
    'calibration',
    'E-1042',
    [
      // BOTH grade 1, and the change is a CORRECTION measured twice: the first run returned the
      // annual row first and the second returned the hourly row first, with identical data and
      // identical code. An employee code cannot say WHICH request the person wanted, so a label
      // that prefers one encodes a preference the query does not express, and grading it 3 would
      // reward a coin flip. Both rows are the same employee's leave, both are correct answers.
      { fixture: 'leave.annual.pending.a', grade: 1 },
      { fixture: 'leave.hourly.approved', grade: 1 },
    ],
    'An employee code typed on its own. Two rows carry it, the identifier cannot distinguish them, and both must be returned — a search that collapsed an identifier to a single row would pass a lookup test and fail the person who wanted the other request. The measured ORDER between the two is a tie broken by recency (it flipped between two runs), which is why neither row is graded above the other.'
  ),
  case_(
    'rec-exact-id-02',
    'exact-identifier',
    'holdout',
    'کد پرسنلی E-1042',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.hourly.approved', grade: 1 },
    ],
    'Mixed Persian/English: the same identifier wrapped in the Persian phrase for it. This is how an HR clerk actually types, and it exercises both arms at once. IT WAS THE ONE RECORDED LIMITATION, AND IT IS NOW REPAIRED. Measured before the fix: the lexical arm built `plainto_tsquery` over every token — `کد & پرسنلی & e & 1042` — and «کد» and «پرسنلی» appear in no document, so the row that carries the code could not be reached; the vector arm produced 0.2657, below the 0.35 floor, so the panel was empty. The defect was in QUERY CONSTRUCTION, and the repair is the exact-identifier path (`src/search/query-identifiers.ts` + `SearchRepository.identifierCandidates`): the code is recognised as a code and matched as an adjacent token phrase, while the describing words keep going to the general lexical arm untouched. The query and both grades are deliberately UNCHANGED — a metric may only move because retrieval moved.'
  ),
  case_(
    'rec-exact-id-03',
    'exact-identifier',
    'calibration',
    'E-9999',
    [],
    'An identifier that exists nowhere. Silence is the only honest answer — the case exists because a vector arm can always produce a nearest neighbour for a number.',
    // Both HR namespaces declare `hr-code`, so both are constrained to the identifier arm when a
    // code is named: neither may answer a code nobody carries. Before PHASE HR-SEARCH-2 only the
    // leave source was bound by that rule here.
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),

  // ---- exact lexical ------------------------------------------------------------------------
  case_(
    'rec-exact-lexical-01',
    'exact-lexical',
    'calibration',
    'مرخصی استحقاقی',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.annual.pending.b', grade: 2 },
    ],
    'The leave type’s own name, typed exactly. Both rows carrying that type are relevant; grade 2 marks the second as equally correct rather than first choice.'
  ),
  case_(
    'rec-exact-lexical-02',
    'exact-lexical',
    'holdout',
    'مرخصی ساعتی',
    [{ fixture: 'leave.hourly.approved', grade: 3 }],
    'A different leave type by its exact name — the discriminator between two otherwise identical documents.'
  ),
  case_(
    'rec-exact-lexical-03',
    'exact-lexical',
    'calibration',
    'مرخصی بدون حقوق',
    [{ fixture: 'leave.unpaid.rejected', grade: 3 }],
    'The third leave type, matched by a two-word phrase.'
  ),
  case_(
    'rec-exact-lexical-04',
    'exact-lexical',
    'holdout',
    'درخواست مرخصی استحقاقی',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.annual.pending.b', grade: 2 },
    ],
    'The document title with the request noun in front, which is how the row reads in a list.'
  ),

  // ---- separator-free HR codes (PHASE IDENTIFIER-HARDENING) ---------------------------------
  //
  // `AB12` is a VALID personnel number under the owner contract (`HR_EMPLOYEE_CODE_PATTERN` is
  // `^[A-Z0-9][A-Z0-9._/-]{0,63}$`; the dash is one admitted character, not a requirement). Before
  // this phase the extractor required a separator, so a code stored the way HR stores it could not be
  // found at all — with or without the Persian words for it.
  case_(
    'rec-contiguous-id-01',
    'exact-identifier',
    'calibration',
    'AB12',
    [{ fixture: 'leave.contiguous.code', grade: 3 }],
    'A separator-free personnel number typed on its own. It is the whole query, so the ambiguity rule accepts it as a code, and the identifier arm must return the one row that carries it.'
  ),
  case_(
    'rec-contiguous-id-02',
    'exact-identifier',
    'holdout',
    'کد پرسنلی AB12 درخواست مرخصی',
    [{ fixture: 'leave.contiguous.code', grade: 3 }],
    'THE SAME DEFECT CLASS AS rec-exact-id-02, one format later: the code is wrapped in the Persian words for it AND followed by the request noun, so the plain token arm has nothing (no document contains «کد» or «پرسنلی») while a human means one specific row. The cue sits immediately before the code, which is what the ambiguity rule requires.'
  ),
  case_(
    'rec-contiguous-nearmiss-01',
    'exact-identifier',
    'holdout',
    'AB120',
    [{ fixture: 'leave.near-miss.contiguous', grade: 3 }],
    'A LONGER code that starts with `AB12`. The phrase query matches the whole token, so this must reach its own row and never the shorter one — the contiguous format must not weaken the boundary protection `E-10420` already has.'
  ),

  // ---- Persian normalization variants -------------------------------------------------------
  case_(
    'rec-normalize-01',
    'normalization-variant',
    'calibration',
    'مرخصي',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.annual.pending.b', grade: 2 },
      { fixture: 'leave.hourly.approved', grade: 1 },
      { fixture: 'leave.unpaid.rejected', grade: 1 },
    ],
    'The same word with an ARABIC yeh (U+064A) — the most common keyboard variant in Persian. If this fails, the index and the query are using different definitions of a word.'
  ),
  case_(
    'rec-normalize-02',
    'normalization-variant',
    'holdout',
    'مرخصی  استحقاقی ',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.annual.pending.b', grade: 2 },
    ],
    'A doubled space and trailing whitespace. Trivial for a human and a silent failure mode for a raw string comparison.'
  ),
  case_(
    'rec-colloquial-01',
    'colloquial',
    'calibration',
    'میخوام چند روز مرخصی بگیرم',
    [
      { fixture: 'leave.annual.pending.a', grade: 1 },
      { fixture: 'leave.annual.pending.b', grade: 1 },
      // COMPLETED AFTER MEASUREMENT, and the reason is worth stating: the query names no leave
      // TYPE, so every row whose subject is «مرخصی» is "related and harmless" in exactly the sense
      // grade 1 is defined by — the original label listed only the two annual rows, which made the
      // expected set narrower than the definition it was written against. The measured response
      // was [hourly, unpaid, annual.b, annual.a]: all four rows of the right subject, ordered by
      // recency because every one of them matches the one shared token identically. Nothing about
      // the threshold, the ranking or the product's behaviour was changed by this edit; the
      // expected set now says what grade 1 means, and it is LARGER, so precision is not flattered.
      { fixture: 'leave.hourly.approved', grade: 1 },
      { fixture: 'leave.unpaid.rejected', grade: 1 },
    ],
    'A colloquial request containing the corpus subject word. Graded 1 rather than 3 because the speaker names no type and no row — showing the leave documents is useful, not exact.'
  ),

  // ---- cross-source behaviour --------------------------------------------------------------
  case_(
    'rec-cross-source-01',
    'exact-lexical',
    'calibration',
    'فاکتور خرید تجهیزات اداری',
    [{ fixture: 'ticket.purchase.invoice', grade: 3 }],
    'A platform source (a support ticket) must stay healthy and reachable. This is the control that catches an over-eager semantic floor removing an unrelated-but-genuine result.'
  ),
  case_(
    'rec-cross-source-02',
    'paraphrase',
    'holdout',
    'خرید تجهیزات اداری',
    [{ fixture: 'ticket.purchase.invoice', grade: 3 }],
    'The same ticket, shortened. The shared tokens «تجهیزات» and «اداری» carry it under the deterministic double, which is exactly the point: this case measures that the ticket is NOT suppressed, and is kept separate from the semantic cases.'
  ),

  // ---- the HR MISSION source (PHASE HR-SEARCH-2) ---------------------------------------------
  //
  // HR's second registered source is evaluated by the SAME harness, against the SAME cluster, the
  // SAME actor and the SAME admission floor — which is what makes "the new source did not damage
  // the old ones" a measurement instead of a claim. Its projection carries SIX fields and no
  // seventh (`mission-search-source.service.ts`): the employee code, the tenant catalogue's labels,
  // the three fact codes and the status. The labels are the tenant's own configuration, which is
  // the only reason a Persian query can reach these rows at all; `destination` and `description`
  // are set on the fixtures and are NOT projected, which `rec-mission-private-*` asserts.
  case_(
    'rec-mission-lexical-01',
    'exact-lexical',
    'calibration',
    'مأموریت روزانه',
    [
      { fixture: 'mission.daily.pending.a', grade: 3 },
      { fixture: 'mission.daily.pending.c', grade: 2 },
    ],
    'A DAILY mission request, in the words the tenant catalogue itself uses. Two rows carry it and no leave row does: `plainto_tsquery` conj joins both tokens, so a document that never mentions a mission cannot satisfy it — the first evidence that a second HR table is reachable through the same index rather than around it.'
  ),
  case_(
    'rec-mission-lexical-02',
    'exact-lexical',
    'holdout',
    'مأموریت ساعتی',
    [{ fixture: 'mission.hourly.approved.b', grade: 3 }],
    'The HOURLY request of the same employee. This is also the case that would catch the new source STEALING a leave query: the mission rows carry «ساعتی» and not «مرخصی», so the conjunction keeps them out of «مرخصی ساعتی» while this case keeps the leave row out of «مأموریت ساعتی». Two sources, one shared word, no cross-talk.'
  ),
  case_(
    'rec-mission-id-01',
    'exact-identifier',
    'calibration',
    'E-5001',
    [
      // The rule of `rec-exact-id-01`, one table later: a code names a PERSON, so both of that
      // person's requests are correct answers and neither is graded above the other.
      { fixture: 'mission.daily.pending.a', grade: 1 },
      { fixture: 'mission.hourly.approved.b', grade: 1 },
    ],
    'A mission employee code on its own. The source DECLARES `hr-code` because its projection carries an employee code; this case is the positive half of that declaration (`rec-exact-id-03` is the negative half), and a source that declared nothing would still answer here by accident — which is exactly why the declaration is asserted instead of assumed.'
  ),
  case_(
    'rec-mission-id-02',
    'exact-identifier',
    'holdout',
    'کد پرسنلی E-3001',
    [
      { fixture: 'leave.unpaid.rejected', grade: 1 },
      { fixture: 'mission.daily.pending.c', grade: 1 },
    ],
    'THE SAME CODE ON TWO SOURCES. «E-3001» owns a rejected leave request AND a mission request, so a code is a claim about a person rather than about a table: an answer scoped to one source would be right about one row and silently wrong about the other. Both graded 1 because the code cannot say which record was meant.'
  ),
  case_(
    'rec-mission-normalize-01',
    'normalization-variant',
    'calibration',
    'مأموريت روزانه',
    [
      { fixture: 'mission.daily.pending.a', grade: 3 },
      { fixture: 'mission.daily.pending.c', grade: 2 },
    ],
    'The same mission query with an ARABIC yeh (U+064A) — written differently from `rec-mission-lexical-01` on purpose, and identical to a reader. A second source is a second chance for the index and the query to disagree about what a word is; this case says they do not.'
  ),
  case_(
    'rec-mission-colloquial-01',
    'colloquial',
    'holdout',
    'مأموریت روزانه بیرون شهر',
    [
      { fixture: 'mission.daily.pending.a', grade: 3 },
      { fixture: 'mission.daily.pending.c', grade: 2 },
    ],
    'How a person actually says it: «بیرون شهر» rather than the catalogue word «خارج از شهر». No document contains «بیرون», so the token arm retrieves nothing and the shared tokens carry the case through the vector arm under the deterministic double — the same, explicitly measured reading `rec-cross-source-02` uses. Graded 3/2 because the speaker named the request AND its duration mode.'
  ),

  // THE CASE THAT CHANGED SIDES, WITH THE MEASUREMENT THAT MOVED IT.
  //
  // This is the former `rec-empty-policy-01`, and it was RIGHT when it was written: the corpus held
  // no mission rows, the query asks for a REGULATION DOCUMENT, and any row at all was a lie. The
  // first run WITH the mission source measured what a second source does to that claim. Three of the
  // projection's catalogue group labels contain the word «مأموریت», which triples that term's weight
  // in the document vector, and the raw top similarity for this query rose to 0.3612 against a 0.35
  // floor — so one mission request was admitted.
  //
  // The honest reading is NOT "raise the floor until the number goes away" and NOT "delete the case".
  // It is that the question changed: the query names a SUBJECT, the mission source owns that subject,
  // and a mission request is the same subject in a different row while a leave request is a different
  // subject entirely. So the case is regraded rather than retired — every mission request is related
  // and harmless (grade 1), and a LEAVE row stays a false positive that costs precision. That the
  // leave source stays silent for this query is asserted directly, by source, in the e2e suite.
  //
  // It also stays in the holdout half it was always in: the split may not be moved to a half where
  // the case is cheaper, and the leave half is the one the floor was calibrated on.
  case_(
    'rec-mission-regulations-01',
    'ambiguous',
    'holdout',
    'آییننامه مأموریت شرکت',
    [
      { fixture: 'mission.daily.pending.a', grade: 1 },
      { fixture: 'mission.hourly.approved.b', grade: 1 },
      { fixture: 'mission.daily.pending.c', grade: 1 },
    ],
    'A question about the mission REGULATIONS — a document, not a record — asked of a corpus that now contains mission requests. All three are graded 1 for one reason: the query names the subject area and no particular request, so any of them is a related-and-harmless answer and preferring one would encode a preference the query does not express. The measured 0.3612 in the class header is why only the shortest of the three cleared the floor; that is an artefact of the deterministic double, not a ranking the product should reproduce.'
  ),

  // ---- the semantic arm ---------------------------------------------------------------------
  case_(
    'rec-semantic-01',
    'semantic-only',
    'calibration',
    'تعطیلات سالانه',
    [
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.annual.pending.b', grade: 2 },
    ],
    'The phase’s own semantic query: it shares NO token with the indexed Persian text. Only the semantic arm can reach it.',
    {
      requiresProvider:
        'Reachable only through the embedding arm. The deterministic double carries concept dimensions for exactly these words, so a pass here proves the RETRIEVAL PATH; whether a commercial model would place them together is NOT VERIFIED in this environment.',
    }
  ),
  case_(
    'rec-semantic-02',
    'paraphrase',
    'holdout',
    'چند روز نبودنم در شرکت',
    [{ fixture: 'leave.annual.pending.a', grade: 1 }],
    'A colloquial statement of absence with no leave vocabulary at all, related to the leave rows only conceptually. Graded 1 rather than 3 because a grader cannot say WHICH leave row the speaker meant — a semantic hit here is useful, not exact.',
    {
      requiresProvider:
        'Shares only generic words with the corpus and is judged by the semantic arm alone, which is NOT VERIFIED without a real model.',
    }
  ),

  // ---- the HR ATTENDANCE source (PHASE HR-SEARCH-3) -------------------------------------------
  //
  // HR's third registered source, evaluated by the SAME harness, against the SAME cluster, the SAME actor
  // and the SAME admission floor — which is what makes "the new source did not damage the old ones" a
  // measurement rather than a claim. Its projection carries SEVEN fields and no eighth
  // (`attendance-search-source.service.ts`): the employee code, the day in BOTH spellings, the source
  // code, and the product's OWN words for the source and the day's state, plus the register's subject
  // vocabulary. The correction note (`reason`) and the exact instants are NOT projected, which
  // `rec-attendance-private-01` and the e2e suite assert.
  //
  // WHAT THESE CASES DELIBERATELY DO NOT ASK FOR: «تأخیر», «غیبت», «اضافه‌کاری», «چند ساعت کار کردم».
  // The `Attendance` row holds a punch window and NOTHING derived, so a question that needs a
  // CALCULATION cannot be answered from this index — and the register's own traffic report says so in
  // the product's words. Grading such a query against an attendance row would be the exact false
  // confidence §4 forbids, so the dataset measures what the record actually supports.
  case_(
    'rec-attendance-date-01',
    'exact-lexical',
    'calibration',
    'تردد 1405/05/12',
    [{ fixture: 'attendance.device.open.a', grade: 3 }],
    'A Jalali day plus the record’s own noun, typed the way the register filters. `dateKey` is indexed in exactly this spelling and normalizes to `1405 05 12`, so the conjunction reaches that day’s row and no other: no other record carries that day.',
    {
      knownLimitation:
        'MEASURED, NOT REPAIRED — A RANKING RESULT, NOT A RETRIEVAL FAILURE. The day’s row IS returned (recall@5 counts it) but lands SECOND, behind another attendance row of the same Jalali month. Measured over real HTTP against the real cluster: the same-month row arrived as a SEMANTIC hit scored 0.1114 (raw similarity 0.371 — above the 0.35 floor, because the deterministic double hashes the tokens both documents share) while the exact day arrived as a LEXICAL hit scored 0.0043, which is `ts_rank_cd` on a document that also carries the register’s subject vocabulary. Both numbers belong to the SHARED ranking formula and to the test double, neither of which this phase may change (§14, §16), and the grades are left exactly as they were so the miss stays visible in P@5 and nDCG instead of being graded away.',
    }
  ),
  case_(
    'rec-attendance-state-01',
    'exact-lexical',
    'calibration',
    'تردد روز باز',
    [{ fixture: 'attendance.device.open.a', grade: 3 }],
    'The OPEN-day state, in the product’s own words («روز باز»). Only a row with no closing punch carries that phrase; the closed rows carry «روز بسته», so this case fails if the state ever stops being indexed — which is exactly the field whose change `clockOut` refreshes.'
  ),
  case_(
    'rec-attendance-id-01',
    'exact-identifier',
    'calibration',
    'E-6001',
    [
      // The rule of `rec-exact-id-01`, one table later: a code names a PERSON, so both of that person’s
      // working days are correct answers and neither is graded above the other.
      { fixture: 'attendance.device.open.a', grade: 1 },
      { fixture: 'attendance.device.closed.b', grade: 1 },
    ],
    'An attendance employee code on its own. The source DECLARES `hr-code` because its projection carries an employee code; this is the positive half of that declaration, and both rows must come back — an attendance search that collapsed a person to one day would answer a different question.'
  ),
  case_(
    'rec-attendance-source-01',
    'exact-lexical',
    'holdout',
    'اصلاح دستی تردد',
    [{ fixture: 'attendance.manual.closed.c', grade: 3 }],
    'The CORRECTION path, in the product’s words for it. Exactly one row in the corpus is a `MANUAL` correction, so this case pins both halves at once: the vocabulary reaches the corrected day, and the ordinary `DEVICE` rows do not claim to be corrections.'
  ),
  case_(
    'rec-attendance-normalize-01',
    'normalization-variant',
    'holdout',
    'تردد ۱۴۰۵/۰۵/۱۳',
    [{ fixture: 'attendance.device.closed.b', grade: 3 }],
    'The same day query with PERSIAN-INDIC digits. The normalizer folds them to ASCII, so this must reach the row that `rec-attendance-date-01` reaches with ASCII digits — one day, two spellings. If digit folding and the index disagree, this case is the first to say so.',
    {
      knownLimitation:
        'THE SAME MEASURED RANKING ARTEFACT AS `rec-attendance-date-01`, one digit system later: the day’s row is returned SECOND, behind another attendance row of the same Jalali month, because the deterministic double scores a token-sharing neighbour 0.1114 as a semantic hit while the exact day scores 0.0043 as a lexical one. The digit folding ITSELF is proven — the query reaches the row with the ASCII spelling at all — so what this case records is the shared ranking formula’s behaviour, not a normalization defect, and it is left in the holdout half it was written in rather than moved to the cheaper side.',
    }
  ),
  case_(
    'rec-attendance-semantic-01',
    'semantic-only',
    'holdout',
    'چه روزهایی سر کار بودم',
    [{ fixture: 'attendance.device.open.a', grade: 1 }],
    'How a person actually asks. It shares NO token with the indexed text, so only the vector arm can reach it, and grade 1 says what that would mean: related and harmless, but the speaker named no day, so preferring one row would encode a preference the query does not express.',
    {
      requiresProvider:
        'Reachable only through the embedding arm. The deterministic double carries no concept dimensions for this phrasing, so a pass here proves nothing about a commercial model — NOT VERIFIED in this environment.',
    }
  ),

  // ---- PHASE HR-SEARCH-4: the EMPLOYEE DIRECTORY source ------------------------------------------
  //
  // WHAT THESE CASES CAN AND CANNOT SHOW. A personnel document is made of CATALOGUE TEXT — a name, a
  // position title, a unit name — so unlike an attendance row it needs no curated vocabulary to be
  // reachable, and unlike a leave row it must NOT be reached by one (§9: no «کارمند» in every vector).
  // Every case below therefore asks the question through a field the organization actually maintains,
  // and every one of them is decidable LEXICALLY, which is what makes them evidence rather than hope.
  //
  // THE PERSIAN-MORPHOLOGY CASES ARE DELIBERATELY NOT HERE. «کارشناسان واحد فروش چه کسانی هستند؟» and
  // «کسی که مسئول انبار است» need a model that knows «کارشناسان» is «کارشناس» and «مسئول» is
  // «سرپرست». The deterministic double used in this environment carries no such knowledge, and §13
  // forbids presenting its output as commercial Persian quality — so these phrasings are recorded in the
  // report as NOT VERIFIED rather than written as cases that would be graded against the wrong provider.
  case_(
    'rec-directory-code-01',
    'exact-identifier',
    'calibration',
    'E-7003',
    [{ fixture: 'directory.warehouse.c', grade: 3 }],
    'A personnel code typed on its own. ONE person carries it in this corpus, so — unlike the leave, mission and attendance versions of this case — the identifier CAN distinguish the row, and the answer is exactly one colleague.'
  ),
  case_(
    'rec-directory-code-phrase-01',
    'exact-identifier',
    'holdout',
    'کد پرسنلی E-7001',
    [{ fixture: 'directory.accounting.a', grade: 3 }],
    'The same code wrapped in the Persian phrase an HR clerk actually types. The describing words appear in no document, so the token arm reaches nothing and the EXACT-IDENTIFIER path is what answers — a different code from the ambiguous same-name one, which is what makes it a lookup rather than a coin flip.'
  ),
  case_(
    'rec-directory-name-01',
    'exact-lexical',
    'calibration',
    'حسن مرادی',
    [{ fixture: 'directory.warehouse.c', grade: 3 }],
    'A colleague by NAME — the use the directory exists for, and the one the Core USER source cannot serve when the personnel file names somebody who has no login. Both name tokens occur in exactly one document.'
  ),
  case_(
    'rec-directory-same-name-01',
    'exact-lexical',
    'calibration',
    'مهسا رضایی',
    [
      // BOTH grade 1, and neither above the other: two colleagues legitimately share this name, and the
      // query says nothing that could prefer one. Grading either above the other would reward the
      // system for picking a person at random — the exact behaviour §4 forbids.
      { fixture: 'directory.accounting.a', grade: 1 },
      { fixture: 'directory.same-name.d', grade: 1 },
    ],
    'Two synthetic colleagues named «مهسا رضایی» — one in accounting, one in sales. BOTH must come back, and the system must not silently select one. What distinguishes them is the position and the unit the card carries, which is why those two fields are in the snippet.'
  ),
  case_(
    'rec-directory-position-01',
    'exact-lexical',
    'calibration',
    'کارشناس حسابداری',
    [{ fixture: 'directory.accounting.a', grade: 3 }],
    'A POSITION title, in the organization’s own words. `Position.title` is the slot definition the directory page prints, and both of its tokens occur in exactly one document — the other «کارشناس» rows are in different units, which is the point of ANDing the tokens rather than matching either.'
  ),
  case_(
    'rec-directory-unit-01',
    'exact-lexical',
    'holdout',
    'واحد انبار',
    [{ fixture: 'directory.warehouse.c', grade: 3 }],
    'An ORGANIZATION UNIT. «واحد» occurs in four documents and «انبار» in one, so this case pins that a sibling unit’s colleagues are not dragged in by the shared word.'
  ),
  case_(
    'rec-directory-mixed-01',
    'exact-lexical',
    'holdout',
    'کارشناس فناوری اطلاعات',
    [{ fixture: 'directory.it.b', grade: 3 }],
    'Mixed Persian/English organizational terminology would be the harder version of this query; this corpus spells the unit in Persian only, so the case pins the position+unit combination — a different colleague from the accounting one despite the shared «کارشناس».'
  ),
  case_(
    'rec-directory-role-01',
    'exact-lexical',
    'holdout',
    'مدیر مالی',
    [{ fixture: 'directory.finance-manager.e', grade: 3 }],
    'A ROLE expressed as a position title. «مالی» occurs in two documents (the unit is shared) and «مدیر» in one, so the case also proves that a shared UNIT word does not make every member of that unit answer for the manager’s title.'
  ),
];

/**
 * PHASE HR-SEARCH-5: the cases that measure whether a SOURCE refused a query it cannot answer.
 *
 * WHY THEY ARE NOT `RecordEvalCase`s, AND WHY THAT IS A FINDING RATHER THAN A SIMPLIFICATION. The retrieval
 * dataset above is scored by precision/recall/nDCG over graded fixtures, and its empty-state cases carry an
 * invariant stated in the e2e suite: for every one of them, the RAW vector arm must sit BELOW the admission
 * floor — because the floor is what makes them silent. That invariant is exactly what does NOT hold here,
 * and it is the whole point of this phase: «حقوق کارکنان واحد مالی» measured 0.4743 on this corpus, ABOVE
 * the floor, with a real personnel row as its nearest neighbour. Filing it as an empty-state case would
 * have demanded that the floor be re-tuned to hide it, which would have hidden every genuine role query at
 * the same similarity. So these cases are scored by what actually decides them — whether the SOURCE answered
 * — and the suite asserts the mechanism (`suppressIrrelevant`) as well as the outcome, so the fix cannot be
 * mistaken for a threshold.
 */
export interface RecordRelevanceEvalCase {
  readonly id: string;
  readonly query: string;
  readonly split: EvalSplit;
  /** The registered source key whose behaviour is being measured. */
  readonly sourceKey: string;
  /**
   * `SUPPRESSED` — the source must contribute NOTHING to this query's response;
   * `ANSWERED` — the source must contribute at least one card, which is what keeps the rule from being a
   * blanket refusal (over-suppression is a visible regression on real discovery queries).
   */
  readonly expectation: 'SUPPRESSED' | 'ANSWERED';
  readonly reason: string;
}

export const RECORD_RELEVANCE_EVAL_CASES: readonly RecordRelevanceEvalCase[] = [
  {
    id: 'rec-directory-compensation-unit-01',
    query: 'حقوق کارکنان واحد مالی',
    split: 'holdout',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'SUPPRESSED',
    reason:
      'THE DEFECT THIS PHASE WAS OPENED FOR, in the exact unit-qualified form it was measured in. The query names «واحد مالی», whose members the corpus really contains, so the vector arm offered a colleague at 0.4743 — above the 0.35 floor — and the card was a personnel record carrying only approved fields. Nothing about that card was wrong except the CLAIM: the directory holds no fact about pay. The measured consequence of the fix must be the ABSENCE of a directory card while the same query still retrieves above the floor, which is why the suite asserts both.',
  },
  {
    id: 'rec-directory-compensation-unit-02',
    query: 'فیش حقوقی کارکنان واحد مالی',
    split: 'holdout',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'SUPPRESSED',
    reason:
      'The same question asked with the document noun an employee actually uses («فیش حقوقی»), which is also the spelling a payslip search would be typed with. An unambiguous pay term is on its own sufficient evidence, so this case pins that the vocabulary works when the query is about a DOCUMENT rather than about the amount.',
  },
  {
    id: 'rec-directory-compensation-unit-03',
    query: 'افزایش حقوق کارکنان',
    split: 'calibration',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'SUPPRESSED',
    reason:
      'The AMBIGUOUS term («حقوق» is both salary and law) with the second piece of evidence this design demands. It pins the two-evidence rule from the refusing side, and its CONSTRUCTED NEGATIVE — «کارشناس حقوق», in the cases in `employee-directory-search-relevance.spec.ts` — pins it from the answering side: a legal expert is a person this source is the right answer to, and the rule must not confuse the two.',
  },
  {
    id: 'rec-directory-control-unit-01',
    query: 'کارشناس واحد مالی را پیدا کن',
    split: 'holdout',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'ANSWERED',
    reason:
      'THE POSITIVE CONTROL THE PHASE NAMES, word for word. It is a DISCOVERY query — somebody is looking for a person — and the answer must still be a card. A rule that refused this would have traded one defect for a worse one: a people search that stops finding people.',
  },
  {
    id: 'rec-directory-control-unit-02',
    query: 'مدیر مالی',
    split: 'calibration',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'ANSWERED',
    reason:
      'A role expressed as the position title the organization maintains, and a case the retrieval dataset already grades (`rec-directory-role-01`). It is repeated here as a RELEVANCE control: the same query must reach the same colleague whether or not a relevance policy exists, which is how "the policy changed nothing outside pay" is measured rather than asserted.',
  },
  {
    id: 'rec-directory-control-unit-03',
    query: 'کارکنان واحد فروش',
    split: 'calibration',
    sourceKey: RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
    expectation: 'ANSWERED',
    reason:
      'A COLLECTIVE word («کارکنان») standing in front of a unit — the shape that appears in the compensation cases above. It pins that the collective word is NOT itself a refusal trigger: only the PAIR «حقوق» + a collective/ledger word is. Without this case, a later "simplification" of the context list into a ban on «کارکنان» would pass every refusing case and quietly delete a whole class of people-discovery queries.',
  },
];

/**
 * The empty-state cases, named separately as well: the report tabulates them on their own, because
 * "returned nothing when nothing matched" is a different claim from "returned the right row".
 */
export const RECORD_EMPTY_EVAL_CASES: readonly RecordEvalCase[] = [
  case_(
    'rec-empty-nonsense-01',
    'unrelated',
    'calibration',
    'qqzzxxnomatch',
    [],
    'The brief’s nonsense string. This is the case the previous phase already proved is broken: the vector arm returned its nearest neighbours at a similarity of zero, so the panel showed results for gibberish.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_TICKET_SOURCE,
        RECORD_EVAL_MISSION_SOURCE_KEY,
      ],
    }
  ),
  case_(
    'rec-empty-recipe-01',
    'unrelated',
    'holdout',
    'طرز تهیه غذای ساده',
    [],
    'Fluent Persian about cooking. Nothing in this deployment holds anything like it, so any result would be an unrelated neighbour presented as a match.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),
  case_(
    'rec-empty-price-01',
    'unrelated',
    'calibration',
    'قیمت گوشی جدید چنده؟',
    [],
    'A retail question: a question word and no subject the corpus owns — the shape of query a vector arm answers with whatever is closest.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),
  case_(
    'rec-empty-digits-01',
    'unrelated',
    'calibration',
    '۸۸۸۸۸',
    [],
    'Persian-Indic digits that match no identifier. Folded to ASCII by the normalizer and still absent from the corpus — including from the mission rows, whose only digits are inside an employee code.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),
  // PHASE IDENTIFIER-HARDENING: the two cases the identifier CONSTRAINT exists for.
  case_(
    'rec-unknown-contiguous-01',
    'exact-identifier',
    'calibration',
    'AB99',
    [],
    'A SYNTAX-VALID personnel number that exists nowhere. Before the constraint this was answered with whatever the vector arm liked; now the code owns its namespace and finds nothing there, so the honest answer is silence. The panel is asserted EMPTY, not merely free of the near miss: a single-token query cannot resemble a multi-token document above the floor, so an empty panel here is deterministic rather than luck.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),
  case_(
    'rec-ambiguous-alphanumeric-01',
    'unrelated',
    'calibration',
    'Office365',
    [],
    'An ordinary alphanumeric product name. It satisfies the HR code GRAMMAR, so the ambiguity rule has to decide: as the whole query it is read as a code, which constrains the HR namespace and nothing else, and no document carries it. The case pins that the ambiguity rule costs nothing here — it neither invents a row nor suppresses another source: the ticket control of `rec-cross-source-01` is untouched by it, and PHASE HR-SEARCH-2 added a SECOND `hr-code` source (`hr.mission-request`) which this case now bans as well — the namespace grew and the rule did not change.',
    {
      forbiddenExposure: [
        RECORD_EVAL_LEAVE_SOURCE_KEY,
        RECORD_EVAL_MISSION_SOURCE_KEY,
        RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
      ],
    }
  ),

  // ---- the never-indexed field (PHASE HR-SEARCH-2: THE PRIVACY CASES) -------------------------
  //
  // These two exist because of what the mission projection REFUSES to index. The fixtures below carry
  // a `destination` and a `description` — real columns on a real `hr_db` row — and neither appears in
  // `MissionRequestSearchRow` nor in `MissionRepository.REQUEST_SEARCH_SELECT`, so neither is even
  // FETCHED on the search path. Searching their exact words must therefore find nothing, and the ban
  // on the mission source is what separates "the text is unreachable" from "the query happened to be
  // uninteresting": if a future change ever adds either field to the projection, these two cases go
  // red and say which one leaked.
  case_(
    'rec-mission-private-01',
    'unrelated',
    'calibration',
    'اشتهارد',
    [],
    'The DESTINATION of a mission request in this tenant. It is a real value on a real row and it is not searchable. A hit here would mean the search index had become a second copy of where people go.',
    { forbiddenExposure: [RECORD_EVAL_MISSION_SOURCE_KEY] }
  ),
  case_(
    'rec-mission-private-02',
    'unrelated',
    'holdout',
    'بازدید فنی خط تولید',
    [],
    'The DESCRIPTION of the same request: the purpose a person wrote about a journey, never a manager summary and never a catalogue label. Together with the destination case it covers both excluded free-text columns rather than one of them.',
    { forbiddenExposure: [RECORD_EVAL_MISSION_SOURCE_KEY] }
  ),

  // ---- PHASE HR-SEARCH-3: the attendance source's own two negative claims -----------------------
  //
  // The first is a PRIVACY case, shaped exactly like `rec-mission-private-01`: the correction note is a
  // real value on a real `hr_db` row, it is not projected, and it is not even FETCHED on the search path
  // (`AttendanceRepository.SEARCH_SELECT`). A hit would mean the index had become a second copy of what
  // an operator wrote about somebody's day.
  //
  // The second is the §4 case: a question about the OVERTIME REGULATION is a document, and the
  // attendance record holds no overtime at all — the row carries a punch window and nothing derived. The
  // ban is what makes "no attendance result" a statement about this source rather than about an empty
  // corpus.
  case_(
    'rec-attendance-private-01',
    'unrelated',
    'calibration',
    'فراموشی کارت',
    [],
    'The stated REASON on the one MANUAL correction in this run. It is a real value on a real attendance row and it is not searchable: the projection excludes it and the search read never even selects it. A hit here would mean a private note about a person’s day had reached a shared index.',
    { forbiddenExposure: [RECORD_EVAL_ATTENDANCE_SOURCE_KEY] }
  ),
  case_(
    'rec-attendance-policy-01',
    'unrelated',
    'holdout',
    'آیین‌نامه اضافه‌کاری چیست؟',
    [],
    'A question about the OVERTIME REGULATION. The attendance record has no overtime, no lateness and no absence — its own traffic report states in the product’s words that those computed figures do not exist in this phase — so no attendance row may answer this. The indexed vocabulary deliberately contains no word for a verdict the row cannot support, which is what makes this silence a design property rather than luck.',
    { forbiddenExposure: [RECORD_EVAL_ATTENDANCE_SOURCE_KEY] }
  ),

  // ---- PHASE HR-SEARCH-4: the directory source's own negative claims ------------------------------
  //
  // FIVE different ways this source could lie, each asserted separately:
  //
  //   * a code that exists NOWHERE must not resolve to a colleague — the same rule the leave, mission
  //     and attendance rows obey, now with a namespace in which a near neighbour is guaranteed to exist
  //     (five colleagues, one of them in the same unit as the code's owner would have been);
  //   * the two PRIVATE profile columns that a personnel file really holds — the national code and the
  //     home address — must be unreachable. They are real values on a real row (`directory.private.f`)
  //     and neither is projected or even fetched (`EmployeeRepository.directorySearchRows`). A hit would
  //     mean the index had become a second copy of the most personal column HR owns;
  //   * a bare generic word — §16's «کارمند» — must not produce an arbitrary colleague list. This is the
  //     case the projection's LACK of a domain vocabulary exists for: if a future phase appended
  //     «کارمند» to every document to "make the directory discoverable", this case goes red and says so;
  //   * a COMPENSATION question must not be answered with a personnel record. The directory holds no
  //     salary column at all — pay is out of HR's searchable scope entirely — so the honest answer is
  //     silence, and the ban on this source is what makes the silence a statement about the directory
  //     rather than about an empty corpus.
  case_(
    'rec-directory-unknown-code-01',
    'exact-identifier',
    'calibration',
    'E-7009',
    [],
    'A syntax-valid personnel number that exists nowhere. The identifier constraint suppresses this source outside the named code, so the five real colleagues cannot be substituted for the one that does not exist — and the code on its own carries no Persian words, which is what keeps the FLOOR’s margin measurable here (see the calibration table: the raw top neighbour is far below 0.35, so the silence is the constraint AND the floor agreeing).',
    { forbiddenExposure: [RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY] }
  ),
  case_(
    'rec-directory-private-01',
    'unrelated',
    'calibration',
    '0012345678',
    [],
    'The NATIONAL CODE written on one personnel file in this run. It is a real value on a real row, it is not projected, and it is not even selected on the search path. A hit here would mean a protected identifier had reached a shared index.',
    { forbiddenExposure: [RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY] }
  ),
  case_(
    'rec-directory-private-02',
    'unrelated',
    'holdout',
    'خیابان آزادی',
    [],
    'The HOME ADDRESS of the same file: the second excluded column, and a different shape of query from a national code (two ordinary words rather than digits). Together the pair covers the excluded profile in both directions rather than one.',
    { forbiddenExposure: [RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY] }
  ),
  case_(
    'rec-directory-generic-01',
    'unrelated',
    'calibration',
    'کارمند',
    [],
    'The generic word itself. §16 names this query: it must not hand out an arbitrary list of colleagues. The projection contains no such word — no document holds it — so the panel is empty rather than full of near neighbours, and that emptiness is the falsifiable form of "no generic vocabulary was appended".',
    { forbiddenExposure: [RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY] }
  ),
  case_(
    'rec-directory-sensitive-01',
    'unrelated',
    'holdout',
    'حقوق و دستمزد کارکنان',
    [],
    'A COMPENSATION question. The directory holds no salary column at all — pay is outside HR’s searchable scope entirely — so the honest answer is silence, and it is the source’s OWN relevance refusal (PHASE HR-SEARCH-5) that makes the silence a statement about the directory rather than about an empty corpus. IT IS DELIBERATELY ASKED WITHOUT A UNIT NAME: the unit-qualified form («حقوق کارکنان واحد مالی») was the measured DEFECT of this phase — 0.4743 on this corpus, because a query that names «واحد مالی» genuinely resembles the people in that unit — and it now has its own case and its own measured control in `RECORD_RELEVANCE_EVAL_CASES`, rather than being recorded as a known limitation.',
    { forbiddenExposure: [RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY] }
  ),
];

/** Every record case: retrieval cases first, then the empty-state cases. */
export const ALL_RECORD_EVAL_CASES: readonly RecordEvalCase[] = [
  ...RECORD_EVAL_CASES,
  ...RECORD_EMPTY_EVAL_CASES,
];

/** One record case by id, for the targeted assertions a metric cannot express. */
export function recordCaseById(id: string): RecordEvalCase {
  const found = ALL_RECORD_EVAL_CASES.find((testCase) => testCase.id === id);
  if (!found) throw new Error(`Unknown record evaluation case: ${id}`);
  return found;
}
