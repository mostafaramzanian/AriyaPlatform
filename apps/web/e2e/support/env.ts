import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * WHERE THE BROWSER ACCEPTANCE SUITE IS ALLOWED TO POINT, AND WHO IT SIGNS IN AS (W2.27H.4).
 *
 * TWO GUARDS, BOTH ASSERTIONS RATHER THAN CONVENTIONS:
 *
 *  1. **The runtime pair.** The suite exists to prove the ISOLATED H4 deployment, so the web origin
 *     must be 13003 and the API must be 21795. A `baseURL` that drifted to the standing dev server
 *     (13000) or the older isolated build (13002) would produce a green run describing code nobody
 *     deployed — the failure mode that makes browser acceptance worthless. It refuses instead.
 *
 *  2. **The credentials.** They are NOT in this file, in any spec, in the report or in a screenshot.
 *     They are read from a lab-only JSON that lives beside the evidence, and a missing file is a
 *     hard error with the path in it. The lab's own accounts are synthetic (`w227…@w227.lab`), and
 *     this keeps them out of the repository's source tree all the same — a habit that costs nothing
 *     here and prevents the one mistake that would matter if these ever became real.
 */
export const WEB_URL = (
  process.env.W227_WEB_URL ??
  process.env.W227H4_WEB_URL ??
  'http://127.0.0.1:13003'
).replace(/\/+$/, '');
export const API_URL = (
  process.env.W227_API_URL ??
  process.env.W227H4_API_URL ??
  'http://127.0.0.1:21795/api/v1'
).replace(/\/+$/, '');

/**
 * THE ACCEPTED RUNTIME PAIRS — and ONLY these (W2.27H.8 extends the H4 guard ADDITIVELY).
 *
 * WHY PAIRS AND NOT PORTS. Checking each port against its own list would permit web 13004 with API
 * 21795 — a browser driving the H8 build while reading the H4 API, which is a report about neither
 * deployment. The pair is the thing that describes a deployment, so the pair is what is asserted.
 *
 * THE H4 ENTRY IS UNCHANGED: its spec, its evidence and its `playwright-setup.md` still describe
 * 13003 → 21795, and the guard still refuses everything else. The H8 entry names the isolated
 * `.next-w227h8` build on 13004 and the SEVENTH API runtime on 21797 — no new runtime, no new slot, no
 * shared port with any accepted deployment.
 *
 * `dist-w227h8`, CORRECTED DURING THE H8 ACCEPTANCE RE-VERIFICATION. This sentence used to say the
 * seventh runtime served `dist-w227h7`, which was already untrue when the acceptance ran: the runtime
 * was relaunched from the H8 artifact (`.tmp-w227/w227h8/relaunch2.out`, `runtime-identity-21797.json`)
 * to carry the NEW-4 contract fix the browser acceptance itself discovered. Only the sentence changed —
 * the guard, the pair and the ports are the ones the 8-test pass used.
 *
 * ANYTHING ELSE IS STILL A REFUSAL, not a warning: a `baseURL` that drifted to the standing dev server
 * on 13000, to the W2.27G build on 13002, or to an older API would produce a green run describing code
 * nobody deployed, which is the failure mode that makes browser acceptance worthless.
 */
const ACCEPTED_PAIRS: ReadonlyArray<{ web: string; api: string; mission: string }> = [
  { web: '13003', api: '21795', mission: 'W2.27H.4 — isolated H4 web build + H4 API' },
  { web: '13004', api: '21797', mission: 'W2.27H.8 — isolated H8 web build + H7 API (7th runtime)' },
  /**
   * W2.27H.9 — the isolated H9 pair, ADDED not substituted, exactly as H8 added its own. The web build
   * carries NEW-7 (`state` instead of `status`) and the per-run evidence directory (NEW-8); the API is
   * this mission's `dist-w227h9` in the seventh slot (21795), restored after it was found dead at 08:16.
   * Every earlier pair keeps working, and anything else is still a refusal.
   */
  { web: '13005', api: '21795', mission: 'W2.27H.9 — isolated H9 web build + H9 API (same 7th slot)' },
];

/** The evidence tree this suite reads its credentials from and writes nothing but artefacts to. */
export const EVIDENCE_DIR = process.env.W227H4_EVIDENCE ?? 'E:/Ariya-Dev/.tmp-w227/w227h4';
const CREDENTIALS_FILE = join(EVIDENCE_DIR, 'lab-credentials.json');

export type PrincipalName = 'approver' | 'hrReader' | 'operator' | 'selfApprover';

export interface Principal {
  email: string;
  password: string;
}

/**
 * R2.5.1 — THE GUARD IS NOW PARAMETERISED SO ITS REFUSALS CAN BE PROVEN.
 *
 * It used to read the module-level `WEB_URL`/`API_URL` constants only, which made the one property
 * that matters most — *it refuses a target that is not the approved pair* — untestable from inside
 * the suite that depends on it: a test cannot re-evaluate a module constant. The two arguments are
 * additive and default to exactly those constants, so every existing call site (`signIn`,
 * `auth.setup.ts`) is unchanged and keeps the same behaviour.
 */
export function assertLabTargets(webUrl: string = WEB_URL, apiUrl: string = API_URL): void {
  const web = new URL(webUrl);
  const api = new URL(apiUrl);

  // Both are loopback on purpose: this lab is a persistent local cluster and nothing here may reach
  // a remote host. A hostname other than 127.0.0.1/localhost is a misconfiguration, not a target.
  for (const url of [web, api]) {
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      throw new Error(`Refusing to run: ${url.origin} is not the loopback lab.`);
    }
  }

  const pair = ACCEPTED_PAIRS.find((entry) => entry.web === web.port && entry.api === api.port);
  if (!pair) {
    throw new Error(
      `Refusing to run: ${webUrl} + ${apiUrl} is not an accepted runtime pair. ` +
        `Accepted: ${ACCEPTED_PAIRS.map((entry) => `${entry.web}->${entry.api}`).join(', ')}.`
    );
  }
}

export function credentials(): Record<PrincipalName, Principal> {
  if (!existsSync(CREDENTIALS_FILE)) {
    throw new Error(
      `Lab credentials are missing: ${CREDENTIALS_FILE} must exist and hold the synthetic lab accounts.`
    );
  }
  const parsed = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8')) as Partial<
    Record<PrincipalName, Principal>
  >;
  for (const name of ['approver', 'hrReader', 'operator', 'selfApprover'] as PrincipalName[]) {
    if (!parsed[name]?.email || !parsed[name]?.password) {
      throw new Error(
        `Lab credentials are incomplete: ${name} is missing from ${CREDENTIALS_FILE}.`
      );
    }
  }
  return parsed as Record<PrincipalName, Principal>;
}
