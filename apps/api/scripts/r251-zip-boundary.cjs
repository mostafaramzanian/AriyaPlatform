#!/usr/bin/env node
/**
 * R2.5.1 — THE ZIP WRITER'S 256 MiB CEILING, MEASURED ON A REAL PACKAGE IN AN ISOLATED PROCESS.
 *
 * WHAT THIS MEASURES, AND WHY IT IS NOT A UNIT TEST.
 *
 * The unit suite (`src/platform/archive/zip-archive.boundary.spec.ts`) already pins the ceiling's
 * exact arithmetic: 4 x 64 MiB is exactly `ZIP_MAX_TOTAL_BYTES`, one byte below is accepted, one
 * byte above is `ZIP_TOO_LARGE`. What a unit test cannot answer is the question an operator asks:
 * *what does it cost the process to build a quarter-gigabyte archive, and does it survive one?*
 * This script answers that by building a genuine ~250 MiB archive from the BUILT production writer
 * in a dedicated Node process and reporting the memory it actually used.
 *
 * WHY A SEPARATE PROCESS, AND WHY IT MATTERS. RSS is a property of the process, not of a function.
 * A measurement taken inside a Jest worker measures Jest, its module graph and every previous test
 * in the same worker. The number here is this script's own, sampled at named checkpoints and
 * corroborated by the operating system's peak (`process.resourceUsage().maxRSS`).
 *
 * WHY THE WRITER IS LOADED FROM `dist-*` AND NEVER FROM `src`. The thing under test is the artifact
 * that ships. The script records the module path AND its SHA-256, so a reader can prove which bytes
 * were measured rather than taking the report's word for it.
 *
 * THE PAYLOAD IS SYNTHETIC, AND THE REPORT SAYS SO. `dossier-package.service.ts` is the production
 * caller, but a real tenant's packaged documents are nowhere near 250 MiB (R2.5's 201-project
 * package was 611 entries of small PDFs/HTML). Reaching the ceiling through the full service would
 * mean seeding ~250 MiB of real documents into object storage — a fabricated workload, not a
 * realistic one. So the payload here is deterministic pseudo-random bytes, which is exactly the
 * worst case for a bounded writer: DEFLATE cannot shrink it, so the default `DEFLATE` path falls
 * back to STORE and the archive ends up marginally LARGER than its input. That is the real
 * behaviour of the real writer; only the content is synthetic.
 *
 * Usage:
 *   node scripts/r251-zip-boundary.cjs --writer dist-r251/platform/archive/zip-archive.js \
 *        --out <evidence-dir> --label run1 [--mode near-limit|above-limit] [--total-mib 250]
 */
'use strict';

const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const MIB = 1024 * 1024;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`--${name} needs a value`);
  }
  return value;
}

const start = Date.now();
const MODE = arg('mode', 'near-limit');
const OUT = resolve(arg('out', '.tmp-r251/zip-boundary'));
const LABEL = arg('label', 'run1');
const TOTAL_MIB = Number(arg('total-mib', MODE === 'above-limit' ? '257' : '250'));
const WRITER = resolve(arg('writer', join('dist-r251', 'platform', 'archive', 'zip-archive.js')));

if (!existsSync(WRITER)) {
  throw new Error(`the built writer was not found at ${WRITER}; build dist-r251 first`);
}
const writer = require(WRITER);
const { ZIP_MAX_ENTRY_BYTES, ZIP_MAX_TOTAL_BYTES, ZipArchive } = writer;

/** The pinned timestamp, so two runs of this script produce the same archive byte for byte. */
const FIXED = new Date(Date.UTC(2026, 11, 1, 8, 30, 0));

const samples = [];
function sample(label) {
  const usage = process.memoryUsage();
  samples.push({
    label,
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
  });
}

/**
 * A DETERMINISTIC, INCOMPRESSIBLE PAYLOAD.
 *
 * xorshift32 written as raw 32-bit words: no text structure, no repeated runs, nothing DEFLATE can
 * model. The seed is fixed so the archive is reproducible and the SHA-256 in the evidence is a
 * stable measurement rather than a random draw.
 */
function fillIncompressible(buffer, seed) {
  let state = (seed | 0) || 0x9e3779b9;
  const words = buffer.length - (buffer.length % 4);
  for (let offset = 0; offset < words; offset += 4) {
    state ^= state << 13;
    state |= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state |= 0;
    buffer.writeInt32LE(state, offset);
  }
  let tail = state;
  for (let offset = words; offset < buffer.length; offset += 1) {
    tail = (tail * 1103515245 + 12345) | 0;
    buffer[offset] = (tail >>> 16) & 0xff;
  }
  return buffer;
}

