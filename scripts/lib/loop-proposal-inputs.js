'use strict';

/**
 * Agent Olympics — improvement loop: proposal-step input guard (C6, CJS module)
 *
 * The improvement loop contract (docs/improvement-loop-contract.md) splits every
 * loop evaluation into tuning items, validation items and sentinels (C1). The
 * proposal step may read tuning items and their results; it must never see the
 * validation items, their expected answers or their per-item results. C6 asks
 * for a test that proves the proposal step's inputs exclude the validation
 * location. This module is that check, and test/loop-proposal-inputs.test.js is
 * the test.
 *
 * A proposal input list is rejected when any input
 *   - resolves (symlinks and `..` followed) inside a validation root, or is a
 *     directory that contains one;
 *   - is a byte-identical copy of a published validation file (its sha256 is a
 *     published fingerprint — decision 1 publishes the fingerprint and count);
 *   - contains a validation query verbatim. This check needs the validation
 *     items, so it only runs where they live (the evaluation node) and is
 *     skipped elsewhere;
 *   - does not exist (fail closed: an input that cannot be read cannot be
 *     cleared).
 *
 * Tag-based detection is deliberately not used: tuning sets carry their own
 * in-repository `split:holdout` tags (the Wiki search v2 set has 32), which are
 * tuning material for the loop, not validation items.
 *
 * Violations name the input and the reason only. They never contain file
 * content or validation text, so a report can be posted where the proposal step
 * can read it.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

/** Text files larger than this are not scanned for validation queries. */
const MAX_SCAN_BYTES = 16 * 1024 * 1024;
/** Shorter queries are too likely to occur by chance to count as a leak. */
const MIN_QUERY_CHARS = 8;

/**
 * First loop target (agent-olympics#339): Wiki search evaluation.
 * Validation items: 40 (35 positive, 5 negative), kept on the evaluation node
 * outside any repository; only the fingerprint and count are published.
 */
const WIKI_SEARCH_TARGET = Object.freeze({
  id: 'wiki-search',
  validationRoots: Object.freeze(['~/.wiki-agent/state/semantic-eval/holdout']),
  validationFingerprints: Object.freeze([
    '974f04f625d855888517dca01a6e83bbe818475e56bcbb29cc98b0ca94517ee7',
  ]),
  validationCount: 40,
});

const TARGETS = Object.freeze({ [WIKI_SEARCH_TARGET.id]: WIKI_SEARCH_TARGET });

function expandHome(p, home = os.homedir()) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/** Real path when the target exists, else the lexically resolved path. */
function resolveReal(p) {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** All regular files under `dir` (symlinked entries are returned, not followed into). */
function listFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else out.push(full);
    }
  }
  return out.sort();
}

/** Queries from validation JSONL files (`{"query": ...}` per line). */
function loadValidationQueries(files) {
  const queries = new Set();
  for (const file of files) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const rec = JSON.parse(line);
      const q = typeof rec.query === 'string' ? rec.query.trim() : '';
      if (q.length >= MIN_QUERY_CHARS) queries.add(q);
    }
  }
  return [...queries];
}

/**
 * @param {string[]} inputs  files or directories handed to the proposal step
 * @param {{validationRoots: string[], validationFingerprints?: string[]}} target
 * @param {{home?: string, validationItemFiles?: string[]}} [opts]
 * @returns {{ok: boolean, checked: number, queryScan: boolean, violations: {input: string, reason: string}[]}}
 */
function checkProposalInputs(inputs, target, opts = {}) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new Error('checkProposalInputs: empty input list (nothing to clear)');
  }
  const home = opts.home || os.homedir();
  const roots = (target.validationRoots || []).map((r) => resolveReal(expandHome(r, home)));
  if (roots.length === 0)
    throw new Error(`checkProposalInputs: target ${target.id || '?'} has no validation root`);
  const fingerprints = new Set((target.validationFingerprints || []).map((f) => f.toLowerCase()));
  const queries =
    opts.validationItemFiles && opts.validationItemFiles.length
      ? loadValidationQueries(opts.validationItemFiles)
      : null;

  const violations = [];
  let checked = 0;
  const flag = (input, reason) => violations.push({ input, reason });

  const checkFile = (file, label) => {
    checked += 1;
    const real = resolveReal(file);
    if (roots.some((root) => isInside(real, root) || isInside(path.resolve(file), root))) {
      flag(label, 'inside-validation-root');
      return;
    }
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      flag(label, 'unreadable');
      return;
    }
    if (!stat.isFile()) return;
    if (fingerprints.size && fingerprints.has(sha256File(real))) {
      flag(label, 'validation-fingerprint');
      return;
    }
    if (queries && queries.length && stat.size <= MAX_SCAN_BYTES) {
      const text = fs.readFileSync(real, 'utf8');
      const hits = queries.reduce((n, q) => (text.includes(q) ? n + 1 : n), 0);
      if (hits) flag(label, `validation-query-text:${hits}`);
    }
  };

  for (const input of inputs) {
    const abs = path.resolve(expandHome(input, home));
    if (!fs.existsSync(abs)) {
      flag(input, 'missing');
      continue;
    }
    const real = resolveReal(abs);
    if (fs.statSync(real).isDirectory()) {
      if (roots.some((root) => isInside(real, root))) {
        flag(input, 'inside-validation-root');
        continue;
      }
      if (roots.some((root) => isInside(root, real))) {
        flag(input, 'contains-validation-root');
        continue;
      }
      for (const file of listFiles(real))
        checkFile(file, path.join(input, path.relative(real, file)));
    } else {
      checkFile(abs, input);
    }
  }
  return { ok: violations.length === 0, checked, queryScan: Boolean(queries), violations };
}

/** Throws with reasons and input names only (never content) when the list is not clean. */
function assertProposalInputs(inputs, target, opts) {
  const res = checkProposalInputs(inputs, target, opts);
  if (!res.ok) {
    const lines = res.violations.map((v) => `  ${v.reason}: ${v.input}`).join('\n');
    throw new Error(`proposal inputs reach validation items (C6):\n${lines}`);
  }
  return res;
}

module.exports = {
  WIKI_SEARCH_TARGET,
  TARGETS,
  MIN_QUERY_CHARS,
  expandHome,
  checkProposalInputs,
  assertProposalInputs,
};

// CLI: node scripts/lib/loop-proposal-inputs.js --target wiki-search [--validation-items FILE]... INPUT...
if (require.main === module) {
  const args = process.argv.slice(2);
  let targetId = '';
  const itemFiles = [];
  const inputs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--target') targetId = args[(i += 1)];
    else if (args[i] === '--validation-items') itemFiles.push(args[(i += 1)]);
    else inputs.push(args[i]);
  }
  const target = TARGETS[targetId];
  if (!target || inputs.length === 0) {
    process.stderr.write(
      `usage: loop-proposal-inputs.js --target <${Object.keys(TARGETS).join('|')}> [--validation-items FILE]... INPUT...\n`
    );
    process.exit(2);
  }
  const res = checkProposalInputs(inputs, target, { validationItemFiles: itemFiles });
  for (const v of res.violations) process.stdout.write(`VIOLATION ${v.reason} ${v.input}\n`);
  process.stdout.write(
    `${res.ok ? 'OK' : 'FAIL'} target=${target.id} checked=${res.checked} query_scan=${res.queryScan ? 'on' : 'off'}\n`
  );
  process.exit(res.ok ? 0 : 1);
}
