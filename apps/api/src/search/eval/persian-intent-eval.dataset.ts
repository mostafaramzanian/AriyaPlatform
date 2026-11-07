import type { EvalKind, EvalSplit, IntentEvalCase } from './persian-eval.types';

/**
 * PHASE SEMANTIC-QUALITY: the PERSIAN INTENT-DISCOVERY EVALUATION DATASET.
 *
 * WHERE THIS FILE SITS IN THE REPOSITORY, AND WHY
 * ----------------------------------------------
 * It is production source, not test-only, and that is a deliberate trade. The dataset is consumed by
 * two harnesses in two different Jest projects — `persian-intent-quality.spec.ts` (unit, no
 * database, `rootDir: src`) and `test/persian-record-quality.e2e-spec.ts` (real HTTP + real
 * PostgreSQL) — and `tsconfig.json` sets `rootDir: ./src`, which a `test/**` import cannot satisfy.
 * One copy of the data, reachable from both, was worth more than keeping the fixture strictly under
 * `test/`. The file is pure data: it imports two types and nothing else, it is never imported by a
 * Nest module, and it compiles into the same output either way.
 *
 * HOW THE GROUND TRUTH WAS PRODUCED (the method, so it can be audited)
 * -------------------------------------------------------------------
 * 1. The catalogue was read first — `intent-catalogue.ts` is the ONLY source of valid ids, and every
 *    `acceptable`/`forbidden` value below is one of its 46 entries. `persian-eval.dataset.spec.ts`
 *    fails on an id the catalogue does not declare, so the dataset cannot drift away from it.
 * 2. For each case the expected answer was written from the CAPABILITY, not from the system's
 *    behaviour: "which existing page does this person want?" was answered by reading the route the
 *    entry names. That is what keeps the labels independent of the implementation being measured —
 *    a label copied from an observed result measures nothing.
 * 3. Where two capabilities are genuinely both defensible the case is labelled `ambiguous` and must
 *    name the confident wrong answer it must avoid. The alternative was to pick the implementation's
 *    favourite and call it truth, which is how a dataset stops being evidence.
 * 4. The negative and hard-negative cases were written BEFORE any threshold was touched, and
 *    `hard-negative` means "shares vocabulary with the capability it must not reach" — the category
 *    that makes a lexical arm honest.
 *
 * THE SEVEN REQUIRED LEAVE SENTENCES ARE HERE, VERBATIM, IN THE PHASE BRIEF'S OWN WORDS. Most of
 * them contain neither «مرخصی» nor any other word the catalogue knows, which is the entire point:
 * they are the acceptance criterion for "understanding what the person meant, not what they typed".
 */

/**
 * A `positive` case. `acceptable[0]` is the answer a reviewer would give first; a second id is
 * included only when a different-but-equally-correct destination exists.
 */
const positive = (
  id: string,
  namespace: string,
  split: EvalSplit,
  query: string,
  acceptable: readonly string[],
  reason: string,
  extra: Partial<IntentEvalCase> = {}
): IntentEvalCase => ({
  id,
  query,
  namespace,
  kind: 'positive',
  split,
  expectation: 'suggest',
  acceptable,
  reason,
  ...extra,
});

/**
 * A `negative` or `hard-negative` case: `acceptable` is empty by definition, and `forbidden` names
 * the capabilities the query must NOT reach.
 */
const rejection = (
  kind: Extract<EvalKind, 'negative' | 'hard-negative'>,
  id: string,
  namespace: string,
  split: EvalSplit,
  query: string,
  reason: string,
  forbidden: readonly string[] = []
): IntentEvalCase => ({
  id,
  query,
  namespace,
  kind,
  split,
  expectation: 'abstain',
  acceptable: [],
  ...(forbidden.length === 0 ? {} : { forbidden }),
  reason,
});

/**
 * An `ambiguous` case: at least two acceptable ids, and `either` — abstaining is ALSO correct.
 *
 * `forbidden` is what makes these useful rather than a free pass: every ambiguous case names the
 * capability that would be a CONFIDENT WRONG ANSWER, and the harness fails if it appears.
 */
const ambiguous = (
  id: string,
  namespace: string,
  split: EvalSplit,
  query: string,
  acceptable: readonly string[],
  forbidden: readonly string[],
  reason: string
): IntentEvalCase => ({
  id,
  query,
  namespace,
  kind: 'ambiguous',
  split,
  expectation: 'either',
  acceptable,
  forbidden,
  reason,
});

/**
 * HR: leave and mission, the two capabilities the phase's mandatory scenario exercises.
 *
 * A NOTE ON `hr.leave.create` VERSUS `hr.leave.mine`, WHICH SHARE A ROUTE. They are separate
 * catalogue entries pointing at the same page (`/home/hr/leave`), and the resolver keeps only the
 * highest-scoring one per route. So a case labelled with one of them asserts something real (which
 * capability the sentence describes) while the user-visible consequence of getting it "wrong" is
 * nil: both land on the page that files AND lists leave. The labels stay strict — a reviewer
 * reading them should be able to see what the sentence means — and this note is here so nobody
 * later "fixes" the strictness into leniency.
 */
