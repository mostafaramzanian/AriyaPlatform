/**
 * W2.27H.9 / NEW-8 — EVERY BROWSER RUN GETS ITS OWN EVIDENCE DIRECTORY, WITHOUT ANYONE REMEMBERING TO ASK.
 *
 * THE DEFECT THIS REPLACES. The H8 acceptance wrote `network-acceptance.json`, `browser-console.log` and
 * the screenshots straight into a fixed mission directory:
 *
 *     const EVIDENCE = process.env.W227H8_EVIDENCE ?? 'E:/Ariya-Dev/.tmp-w227/w227h8';
 *
 * so a second run of the same suite silently overwrote the first run's evidence — the H8 rerun only
 * survived because an operator set the variable by hand. Evidence that can be destroyed by re-running
 * the thing it documents is not evidence.
 *
 * THE REPLACEMENT, AND WHY IT IS SHAPED THIS WAY.
 *
 *   * CREATED CENTRALLY, IN THE CONFIGURATION LAYER. `playwright.config.ts` calls this once per run and
 *     exports the result through `process.env.W227_EVIDENCE_DIR`, which Playwright's worker processes
 *     inherit. A spec can no longer choose (or forget) a directory; it reads the one it was given.
 *   * ATOMICALLY. `mkdtemp` creates a directory that did not exist, with O_EXCL semantics inside the
 *     operating system, so two runs that start in the same millisecond still get two directories. There
 *     is no check-then-create race and therefore no retry loop to bound.
 *   * IMMUTABLE BY CONSTRUCTION. Nothing here deletes, reuses or writes into an existing run directory.
 *     `run.json` is written once, at creation, so a directory cannot silently become something else.
 *   * LOUD ON FAILURE. If the root cannot be created the error is thrown with the path in it; there is
 *     deliberately NO fallback to a shared path, because the fallback is the defect.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Where every H9 browser run's evidence goes, unless the operator states another root. */
export const DEFAULT_EVIDENCE_ROOT = 'E:/Ariya-Dev/.tmp-w227/w227h9/playwright-runs';

/** The variable the config sets and the specs read. Named once so no file spells it twice. */
export const RUN_EVIDENCE_ENV = 'W227_EVIDENCE_DIR';

export interface EvidenceRun {
  /** The absolute, unique directory every artefact of THIS run must be written under. */
  readonly directory: string;
  /** The identifier that appears in the directory name (`2026-11-27T05-12-33-120Z-abc123`). */
  readonly runId: string;
  readonly root: string;
  readonly createdAt: string;
  /** `true` when this process INHERITED the runner's directory instead of creating one. */
  readonly inherited: boolean;
}

/**
 * Create this run's directory. Called exactly once per run, by the configuration layer.
 *
 * The timestamp is ISO-8601 with `:`/`.` replaced so the name is portable on Windows, and `mkdtemp`
 * appends six random characters — the timestamp is for a human reading a directory listing, the random
 * suffix is what actually guarantees uniqueness.
 */
export function createEvidenceRun(
  env: Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date()
): EvidenceRun {
  const root = (env.W227H9_EVIDENCE_ROOT ?? DEFAULT_EVIDENCE_ROOT).replace(/[\\/]+$/, '');
  const createdAt = now();
  const stamp = createdAt.toISOString().replace(/[:.]/g, '-');
  try {
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, `${stamp}-`));
    const runId = basename(directory);
    writeFileSync(
      join(directory, 'run.json'),
      `${JSON.stringify({ runId, directory, root, createdAt: createdAt.toISOString() }, null, 2)}\n`,
      'utf8'
    );
    return { directory, runId, root, createdAt: createdAt.toISOString(), inherited: false };
  } catch (error) {
    // NO FALLBACK. A shared directory that another run can overwrite is the defect being removed.
    throw new Error(
      `W2.27H.9 could not create a per-run evidence directory under ${root}: ${
        (error as Error)?.message ?? String(error)
      }`
    );
  }
}

/** The directory this run must write into — asserted, never defaulted. */
export function runEvidenceDirectory(env: Record<string, string | undefined> = process.env): string {
  const directory = env[RUN_EVIDENCE_ENV];
  if (!directory) {
    throw new Error(
      `${RUN_EVIDENCE_ENV} is not set. Browser evidence is written per run by ` +
        '`playwright.config.ts`; a spec that invents its own directory can overwrite another run.'
    );
  }
  return directory;
}
/**
 * W2.27H.9 / NEW-8, SECOND ITERATION - PLAYWRIGHT LOADS THE CONFIG IN EVERY PROCESS.
 *
 * The first browser acceptance created THREE directories, one per process that evaluated
 * `playwright.config.ts` (the runner, the setup worker, the chrome worker). Each was unique and nothing was
 * overwritten, so the defect the mission named was gone - but the artefacts of one run landed in a
 * different directory from the one the runner printed, and two empty directories were left behind.
 *
 * So: the RUNNER creates, every other process INHERITS. `W227_EVIDENCE_DIR` is set by the runner before
 * workers are forked, and Playwright passes its environment to them - which is what makes this a
 * one-directory-per-run rule instead of a one-per-process rule.
 */
export function resolveOrCreateEvidenceRun(
  env: Record<string, string | undefined> = process.env,
  now: () => Date = () => new Date()
): EvidenceRun {
  const existing = env[RUN_EVIDENCE_ENV];
  if (existing) {
    return {
      directory: existing,
      runId: basename(existing),
      root: env.W227H9_EVIDENCE_ROOT ?? DEFAULT_EVIDENCE_ROOT,
      createdAt: now().toISOString(),
      inherited: true,
    };
  }
  return createEvidenceRun(env, now);
}
