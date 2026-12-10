'use strict';

// C5 decision ledger (docs/improvement-loop-contract.md): one append-only line per
// edit with target, change, before/after per bound evaluation, bands, verdict, time
// and the published fingerprint of the validation items used.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'results', 'improvement-loop');
const VERDICTS = new Set(['keep', 'drop']);

function ledgerFiles() {
  return fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.jsonl')) : [];
}

test('there is at least one ledger file', () => {
  assert.ok(ledgerFiles().length > 0);
});

for (const file of ledgerFiles()) {
  const lines = fs
    .readFileSync(path.join(DIR, file), 'utf8')
    .split('\n')
    .filter((l) => l.trim());

  test(`${file}: every line is a complete C5 record`, () => {
    assert.ok(lines.length > 0, 'empty ledger');
    for (const [i, line] of lines.entries()) {
      const rec = JSON.parse(line);
      const where = `${file}:${i + 1}`;
      assert.equal(rec.loop, path.basename(file, '.jsonl'), `${where} loop name matches the file`);
      assert.ok(Number.isInteger(rec.iteration) && rec.iteration >= 1, `${where} iteration`);
      assert.ok(
        !Number.isNaN(Date.parse(rec.time)) && /[+-]\d\d:\d\d$|Z$/.test(rec.time),
        `${where} time with offset`
      );
      assert.equal(typeof rec.change, 'string', `${where} change`);
      assert.equal(typeof rec.target, 'string', `${where} target`);
      assert.ok(VERDICTS.has(rec.verdict), `${where} verdict keep|drop`);
      assert.match(rec.validation_fingerprint, /^[0-9a-f]{64}$/, `${where} validation fingerprint`);
      assert.ok(
        Number.isInteger(rec.validation_count) && rec.validation_count > 0,
        `${where} validation count`
      );
      const evals = Object.entries(rec.evaluations || {});
      assert.ok(evals.length >= 2, `${where} at least tuning and validation`);
      for (const [name, ev] of evals) {
        assert.ok(ev.before && ev.after, `${where} ${name} before/after`);
        assert.equal(typeof ev.band, 'number', `${where} ${name} band`);
      }
    }
  });

  test(`${file}: iterations increase by one (append-only)`, () => {
    const its = lines.map((l) => JSON.parse(l).iteration);
    its.forEach((n, i) => assert.equal(n, i + 1, `${file} line ${i + 1}`));
  });

  test(`${file}: no validation item text (only fingerprint and aggregates)`, () => {
    for (const line of lines) {
      const rec = JSON.parse(line);
      assert.equal(rec.queries, undefined);
      assert.equal(rec.items, undefined);
    }
  });
}