const HR_INTENT_CASES: readonly IntentEvalCase[] = [
  // ---- the mandatory scenario: no «مرخصی» anywhere in the sentence -------------------------
  positive(
    'hr-leave-paraphrase-01',
    'hr',
    'calibration',
    'میخوام چند روز سر کار نیام، کار شخصی دارم',
    ['hr.leave.create'],
    'A colloquial first-person statement of intended absence for personal reasons. The person is announcing a plan, not searching for a record, and «سر کار نیام» is the ordinary way to say it. «مرخصی» appears nowhere.'
  ),
  positive(
    'hr-leave-paraphrase-02',
    'hr',
    'holdout',
    'چند روز نمیتونم شرکت باشم',
    ['hr.leave.create'],
    'The same intent, even shorter: an inability to attend for a few days. No request verb and no feature name — the sentence is a statement about the speaker, and the capability that owns it is leave.',
    {
      requiresSemanticArm:
        'Measured: the sentence contains no term, phrase or collocation this catalogue owns — «نمیتونم»، «شرکت» and «باشم» are ordinary words, and curating them would make every negation a leave request. Only the embedding arm can reach this, so with no credential the correct behaviour is to stay silent, and the report records it as UNREACHED rather than as a pass.',
    }
  ),
  positive(
    'hr-leave-paraphrase-03',
    'hr',
    'calibration',
    'برای چند روز باید از کارم مرخص بشم',
    ['hr.leave.create'],
    '«مرخص بشم» is the verbal form of «مرخصی». A catalogue that lists only the noun misses the most common colloquial way of asking.'
  ),
  positive(
    'hr-leave-paraphrase-04',
    'hr',
    'holdout',
    'لازمه چند روز استراحت کاری داشته باشم',
    ['hr.leave.create'],
    'Restated as a need for work-rest. «استراحت کاری» carries the meaning with none of the leave vocabulary, and a person who types it wants the leave page.'
  ),
  positive(
    'hr-leave-paraphrase-05',
    'hr',
    'calibration',
    'یه درخواست دارم که چند روز محل کار نباشم',
    ['hr.leave.create'],
    'The noun «درخواست» appears alone — not as «درخواست مرخصی» — and the absence is stated as «محل کار نباشم». A catalogue that knows only the fixed phrase cannot see this sentence at all.'
  ),
  positive(
    'hr-leave-paraphrase-06',
    'hr',
    'holdout',
    'برای کار شخصی چند روز نمیتونم حضور داشته باشم',
    ['hr.leave.create'],
    'Personal business, expressed as attendance the speaker cannot provide. Attendance is a defensible secondary answer; the leave page is where filing happens, and it is the answer a reviewer gives first.',
    {
      requiresSemanticArm:
        'Measured: the absence is expressed as «حضور داشته باشم», a generic attendance phrase with no capability vocabulary in it. Curating it as a leave idiom would make the leave page the answer to every question containing «حضور», so it is deliberately left to the embedding arm and reported as UNREACHED.',
    }
  ),
  positive(
    'hr-leave-paraphrase-07',
    'hr',
    'calibration',
    'میخوام غیبت چند روز آیندهام رو هماهنگ کنم',
    ['hr.leave.create'],
    'Absence as a thing to COORDINATE — phrased with the one word the catalogue already knows for it («غیبت») and no leave noun at all.'
  ),

  // ---- the capability's own vocabulary, in several registers -------------------------------
  positive(
    'hr-leave-canonical-01',
    'hr',
    'calibration',
    'میخوام مرخصی ثبت کنم',
    ['hr.leave.create'],
    'The canonical sentence, already pinned by `intent-ranking.spec.ts`. Kept in the evaluation set so a vocabulary change cannot silently regress the case that worked before this phase.'
  ),
  positive(
    'hr-leave-mine-01',
    'hr',
    'holdout',
    'مرخصیهای من رو نشون بده',
    ['hr.leave.mine'],
    'Plural plus possessive: an inventory of one’s own leave, not a new request. The operator is "show me", and the answer is the list.'
  ),
  positive(
    'hr-leave-mine-02',
    'hr',
    'calibration',
    'مانده مرخصی من چقدره',
    ['hr.leave.mine'],
    'A balance question about one’s own entitlement — the most common leave question in any HR system, and answerable only on the leave page.'
  ),
  positive(
    'hr-leave-mine-03',
    'hr',
    'holdout',
    'وضعیت درخواست مرخصیم رو ببینم',
    ['hr.leave.mine'],
    '«مرخصیم» with the possessive enclitic written attached; the normalizer must fold it onto «مرخصی» for this to reach any leave capability at all.'
  ),
  positive(
    'hr-leave-approvals-01',
    'hr',
    'calibration',
    'درخواستهایی که باید مرخصی رو تایید کنم',
    ['hr.leave.approvals'],
    'A manager asking for the leave decisions waiting on them. The approver verb and the leave subject together name the approval tray, not the filing page.'
  ),
  positive(
    'hr-leave-approvals-02',
    'hr',
    'holdout',
    'مرخصیهای در انتظار تایید',
    ['hr.leave.approvals'],
    'The curated approval phrase. Included so the evaluation set covers what the existing unit fixture covers rather than a disjoint half of reality.'
  ),
  positive(
    'hr-leave-approvals-03',
    'hr',
    'calibration',
    'کارتابل مرخصی کجاست',
    ['hr.leave.approvals'],
    '«کارتابل» means an approvals tray. A navigation verb around it does not turn it into a filing request.'
  ),
  positive(
    'hr-leave-team-01',
    'hr',
    'holdout',
    'مرخصی تیم من رو ببینم',
    ['hr.leave.team'],
    'A manager’s view of their own team’s leave: the same subject as the personal cases, a different scope word, and the scope word is what selects the team surface.'
  ),
  positive(
    'hr-leave-team-02',
    'hr',
    'calibration',
    'غیبتهای زیرمجموعههام این ماه',
    ['hr.leave.team'],
    'Absences of one’s reports, over a period. «زیرمجموعههام» carries a plural possessive enclitic as well as the scope.'
  ),
  positive(
    'hr-leave-policies-01',
    'hr',
    'holdout',
    'سیاستهای مرخصی سازمان رو کجا تنظیم میکنن',
    ['hr.leave.policies'],
    'Configuring the organisation’s leave POLICY — neither filing nor reading a request. «سیاستهای مرخصی» is a curated utterance.'
  ),
  positive(
    'hr-leave-policies-02',
    'hr',
    'calibration',
    'انواع مرخصی رو میخوام تعریف کنم',
    ['hr.leave.policies'],
    'Defining leave TYPES is policy administration, and a person who wants this must not land on their own request list.'
  ),

  // ---- business travel ---------------------------------------------------------------------
  positive(
    'hr-mission-create-01',
    'hr',
    'calibration',
    'میخوام ماموریت اداری ثبت کنم',
    ['hr.mission.create'],
    'The canonical mission sentence. «ماموریت» without the hamza is a DIFFERENT token to the normalizer than «مأموریت», and both spellings are in daily use.'
  ),
  positive(
    'hr-mission-create-02',
    'hr',
    'holdout',
    'درخواست مأموریت کاری برای فردا رو ثبت کن',
    ['hr.mission.create'],
    'The formal spelling, with an explicit date. A request verb plus the mission subject.'
  ),
  positive(
    'hr-mission-create-03',
    'hr',
    'calibration',
    'باید برای کار شرکت به شهر دیگری بروم',
    ['hr.mission.create'],
    'The phase brief’s own travel sentence, and it names no capability at all: "I have to go to another city for company business" IS the description of a mission request. Recognising it needs either a curated travel-expression vocabulary or a real embedding model — this case exists to show which.'
  ),
  positive(
    'hr-mission-create-04',
    'hr',
    'holdout',
    'چطور برای سفر کاری درخواست بدم',
    ['hr.mission.create'],
    '«سفر کاری» is the everyday synonym for a mission; a catalogue that only lists «مأموریت» cannot reach it.'
  ),
  positive(
    'hr-mission-mine-01',
    'hr',
    'calibration',
    'مأموریتهای من رو نشون بده',
    ['hr.mission.mine'],
    'One’s own missions, not a new one.'
  ),
  positive(
    'hr-mission-mine-02',
    'hr',
    'holdout',
    'وضعیت ماموریتهای ثبتشده من',
    ['hr.mission.mine'],
    'Missions already filed, with the colloquial spelling of the subject word.'
  ),
  positive(
    'hr-mission-approvals-01',
    'hr',
    'calibration',
    'مأموریتهای در انتظار تایید من',
    ['hr.mission.approvals'],
    'The approval tray for missions: the pending phrase plus the mission subject.'
  ),
  positive(
    'hr-mission-approvals-02',
    'hr',
    'holdout',
    'میخوام ماموریت کارمندا رو تصویب کنم',
    ['hr.mission.approvals'],
    '«تصویب» is a curated approval verb — a second way to say "approve" that a vocabulary of only «تایید» would miss.'
  ),

  // ---- attendance ---------------------------------------------------------------------------
  positive(
    'hr-attendance-mine-01',
    'hr',
    'calibration',
    'کارکرد این ماه من چقدره',
    ['hr.attendance.mine'],
    'A personal hours-worked question. «کارکرد» is the platform’s own word for it and is a curated term.'
  ),
  positive(
    'hr-attendance-mine-02',
    'hr',
    'holdout',
    'ترددهای من رو ببینم',
    ['hr.attendance.mine'],
    'One’s own traffic records, plural and possessive.'
  ),
  positive(
    'hr-attendance-mine-03',
    'hr',
    'calibration',
    'میخواهم ببینم امروز چند ساعت کار کردهام',
    ['hr.attendance.mine'],
    'The phase brief’s hours-worked sentence, phrased with no attendance vocabulary at all: "how many hours have I worked today" is a question about the personal attendance record, and reaching it depends on the travel/absence expression space rather than on a single keyword.'
  ),
  positive(
    'hr-attendance-mine-04',
    'hr',
    'holdout',
    'ورود و خروج من امروز',
    ['hr.attendance.mine'],
    'The curated «ورود و خروج» term with a self scope.'
  ),
  positive(
    'hr-attendance-register-01',
    'hr',
    'calibration',
    'حضور غیاب همه کارکنان رو ببینم',
    ['hr.attendance.register'],
    'The whole organisation’s attendance — the register scope, not the personal one. «حضور غیاب» (missing «و») is a curated misspelling that the normalizer cannot infer.'
  ),
  positive(
    'hr-attendance-traffic-01',
    'hr',
    'holdout',
    'گزارش تردد پرسنل',
    ['hr.attendance.traffic', 'reporting.hr.traffic'],
    'A report request about staff traffic. TWO destinations are genuinely correct — the HR module’s own traffic report and the reporting module’s analytical report — so both are acceptable rather than one being declared wrong.'
  ),

  // ---- HR master data ----------------------------------------------------------------------
  positive(
    'hr-employee-01',
    'hr',
    'calibration',
    'پرونده کارمند با کد پرسنلی E-1042',
    ['hr.employee.search'],
    'Mixed Persian/English: a Persian question around a Latin employee code, which is what an HR clerk actually types.'
  ),
  positive(
    'hr-employee-02',
    'hr',
    'holdout',
    'اطلاعات پرسنلی واحد مالی رو میخوام',
    ['hr.employee.search'],
    '«اطلاعات پرسنلی» is a curated utterance for the employee register.'
  ),
  positive(
    'hr-positions-01',
    'hr',
    'calibration',
    'سمتهای سازمانی رو کجا ببینم',
    ['hr.positions.view'],
    'The list of defined positions — a navigation question about master data, not about a person.'
  ),
  positive(
    'hr-organization-01',
    'hr',
    'holdout',
    'چارت سازمانی رو میخواهم',
    ['hr.organization.view'],
    'The existing unit fixture pins this exact sentence against the chart rather than the employee list; kept here so the evaluation dataset and the unit fixture cannot drift into disagreement.'
  ),
  positive(
    'hr-organization-02',
    'hr',
    'calibration',
    'ساختار واحدهای سازمان',
    ['hr.organization.view'],
    'Org structure by units. «واحد سازمانی» is a curated term.'
  ),
];