/** The entry plan: whole entries up to the per-entry ceiling, then the remainder. */
function planEntries(totalBytes, entryCap) {
  const plan = [];
  let remaining = totalBytes;
  let index = 0;
  while (remaining > 0) {
    const size = Math.min(entryCap, remaining);
    plan.push({ path: `payload/${String(index).padStart(3, '0')}.bin`, size, index });
    remaining -= size;
    index += 1;
  }
  return plan;
}

/* The planned input total: the operator's number, in bytes. */
const totalBytes = TOTAL_MIB * MIB;
const plan = planEntries(totalBytes, ZIP_MAX_ENTRY_BYTES);

sample('start');

const archive = new ZipArchive(FIXED);
const entries = [];
let refused = null;

/*
 * ONE BUFFER PER PLANNED ENTRY, allocated as it is added, so the peak is the payload plus one
 * deflate scratch buffer rather than the payload twice.
 */
for (const item of plan) {
  const buffer = fillIncompressible(Buffer.alloc(item.size), 0x51ed2701 + item.index * 7919);
  try {
    archive.add(item.path, buffer);
  } catch (error) {
    refused = { path: item.path, name: error.name, message: error.message };
    sample(`refused:${item.path}`);
    break;
  }
  entries.push({
    path: item.path,
    bytes: item.size,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  });
  sample(`added:${item.path}`);
}

const result = {
  mission: 'R2.5.1',
  label: LABEL,
  mode: MODE,
  writer: {
    module: WRITER,
    sha256: createHash('sha256').update(readFileSync(WRITER)).digest('hex'),
    zipMaxEntryBytes: ZIP_MAX_ENTRY_BYTES,
    zipMaxTotalBytes: ZIP_MAX_TOTAL_BYTES,
  },
  payload: {
    plannedEntries: plan.length,
    plannedBytes: plan.reduce((sum, item) => sum + item.size, 0),
    requestedTotalMib: TOTAL_MIB,
  },
};

if (refused !== null) {
  result.outcome = 'REFUSED';
  result.refusal = refused;
  result.acceptedBytes = archive.uncompressedBytes;
  result.acceptedEntries = archive.entryCount;
  result.ceilingRelation = 'ABOVE';
} else {
  sample('before-finish');
  const bytes = archive.finish();
  sample('after-finish');

  const archivePath = join(OUT, `zipboundary-${LABEL}.zip`);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(archivePath, bytes);

  result.outcome = 'WRITTEN';
  result.archive = {
    path: archivePath,
    bytes: bytes.length,
    onDiskBytes: statSync(archivePath).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    /** Input plus local headers, central directory and end record — the ceiling is on INPUT. */
    overheadBytes: bytes.length - archive.uncompressedBytes,
    magic: bytes.subarray(0, 2).toString('latin1'),
    entryCount: archive.entryCount,
  };
  result.uncompressedBytes = archive.uncompressedBytes;
  result.entries = entries;
  result.entriesTotalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  result.ceilingRelation =
    archive.uncompressedBytes === ZIP_MAX_TOTAL_BYTES
      ? 'AT'
      : archive.uncompressedBytes < ZIP_MAX_TOTAL_BYTES
        ? 'BELOW'
        : 'ABOVE';
}

const usage = process.resourceUsage();
const peakSample = samples.reduce((max, entry) => (entry.rssBytes > max.rssBytes ? entry : max));
result.memory = {
  /** The operating system's own high-water mark for this process. */
  maxRssKb: usage.maxRSS,
  maxRssBytes: usage.maxRSS * 1024,
  /** The highest RSS among the named checkpoints. */
  peakSampledRssBytes: peakSample.rssBytes,
  peakSampledAt: peakSample.label,
  samples,
  nodeVersion: process.version,
  heapLimitBytes: require('node:v8').getHeapStatistics().heap_size_limit,
};

result.durationMs = Date.now() - start;
result.finishedAt = new Date().toISOString();

mkdirSync(OUT, { recursive: true });
const reportPath = join(OUT, `zipboundary-${LABEL}.json`);
writeFileSync(reportPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

/* Machine-readable on stdout, one line, so a harness can consume it without parsing prose. */
process.stdout.write(`${JSON.stringify({ reportPath, ...result })}\n`);