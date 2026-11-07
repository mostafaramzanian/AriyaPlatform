#!/usr/bin/env node
/**
 * Persian UX copy guard — Aria Persian UX Writing Standard (section 12).
 *
 * Reports occurrences of prohibited colloquial/loan Persian terms in
 * user-facing source strings. Patterns are Persian substrings, so Latin
 * technical identifiers (enums, API paths, code) are never matched.
 *
 * Usage:
 *   node scripts/check-persian-ux.cjs [dir...]   Report violations (exit 0)
 *   node scripts/check-persian-ux.cjs --strict   Exit 1 when violations exist
 *
 * Exemptions: add `// ux-copy:allow <reason>` on the line.
 * Excluded: test files (__tests__, *.spec.*), node_modules, build output.
 * It never rewrites text — humans apply the standard per-file.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const TERMS_PATH = path.join(__dirname, 'persian-ux-terms.json');
const ALLOW_MARK = 'ux-copy:allow';
const SCAN_EXTENSIONS = new Set(['.ts', '.tsx', '.json']);
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', '__tests__', 'coverage']);

function loadTerms() {
  const raw = JSON.parse(fs.readFileSync(TERMS_PATH, 'utf8'));
  return raw.terms;
}

/** Yield scan-eligible files under dir (recursive). */
function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (SCAN_EXTENSIONS.has(path.extname(entry.name)) && !entry.name.includes('.spec.')) {
      yield full;
    }
  }
}

/**
 * Find prohibited-term violations in a file's text.
 * @returns {Array<{line:number, column:number, term:string, approved:string, text:string}>}
 */
function findViolations(content, terms = loadTerms()) {
  const violations = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes(ALLOW_MARK)) continue;
    for (const { pattern, approved } of terms) {
      let idx = line.indexOf(pattern);
      while (idx !== -1) {
        violations.push({
          line: i + 1,
          column: idx + 1,
          term: pattern,
          approved,
          text: line.trim().slice(0, 120),
        });
        idx = line.indexOf(pattern, idx + pattern.length);
      }
    }
  }
  return violations;
}

function scanDirs(dirs, terms) {
  const results = [];
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      const violations = findViolations(fs.readFileSync(file, 'utf8'), terms);
      for (const v of violations) {
        results.push({ file: path.relative(REPO_ROOT, file), ...v });
      }
    }
  }
  return results;
}

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const dirs = args.filter((a) => !a.startsWith('--'));
  const targets = dirs.length
    ? dirs.map((d) => path.resolve(REPO_ROOT, d))
    : [path.join(REPO_ROOT, 'apps', 'web', 'src')];

  const terms = loadTerms();
  const results = scanDirs(targets, terms);

  if (results.length === 0) {
    console.log('persian-ux: no prohibited terms found. ✔');
    process.exit(0);
  }
  for (const r of results) {
    console.log(`${r.file}:${r.line}:${r.column}  «${r.term}» → «${r.approved}»  | ${r.text}`);
  }
  console.log(
    `\npersian-ux: ${results.length} violation(s) in ${new Set(results.map((r) => r.file)).size} file(s). ` +
      `Standard: docs/standards/ARIA-PERSIAN-UX-WRITING-STANDARD.md`,
  );
  process.exit(strict ? 1 : 0);
}

if (require.main === module) main();

module.exports = { findViolations, scanDirs, loadTerms, ALLOW_MARK };