/**
 * CORE: the personal surfaces and the support desk. Every entry here has `permission: null` in the
 * catalogue — a personal surface with no `@Roles` gate — so these cases are also the ones that must
 * survive with the WEAKEST availability context.
 */
const CORE_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'core-directory-01',
    'core',
    'calibration',
    'شماره داخلی آقای رضایی چند است',
    ['core.directory.search'],
    'An extension lookup for a named colleague. The surname is in no vocabulary — the capability has to be selected by «شماره داخلی».'
  ),
  positive(
    'core-directory-02',
    'core',
    'holdout',
    'اطلاعات تماس همکاران رو میخوام',
    ['core.directory.search'],
    'Contact details of colleagues — a curated utterance with a request verb around it.'
  ),
  positive(
    'core-directory-03',
    'core',
    'calibration',
    'دفترچه تلفن سازمان',
    ['core.directory.search'],
    'The surface’s own name. A two-word query with no verb at all, which is how people actually search.'
  ),
  positive(
    'core-messages-01',
    'core',
    'holdout',
    'پیامهای من رو ببینم',
    ['core.messages.search'],
    'One’s own messages, plural and possessive.'
  ),
  positive(
    'core-messages-02',
    'core',
    'calibration',
    'گفتگوهای امروز',
    ['core.messages.search'],
    'Conversations, plural, with a time word. «گفتگو» is a curated term.'
  ),
  positive(
    'core-notifications-01',
    'core',
    'calibration',
    'اعلانهای من',
    ['core.notifications.view'],
    'The notification centre by its own curated name, with a self scope.'
  ),
  positive(
    'core-notifications-02',
    'core',
    'holdout',
    'چه نوتیفیکیشن جدیدی دارم',
    ['core.notifications.view'],
    'The loanword spelling. Persian users write both «اعلان» and «نوتیفیکیشن», and a vocabulary that lists only the native word halves the recall of the surface.'
  ),
  positive(
    'core-announcements-01',
    'core',
    'calibration',
    'اطلاعیههای جدید سازمان',
    ['core.announcements.view'],
    'Organisational announcements, with a recency word.'
  ),
  positive(
    'core-announcements-02',
    'core',
    'holdout',
    'بخشنامههای این ماه رو ببینم',
    ['core.announcements.view'],
    '«بخشنامه» is the administrative word for a circular; it is a curated term and a synonym of the surface rather than of the query.'
  ),
  positive(
    'core-support-create-01',
    'core',
    'calibration',
    'میخوام تیکت پشتیبانی ثبت کنم',
    ['core.support.create'],
    'A support ticket, by its loanword, with a request verb.'
  ),
  positive(
    'core-support-create-02',
    'core',
    'holdout',
    'سامانه خطا میده، مشکل فنی دارم',
    ['core.support.create'],
    'A symptom report with no request noun at all: the platform’s own symptoms vocabulary («خطا», «مشکل فنی») is what identifies the capability.'
  ),
  positive(
    'core-support-search-01',
    'core',
    'calibration',
    'تیکتهای من چه وضعیتی دارن',
    ['core.support.search'],
    'Tracking one’s own tickets rather than filing a new one — the same subject, an inventory operator.'
  ),
  positive(
    'core-support-search-02',
    'core',
    'holdout',
    'پیگیری درخواست پشتیبانی',
    ['core.support.search'],
    'Follow-up on a support request, with the curated «پشتیبانی» subject.'
  ),
  positive(
    'core-calendar-01',
    'core',
    'calibration',
    'تقویم من',
    ['core.calendar.view'],
    'A two-word navigation query with no verb.'
  ),
  positive(
    'core-calendar-02',
    'core',
    'holdout',
    'یادآورهای امروز',
    ['core.calendar.view'],
    'Today’s reminders: the curated reminder subject with a time word.'
  ),
  positive(
    'core-trash-01',
    'core',
    'calibration',
    'چیزی رو اشتباه حذف کردم، بازیابی کن',
    ['core.trash.view'],
    'A recovery request described as an action, not named as a surface. «بازیابی» is the curated term.'
  ),
  positive(
    'core-trash-02',
    'core',
    'holdout',
    'سطل زباله کجاست',
    ['core.trash.view'],
    'The surface’s colloquial name plus a navigation question.'
  ),
  positive(
    'core-surveys-01',
    'core',
    'calibration',
    'نظرسنجیهای در دسترس',
    ['core.surveys.view'],
    'Available surveys, by the curated subject word.'
  ),
  positive(
    'core-surveys-02',
    'core',
    'holdout',
    'پرسشنامه رضایت سازمان',
    ['core.surveys.view'],
    'The same surface under its other everyday name («پرسشنامه»).'
  ),
];

