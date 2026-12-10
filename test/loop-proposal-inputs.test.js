'use strict';

// C6 contamination test (docs/improvement-loop-contract.md, agent-olympics#339):
// the proposal step's inputs must exclude the validation location.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  WIKI_SEARCH_TARGET,
  expandHome,
  checkProposalInputs,
  assertProposalInputs,
} = require('../scripts/lib/loop-proposal-inputs.js');

const VALIDATION_QUERY = 'which runbook covers a validation-only sample question';

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-c6-'));
  const root = path.join(home, '.wiki-agent', 'state', 'semantic-eval', 'holdout');
  fs.mkdirSync(root, { recursive: true });
  const validation = path.join(root, 'validation.jsonl');
  fs.writeFileSync(
    validation,
    `${JSON.stringify({ query: VALIDATION_QUERY, expect: [{ pathContains: 'pages/x' }], tags: ['split:holdout'] })}\n`
  );
  const work = path.join(home, 'work');
  fs.mkdirSync(work);
  // A tuning set may carry its own in-repository split:holdout tags; that is tuning material.
  const tuning = path.join(work, 'tuning.jsonl');
  fs.writeFileSync(
    tuning,
    [
      JSON.stringify({
        query: 'where is the tuning question answered',
        expect: [],
        tags: ['split:tune'],
      }),
      JSON.stringify({
        query: 'an in-repository holdout question',
        expect: [],
        tags: ['split:holdout'],
      }),
    ].join('\n') + '\n'
  );
  const results = path.join(work, 'tuning-results.json');
  fs.writeFileSync(results, JSON.stringify({ metrics: { 'hitRate@5': 0.9 }, queries: [] }));
  const fingerprint = crypto.createHash('sha256').update(fs.readFileSync(validation)).digest('hex');
  const target = {
    id: 'fixture',
    validationRoots: ['~/.wiki-agent/state/semantic-eval/holdout'],
    validationFingerprints: [fingerprint],
  };
  return { home, root, validation, work, tuning, results, target };
}

const reasons = (res) => res.violations.map((v) => v.reason);

test('clean tuning inputs pass, including in-repository split:holdout tags', () => {
  const f = fixture();
  const res = checkProposalInputs([f.tuning, f.results], f.target, { home: f.home });
  assert.equal(res.ok, true, JSON.stringify(res.violations));
  assert.equal(res.checked, 2);
  assert.equal(res.queryScan, false);
});

test('a file inside the validation root is rejected', () => {
  const f = fixture();
  const res = checkProposalInputs([f.tuning, f.validation], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['inside-validation-root']);
});

test('a path that climbs into the validation root with .. is rejected', () => {
  const f = fixture();
  const sneaky = path.join(
    f.work,
    '..',
    '.wiki-agent',
    'state',
    'semantic-eval',
    'holdout',
    'validation.jsonl'
  );
  const res = checkProposalInputs([sneaky], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['inside-validation-root']);
});

test('a symlink pointing into the validation root is rejected', () => {
  const f = fixture();
  const link = path.join(f.work, 'looks-harmless.jsonl');
  fs.symlinkSync(f.validation, link);
  const res = checkProposalInputs([link], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['inside-validation-root']);
});

test('a directory input that contains the validation root is rejected', () => {
  const f = fixture();
  const res = checkProposalInputs([path.join(f.home, '.wiki-agent')], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['contains-validation-root']);
});

test('the validation root itself as a directory input is rejected', () => {
  const f = fixture();
  const res = checkProposalInputs([f.root], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['inside-validation-root']);
});

test('a byte-identical copy elsewhere is caught by the published fingerprint', () => {
  const f = fixture();
  const copy = path.join(f.work, 'copied.jsonl');
  fs.copyFileSync(f.validation, copy);
  const res = checkProposalInputs([f.work], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['validation-fingerprint']);
});

test('on the evaluation node, validation query text inside an input is caught', () => {
  const f = fixture();
  const leaked = path.join(f.work, 'per-item-results.json');
  fs.writeFileSync(leaked, JSON.stringify({ queries: [{ query: VALIDATION_QUERY, rank: 3 }] }));
  const res = checkProposalInputs([f.tuning, leaked], f.target, {
    home: f.home,
    validationItemFiles: [f.validation],
  });
  assert.equal(res.queryScan, true);
  assert.deepEqual(reasons(res), ['validation-query-text:1']);
});

test('a missing input fails closed', () => {
  const f = fixture();
  const res = checkProposalInputs([path.join(f.work, 'nope.json')], f.target, { home: f.home });
  assert.deepEqual(reasons(res), ['missing']);
});

test('an empty input list is an error, not a pass', () => {
  const f = fixture();
  assert.throws(() => checkProposalInputs([], f.target, { home: f.home }), /empty input list/);
});

test('the thrown message names inputs and reasons but never validation text', () => {
  const f = fixture();
  const leaked = path.join(f.work, 'per-item-results.json');
  fs.writeFileSync(leaked, JSON.stringify({ q: VALIDATION_QUERY }));
  assert.throws(
    () =>
      assertProposalInputs([leaked], f.target, {
        home: f.home,
        validationItemFiles: [f.validation],
      }),
    (err) => /validation-query-text:1/.test(err.message) && !err.message.includes(VALIDATION_QUERY)
  );
});

test('the Wiki search target publishes only a fingerprint, a count and a home-relative root', () => {
  assert.equal(WIKI_SEARCH_TARGET.validationCount, 40);
  assert.equal(WIKI_SEARCH_TARGET.validationFingerprints.length, 1);
  assert.match(WIKI_SEARCH_TARGET.validationFingerprints[0], /^[0-9a-f]{64}$/);
  for (const root of WIKI_SEARCH_TARGET.validationRoots) {
    assert.ok(root.startsWith('~/'), 'validation root stays outside any repository checkout');
  }
  assert.equal(expandHome('~/x', '/h'), path.join('/h', 'x'));
  // The repository itself is never a validation root.
  const repo = path.resolve(__dirname, '..');
  const res = checkProposalInputs(
    [path.join(repo, 'docs', 'improvement-loop-contract.md')],
    WIKI_SEARCH_TARGET
  );
  assert.equal(res.ok, true, JSON.stringify(res.violations));
});