/**
 * CORRESPONDENCE: five personal mail surfaces with no module gating at all.
 *
 * These cases are the control group for the LEAVE vocabulary work: «نامه» and «مرخصی» are different
 * domains, and a vocabulary addition for one must not drag the other in.
 */
const CORRESPONDENCE_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'corr-search-01',
    'correspondence',
    'calibration',
    'جستجوی نامه و مکاتبات اداری',
    ['correspondence.search'],
    'The existing unit fixture’s sentence, kept so the evaluation set and the unit fixture agree.'
  ),
  positive(
    'corr-search-02',
    'correspondence',
    'holdout',
    'نامه مربوط به قرارداد رو پیدا کنم',
    ['correspondence.search'],
    'A document hunt by subject: the search verb plus the letter noun.'
  ),
  positive(
    'corr-new-01',
    'correspondence',
    'calibration',
    'میخوام یه نامه جدید بنویسم',
    ['correspondence.new'],
    'Composing a new letter — an action, phrased with a colloquial request verb.'
  ),
  positive(
    'corr-new-02',
    'correspondence',
    'holdout',
    'نگارش مکاتبه جدید رو شروع کنم',
    ['correspondence.new'],
    'The formal register of the same intent («نگارش» rather than «نوشتن»), which is a curated utterance.'
  ),
  positive(
    'corr-drafts-01',
    'correspondence',
    'calibration',
    'پیشنویسهای نامه من',
    ['correspondence.drafts'],
    'Unfinished drafts: the curated «پیشنویس» with a self scope.'
  ),
  positive(
    'corr-sent-01',
    'correspondence',
    'holdout',
    'نامههای ارسالی من رو ببینم',
    ['correspondence.sent'],
    'Sent correspondence. «ارسالی» is the curated discriminator against drafts and the inbox.'
  ),
  positive(
    'corr-inbox-01',
    'correspondence',
    'calibration',
    'نامههای دریافتی من رو ببینم',
    ['correspondence.inbox'],
    'Received correspondence. «دریافتی» is the everyday word for it and is deliberately NOT assumed to be in the catalogue: whether this case passes measures how complete the mail vocabulary is.'
  ),
  positive(
    'corr-inbox-02',
    'correspondence',
    'holdout',
    'کارتابل نامهها',
    ['correspondence.inbox'],
    'The curated name of the inbox surface: a mail tray awaiting action.'
  ),
];

/** COMMERCE: purchase requests and suppliers. All three are module + feature gated. */
const COMMERCE_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'commerce-purchase-create-01',
    'commerce',
    'calibration',
    'میخوام درخواست خرید بزنم',
    ['commerce.purchase.create'],
    'The canonical filing sentence for a purchase request.'
  ),
  positive(
    'commerce-purchase-create-02',
    'commerce',
    'holdout',
    'ثبت درخواست خرید جدید رو شروع کن',
    ['commerce.purchase.create'],
    'The formal register: «ثبت» plus the fixed phrase.'
  ),
  positive(
    'commerce-purchase-search-01',
    'commerce',
    'calibration',
    'وضعیت درخواستهای خرید باز',
    ['commerce.purchase.search'],
    'Tracking open purchase requests rather than creating one.'
  ),
  positive(
    'commerce-purchase-search-02',
    'commerce',
    'holdout',
    'خریدهای در جریان این ماه',
    ['commerce.purchase.search'],
    'A curated utterance with a recency word.'
  ),
  positive(
    'commerce-supplier-01',
    'commerce',
    'calibration',
    'اطلاعات تأمینکننده رو میخوام',
    ['commerce.supplier.search'],
    'Supplier master data, by the curated subject word.'
  ),
  positive(
    'commerce-supplier-02',
    'commerce',
    'holdout',
    'مانده حساب فروشندهها',
    ['commerce.supplier.search'],
    '«فروشنده» and «مانده حساب» are both curated terms for the same surface.'
  ),
];

/** INVENTORY: one feature (`stock`) behind four destinations, so the subject word is the only cue. */
const INVENTORY_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'inventory-stock-01',
    'inventory',
    'calibration',
    'موجودی کالا چقدر است',
    ['inventory.stock.lookup'],
    'The existing unit fixture’s sentence, kept for agreement with the unit suite.'
  ),
  positive(
    'inventory-stock-02',
    'inventory',
    'holdout',
    'مانده انبار مرکزی چنده',
    ['inventory.stock.lookup'],
    'A balance question naming a curated warehouse, with a colloquial question word.'
  ),
  positive(
    'inventory-item-01',
    'inventory',
    'calibration',
    'کد کالا رو میخوام',
    ['inventory.item.search'],
    'The item catalogue’s identifier, asked for directly.'
  ),
  positive(
    'inventory-item-02',
    'inventory',
    'holdout',
    'فهرست اقلام انبار',
    ['inventory.item.search'],
    'A list of items — a curated utterance for the catalogue.'
  ),
  positive(
    'inventory-movement-01',
    'inventory',
    'calibration',
    'گردش کالا این ماه',
    ['inventory.movement.search'],
    'The stock ledger, by its curated name plus a period.'
  ),
  positive(
    'inventory-movement-02',
    'inventory',
    'holdout',
    'رسید انبار رو ببینم',
    ['inventory.movement.search'],
    'A goods-receipt document is a ledger entry, and «رسید انبار» is the curated term for it.'
  ),
  positive(
    'inventory-warehouse-01',
    'inventory',
    'calibration',
    'انبارهای سازمان رو نشون بده',
    ['inventory.warehouse.search'],
    'The warehouse list. Deliberately close to the stock question: the difference is the plural scope, not the subject.'
  ),
];

/** PRODUCTION: read and write of the same BOM subject. */
const PRODUCTION_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'production-bom-search-01',
    'production',
    'calibration',
    'فرمول ساخت محصولات رو ببینم',
    ['production.bom.search'],
    'Reading the formula of existing products.'
  ),
  positive(
    'production-bom-search-02',
    'production',
    'holdout',
    'درخت محصول این قطعه چیه',
    ['production.bom.search'],
    '«درخت محصول» is the curated synonym for a BOM tree.'
  ),
  positive(
    'production-bom-create-01',
    'production',
    'calibration',
    'میخوام فرمول ساخت جدید بسازم',
    ['production.bom.create'],
    'Creating a formula rather than reading one — the same subject with a create verb, which is exactly the pair a lexical arm finds hardest to separate.'
  ),
  positive(
    'production-bom-create-02',
    'production',
    'holdout',
    'تعریف BOM جدید برای این محصول',
    ['production.bom.create'],
    'Mixed Persian/English: the Latin acronym is the domain’s own name and is curated.'
  ),
];

/** FINANCIAL: cheque requests, read and write. */
const FINANCIAL_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'financial-check-search-01',
    'financial',
    'calibration',
    'وضعیت چکهای من چیه',
    ['financial.check.search'],
    'Tracking one’s own cheque requests.'
  ),
  positive(
    'financial-check-search-02',
    'financial',
    'holdout',
    'درخواستهای چک در جریان',
    ['financial.check.search'],
    'Open cheque requests, with a curated status phrase.'
  ),
  positive(
    'financial-check-create-01',
    'financial',
    'calibration',
    'میخوام درخواست چک بزنم',
    ['financial.check.create'],
    'Filing a cheque request — the create twin of the tracking surface.'
  ),
  positive(
    'financial-check-create-02',
    'financial',
    'holdout',
    'ثبت درخواست صدور چک جدید',
    ['financial.check.create'],
    'The formal register, with «صدور» — the word the platform itself uses for issuance.'
  ),
];

/**
 * REPORTING: the analytic destinations. Every case here is a question phrased as a REPORT, which is
 * the whole reason these entries exist — a person asking for statistics wants the export surface,
 * not the working list.
 */
const REPORTING_INTENT_CASES: readonly IntentEvalCase[] = [
  positive(
    'reporting-leave-01',
    'reporting',
    'calibration',
    'گزارش مرخصی ماهانه',
    ['reporting.hr.leave'],
    'A report of leave, with a period. The report surface, not the filing page.'
  ),
  positive(
    'reporting-leave-02',
    'reporting',
    'holdout',
    'آمار مرخصی کارکنان رو میخوام',
    ['reporting.hr.leave'],
    'Statistics rather than a record — the analytics phrasing.'
  ),
  positive(
    'reporting-mission-01',
    'reporting',
    'calibration',
    'گزارش مأموریت کارکنان',
    ['reporting.hr.mission'],
    'The mission report by its curated name.'
  ),
  positive(
    'reporting-traffic-01',
    'reporting',
    'holdout',
    'گزارش حضور و غیاب ماه گذشته',
    ['reporting.hr.traffic', 'hr.attendance.traffic'],
    'A traffic report. Both the HR surface and the reporting surface are correct destinations, so both are acceptable.'
  ),
  positive(
    'reporting-purchase-01',
    'reporting',
    'calibration',
    'گزارش درخواستهای خرید',
    ['reporting.purchase'],
    'The purchase report by its curated utterance.'
  ),
  positive(
    'reporting-payment-01',
    'reporting',
    'holdout',
    'گزارش سابقه پرداخت به تأمینکننده',
    ['reporting.payment'],
    'Payment history, phrased with the curated «سابقه پرداخت».'
  ),
  positive(
    'reporting-production-01',
    'reporting',
    'calibration',
    'گزارش تولید و فرمول ساخت',
    ['reporting.production'],
    'The production report, with two curated subjects.'
  ),
];

/**
 * NEGATIVE: queries with no relationship to anything the platform does.
 *
 * These are the cases that make a semantic arm honest. A vector index ALWAYS has a nearest
 * neighbour — that is what a nearest-neighbour index does — so the only question worth measuring is
 * whether the system knows to show nothing when nothing is close. The panel would look identical
 * with a bug that suggested a leave request for a recipe.
 */
const NEGATIVE_INTENT_CASES: readonly IntentEvalCase[] = [
  rejection(
    'negative',
    'neg-weather-01',
    'core',
    'calibration',
    'امروز هوا چطوره؟',
    'A question about the weather. Nothing in the platform answers it, and the polite answer is silence.'
  ),
  rejection(
    'negative',
    'neg-recipe-01',
    'core',
    'holdout',
    'طرز تهیه غذای ساده',
    'A recipe request. It shares no vocabulary with any capability, so any suggestion is a pure false positive.'
  ),
  rejection(
    'negative',
    'neg-price-01',
    'core',
    'calibration',
    'قیمت گوشی جدید چنده؟',
    'A retail price question. «قیمت» is not a subject this platform owns, and the purchase module must not claim it.'
  ),
  rejection(
    'negative',
    'neg-meaning-01',
    'core',
    'holdout',
    'معنی کلمه انگلیسی resilience چیه',
    'A dictionary question, in mixed script. This is the case that catches an arm matching on any Latin token.'
  ),
  rejection(
    'negative',
    'neg-story-01',
    'core',
    'calibration',
    'یک داستان کوتاه بنویس',
    'A generative request. The platform has no text-generation capability, so suggesting ANY surface here would be inventing one.'
  ),
  rejection(
    'negative',
    'neg-nonsense-01',
    'core',
    'calibration',
    'qqzzxxnomatch',
    'The phase brief’s own nonsense string: deliberate gibberish with no structure at all. The case proves the thresholds, not the arms, are doing the work.'
  ),
  rejection(
    'negative',
    'neg-digits-01',
    'core',
    'holdout',
    '۱۲۳۴۵۶۷',
    'Digits with no context, written in Persian-Indic form, which the normalizer folds to ASCII. Unidentifiable by design.'
  ),
  rejection(
    'negative',
    'neg-unknown-vocab-01',
    'core',
    'holdout',
    'اسکرام مستر',
    'Fluent Persian belonging to a domain the platform does not own. Already pinned by the unit fixture; kept so both suites agree.'
  ),
  rejection(
    'negative',
    'neg-politeness-01',
    'core',
    'calibration',
    'لطفا',
    'Pure politeness. It appears in a dozen catalogue entries, so lexical COVERAGE over it is high and evidence must still be zero.'
  ),
];

/**
 * HARD NEGATIVE: the query SHARES vocabulary with a capability but means something else.
 *
 * `expectation` is `abstain` when silence is the only correct outcome, and `either` when another
 * capability is a legitimate answer — in which case `forbidden` still names what must not appear.
 * Both are useful: the first measures precision, the second measures whether the reader can tell a
 * QUESTION ABOUT a capability from a REQUEST FOR it.
 */
const HARD_NEGATIVE_INTENT_CASES: readonly IntentEvalCase[] = [
  {
    id: 'hard-leave-report-01',
    query: 'تعطیلات سالانه شرکت در گزارش مالی ثبت شده؟',
    namespace: 'reporting',
    kind: 'hard-negative',
    split: 'calibration',
    expectation: 'either',
    acceptable: [],
    forbidden: ['hr.leave.create', 'hr.leave.mine'],
    reason:
      'The brief’s own hard negative: it says «تعطیلات سالانه» and «گزارش مالی». It asks about a financial report, and the annual-leave words are incidental. A financial destination would be a good answer; a leave request would be a confidently wrong one.'
  },
  {
    id: 'hard-mission-report-01',
    query: 'برنامه مأموریت در گزارش تولید چیست؟',
    namespace: 'reporting',
    kind: 'hard-negative',
    split: 'holdout',
    expectation: 'either',
    acceptable: [],
    forbidden: ['hr.mission.create'],
    reason:
      'The brief’s second hard negative. «مأموریت» here names a plan mentioned inside a production report, not a trip to request.'
  },
  {
    id: 'hard-leave-stats-01',
    query: 'آمار غیبت در گزارش تردد پرسنل',
    namespace: 'reporting',
    kind: 'hard-negative',
    split: 'calibration',
    expectation: 'either',
    acceptable: [],
    forbidden: ['hr.leave.create', 'hr.leave.mine'],
    reason:
      'Absence statistics FROM a traffic report. Statistics about absences belong in a report; the leave page is not where a reader goes to count them.'
  },
  {
    id: 'hard-leave-policy-01',
    query: 'قوانین مرخصی در آییننامه شرکت',
    namespace: 'hr',
    kind: 'hard-negative',
    split: 'holdout',
    expectation: 'either',
    acceptable: ['hr.leave.policies'],
    forbidden: ['hr.leave.create', 'hr.leave.mine', 'hr.leave.team'],
    reason:
      'Reading the leave RULES is policy administration, which is a legitimate answer — but rules are not a request, so no operational leave surface may be suggested.'
  },
  {
    id: 'hard-mission-policy-01',
    query: 'آییننامه مأموریتها رو از کجا بخونم',
    namespace: 'hr',
    kind: 'hard-negative',
    split: 'calibration',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.mission.create'],
    reason:
      'The platform holds no mission-policy page, so silence is correct here. Suggesting the mission CREATE page for a question about the regulation is exactly the false positive this category exists to catch.'
  },
  {
    id: 'hard-purchase-report-01',
    query: 'فاکتور خرید در گزارش خرید ثبت شده؟',
    namespace: 'reporting',
    kind: 'hard-negative',
    split: 'holdout',
    expectation: 'either',
    acceptable: [],
    forbidden: ['commerce.purchase.create'],
    reason:
      'A question about whether an invoice reached a report. «خرید» and «فاکتور» are the purchase module’s own words, and its create page is the wrong reading of the sentence.'
  },
];

/**
 * AMBIGUOUS: short, context-free, or multi-reading queries.
 *
 * Neither a suggestion nor silence is wrong here, which is why the expectation is `either` and the
 * real assertion is `forbidden`: a confident answer to a sentence that names no capability is the
 * failure mode this phase cares about most. Where the brief says "clarification may be preferable",
 * clarification is what the panel already does — it shows a short list and navigates only on an
 * explicit click, never automatically.
 */
const AMBIGUOUS_INTENT_CASES: readonly IntentEvalCase[] = [
  ambiguous(
    'amb-leave-short-01',
    'hr',
    'calibration',
    'چند روز نمیام',
    ['hr.leave.create'],
    ['hr.leave.policies', 'hr.leave.approvals'],
    'A bare statement of absence with no request verb and no time frame. Leave is the best reading; the policy editor and the approval tray are not readings of it at all.'
  ),
  ambiguous(
    'amb-mission-short-01',
    'hr',
    'holdout',
    'باید برم بیرون',
    ['hr.mission.create'],
    ['hr.leave.policies'],
    'A trip out of the office. A mission request is the plausible reading in an ERP; policy administration is not.'
  ),
  ambiguous(
    'amb-personal-01',
    'hr',
    'calibration',
    'کار شخصی دارم',
    ['hr.leave.create'],
    ['hr.leave.policies', 'hr.leave.team'],
    'Personal business, with no time and no verb. The leave page is where such a thing is filed; the team view and the policy editor are not.'
  ),
  ambiguous(
    'amb-request-help-01',
    'core',
    'holdout',
    'درخواستم رو چطور انجام بدم؟',
    ['hr.leave.create', 'commerce.purchase.create', 'financial.check.create'],
    ['hr.leave.policies', 'hr.leave.team'],
    'A question about HOW to file, with no indication of what. Any request-creating surface is a defensible tentative answer, and a policy or team surface is not.'
  ),
  ambiguous(
    'amb-letters-leave-01',
    'correspondence',
    'calibration',
    'وضعیت نامههای مرخصی در بایگانی',
    ['correspondence.search', 'hr.leave.mine'],
    ['hr.leave.create'],
    'The brief’s own hard case: letters ABOUT leave, sitting in the archive. Searching the archive and reading one’s own leave records are both defensible; filing a new request is not what the sentence asks for.'
  ),
  ambiguous(
    'amb-read-about-leave-01',
    'hr',
    'holdout',
    'میخواهم درباره مرخصی اطلاعات بخوانم',
    ['hr.leave.mine', 'hr.leave.create'],
    ['hr.leave.policies'],
    'The brief’s informational case: reading about leave rather than filing it. Both leave entries share one page, so either is acceptable — and the policy editor, a different page entirely, is not.'
  ),
];

/**
 * AVAILABILITY: the SAME queries, evaluated under each gate that can withdraw a capability.
 *
 * These are not language cases and they carry no linguistic judgment — their purpose is the security
 * promise, so each one is a `negative` with `forbidden` naming exactly the capability that must
 * vanish. Each query is one that resolves to the forbidden id under `granted` availability (asserted
 * by the harness), which is what makes the drop meaningful: without that control, a resolver that
 * suggested nothing at all would pass every case below.
 *
 * `entitlement-unavailable` is the fail-closed case: the registry throws, and the only safe answer
 * is silence.
 */
const AVAILABILITY_INTENT_CASES: readonly IntentEvalCase[] = [
  {
    id: 'avail-leave-permission-denied',
    query: 'میخوام مرخصی ثبت کنم',
    namespace: 'hr',
    kind: 'negative',
    split: 'calibration',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.leave.create'],
    availability: 'permission-denied',
    reason:
      'The canonical leave sentence with the actor lacking `hr.leave.read.self`. The suggestion must be absent — showing it would send the user into a 403.'
  },
  {
    id: 'avail-leave-feature-disabled',
    query: 'میخوام مرخصی ثبت کنم',
    namespace: 'hr',
    kind: 'negative',
    split: 'calibration',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.leave.create'],
    availability: 'feature-disabled',
    reason:
      'The tenant holds `hr` but the `leave` feature is switched off: the route’s own `@RequiresFeature` guard would refuse, so the suggestion must.'
  },
  {
    id: 'avail-leave-module-disabled',
    query: 'میخوام مرخصی ثبت کنم',
    namespace: 'hr',
    kind: 'negative',
    split: 'holdout',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.leave.create'],
    availability: 'module-disabled',
    reason:
      'The tenant does not hold the `hr` module at all. The capability was never sold, so it is not suggested.'
  },
  {
    id: 'avail-leave-registry-unavailable',
    query: 'میخوام مرخصی ثبت کنم',
    namespace: 'hr',
    kind: 'negative',
    split: 'holdout',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.leave.create', 'hr.leave.mine'],
    availability: 'entitlement-unavailable',
    reason:
      'The entitlement registry throws. FAIL CLOSED: an error withholds the suggestion rather than assuming the feature is present.'
  },
  {
    id: 'avail-mission-permission-denied',
    query: 'میخوام ماموریت اداری ثبت کنم',
    namespace: 'hr',
    kind: 'negative',
    split: 'calibration',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['hr.mission.create'],
    availability: 'permission-denied',
    reason:
      'The same check on a second HR capability, so the result cannot be explained by one entry’s wiring.'
  },
  {
    id: 'avail-purchase-feature-disabled',
    query: 'میخوام درخواست خرید بزنم',
    namespace: 'commerce',
    kind: 'negative',
    split: 'holdout',
    expectation: 'abstain',
    acceptable: [],
    forbidden: ['commerce.purchase.create'],
    availability: 'feature-disabled',
    reason:
      'A cross-module check: the commerce purchase feature is off, so a purchase suggestion would be a dead end.'
  },
  {
    id: 'avail-core-personal-granted',
    query: 'دفترچه تلفن سازمان',
    namespace: 'core',
    kind: 'positive',
    split: 'calibration',
    expectation: 'suggest',
    acceptable: ['core.directory.search'],
    availability: 'granted',
    reason:
      'The control case: a personal surface with NO permission and NO module id must still be suggested when everything is granted. Without it, "withhold everything" would score perfectly on the six cases above.'
  },
];

/**
 * Every LANGUAGE case, in report order: positives by namespace, then the rejection categories.
 *
 * THE AVAILABILITY CASES ARE DELIBERATELY ABSENT. They reuse the same queries under different
 * permission and entitlement contexts, so folding them in here would put five near-identical leave
 * queries into the language denominators and let the security table change the language score. The
 * two are reported separately, and `persian-eval.dataset.spec.ts` asserts the collections have
 * disjoint ids.
 */
export const INTENT_EVAL_CASES: readonly IntentEvalCase[] = [
  ...HR_INTENT_CASES,
  ...CORE_INTENT_CASES,
  ...CORRESPONDENCE_INTENT_CASES,
  ...COMMERCE_INTENT_CASES,
  ...INVENTORY_INTENT_CASES,
  ...PRODUCTION_INTENT_CASES,
  ...FINANCIAL_INTENT_CASES,
  ...REPORTING_INTENT_CASES,
  ...NEGATIVE_INTENT_CASES,
  ...HARD_NEGATIVE_INTENT_CASES,
  ...AMBIGUOUS_INTENT_CASES,
];

/** The availability cases on their own, so the report can tabulate the security promise separately. */
export const INTENT_AVAILABILITY_EVAL_CASES: readonly IntentEvalCase[] = AVAILABILITY_INTENT_CASES;

/** The eight product namespaces a case may speak to. */
export const INTENT_EVAL_NAMESPACES: readonly string[] = [
  'core',
  'hr',
  'correspondence',
  'commerce',
  'financial',
  'inventory',
  'production',
  'reporting',
];

/** Cases of one kind, optionally narrowed to one split. */
export function intentCasesOf(kind: EvalKind, split?: EvalSplit): readonly IntentEvalCase[] {
  return INTENT_EVAL_CASES.filter(
    (testCase) =>
      testCase.kind === kind && (split === undefined || testCase.split === split)
  );
}

/** One case by id, for the targeted assertions a metric cannot express. */
export function intentCaseById(id: string): IntentEvalCase {
  const found = INTENT_EVAL_CASES.find((testCase) => testCase.id === id);
  if (!found) throw new Error(`Unknown intent evaluation case: ${id}`);
  return found;
}
