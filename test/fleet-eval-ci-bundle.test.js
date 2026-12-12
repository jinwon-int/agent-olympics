'use strict';

// CI bundle (ccc-node#3124): body-free Q-set manifest, export, digest, and the
// bundled check running without a checkout of this repository.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const { loadQset, gate } = require('../scripts/fleet-eval.js');
const { runProblems } = require('../scripts/validate-fleet-eval.js');
const bundle = require('../scripts/fleet-eval-ci-bundle.js');

const ROOT = path.resolve(__dirname, '..');
const items = loadQset();
const COMMIT = 'b'.repeat(40);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-eval-bundle-'));
}

function writeManifest(doc) {
  const file = path.join(tmpDir(), 'qset-manifest.json');
  fs.writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
  return file;
}

function manifestItems() {
  return bundle.loadQsetManifest(writeManifest(bundle.buildManifest(items, COMMIT)));
}

function committedRunRecords() {
  const out = [];
  for (const dir of ['runs', 'examples']) {
    const abs = path.join(ROOT, 'fixtures', 'fleet-eval', dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs
      .readdirSync(abs)
      .filter((n) => n.endsWith('.jsonl'))
      .sort()) {
      const recs = fs
        .readFileSync(path.join(abs, name), 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      out.push({ name: `${dir}/${name}`, recs });
    }
  }
  return out;
}

function strings(value, acc = []) {
  if (typeof value === 'string') acc.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, acc));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, acc));
  return acc;
}

test('manifest carries no item body', () => {
  const doc = bundle.buildManifest(items, COMMIT);
  const text = JSON.stringify(doc);
  assert.equal(doc.items.length, items.size);
  for (const e of doc.items) {
    assert.deepEqual(Object.keys(e).sort(), [
      'checkOps',
      'family',
      'id',
      'judge',
      'sha256',
      'status',
      'version',
    ]);
  }
  // Short body words can also be part of an id or family name ("verdict" in
  // "a2a-verdict"); those are metadata, not a leak.
  const meta = doc.items.flatMap((e) => [e.id, e.family, e.status, e.judge, ...e.checkOps]);
  const inMeta = (s) => meta.some((m) => m.includes(s));
  let checked = 0;
  for (const item of items.values()) {
    const body = strings(item.input);
    for (const c of (item.expected && item.expected.checks) || []) {
      const { op, ...rest } = c;
      body.push(...strings(rest));
      assert.equal(typeof op, 'string');
    }
    for (const s of body.filter((v) => v.length >= 6 && !inMeta(v))) {
      assert.ok(!text.includes(JSON.stringify(s).slice(1, -1)), `${item.id}: body text leaked`);
      checked += 1;
    }
  }
  assert.ok(checked > items.size, 'the leak check actually compared body strings');
});

test('manifest items give the same runProblems and gate as the full Q-set', () => {
  const viaManifest = manifestItems();
  const runs = committedRunRecords();
  assert.ok(runs.length > 0, 'there are committed run files to compare');
  let records = 0;
  for (const { name, recs } of runs) {
    for (const r of recs) {
      assert.deepEqual(runProblems(r, viaManifest), runProblems(r, items), `${name} ${r.itemId}`);
      records += 1;
    }
  }
  assert.ok(records > 0);
  for (const a of runs) {
    for (const b of runs) {
      let full;
      let manifest;
      try {
        full = { report: gate(a.recs, b.recs, items) };
      } catch (err) {
        full = { error: err.message };
      }
      try {
        manifest = { report: gate(a.recs, b.recs, viaManifest) };
      } catch (err) {
        manifest = { error: err.message };
      }
      assert.deepEqual(manifest, full, `gate ${a.name} vs ${b.name}`);
    }
  }
});

test('loadQsetManifest refuses malformed manifests', () => {
  const good = bundle.buildManifest(items, COMMIT);
  const bad = (mutate, re) => {
    const doc = JSON.parse(JSON.stringify(good));
    mutate(doc);
    assert.throws(() => bundle.loadQsetManifest(writeManifest(doc)), re);
  };
  bad((d) => (d.schemaVersion = 'x'), /schemaVersion/);
  bad((d) => (d.agentOlympics = 'abc'), /40-hex/);
  bad((d) => (d.items = []), /non-empty/);
  bad((d) => (d.items[0].input = { prompt: 'x' }), /exactly the keys/);
  bad((d) => delete d.items[0].sha256, /exactly the keys/);
  bad((d) => (d.items[0].version = 0), /positive integer/);
  bad((d) => (d.items[0].checkOps = [1]), /checkOps/);
  bad((d) => (d.items[0].sha256 = 'x'), /64-hex/);
  bad((d) => d.items.push({ ...d.items[0] }), /duplicate item id/);
  assert.throws(() => bundle.loadQsetManifest(writeManifest('{')), bundle.BundleError);
});

test('export writes the named commit only, with a pruned lock and a coreutils-compatible digest', () => {
  const head = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const out = path.join(tmpDir(), 'bundle');
  const r = bundle.exportBundle({ outDir: out, ref: 'HEAD' });
  assert.equal(r.commit, head);
  assert.equal(r.items, items.size);

  const meta = JSON.parse(fs.readFileSync(path.join(out, 'BUNDLE.json'), 'utf8'));
  assert.equal(meta.schemaVersion, 'fleet-eval-ci-bundle-v1');
  assert.equal(meta.agentOlympics, head);
  assert.deepEqual(
    Object.keys(meta.files).sort(),
    [...bundle.BUNDLE_SOURCES, bundle.MANIFEST_FILE, 'package.json', 'package-lock.json'].sort()
  );
  assert.ok(!fs.existsSync(path.join(out, 'fixtures', 'fleet-eval', 'qset')), 'no Q-set bodies');

  const pkg = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['ajv', 'ajv-formats', 'js-yaml']);
  const lock = JSON.parse(fs.readFileSync(path.join(out, 'package-lock.json'), 'utf8'));
  const names = Object.keys(lock.packages).filter(Boolean);
  for (const n of ['node_modules/ajv', 'node_modules/ajv-formats', 'node_modules/js-yaml']) {
    assert.ok(names.includes(n), `${n} is locked`);
  }
  assert.ok(!names.some((n) => /eslint|prettier/.test(n)), 'no dev dependency in the lock');
  for (const n of names) {
    assert.match(lock.packages[n].integrity || '', /^sha512-/, `${n} keeps its integrity`);
  }

  const shell = spawnSync(
    'bash',
    [
      '-c',
      'cd "$1" && find . -type f -print | LC_ALL=C sort | xargs sha256sum | sha256sum',
      '_',
      out,
    ],
    { encoding: 'utf8' }
  );
  if (shell.status === 0) assert.equal(shell.stdout.split(/\s+/)[0], r.digest);
  assert.equal(bundle.bundleDigest(out), r.digest);

  // Re-export is byte-identical; a non-bundle directory is never replaced.
  assert.equal(bundle.exportBundle({ outDir: out, ref: 'HEAD', replace: true }).digest, r.digest);
  assert.throws(() => bundle.exportBundle({ outDir: out, ref: 'HEAD' }), /not empty/);
  const other = tmpDir();
  fs.writeFileSync(path.join(other, 'keep.txt'), 'x');
  assert.throws(
    () => bundle.exportBundle({ outDir: other, ref: 'HEAD', replace: true }),
    /not empty/
  );
  assert.ok(fs.existsSync(path.join(other, 'keep.txt')));
  assert.throws(
    () => bundle.exportBundle({ outDir: tmpDir(), ref: 'no-such-ref' }),
    /unknown commit/
  );
});

test('the exported check runs from the bundle alone with --qset-manifest', () => {
  const out = path.join(tmpDir(), 'bundle');
  bundle.exportBundle({ outDir: out, ref: 'HEAD' });
  const caller = tmpDir();
  const git = (args) =>
    execFileSync(
      'git',
      ['-C', caller, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
      {
        encoding: 'utf8',
      }
    ).trim();
  git(['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(caller, 'eval'), { recursive: true });
  fs.writeFileSync(
    path.join(caller, 'eval', 'fleet-eval.lock.json'),
    JSON.stringify({
      schemaVersion: 'fleet-eval-lock-v1',
      agentOlympics: COMMIT,
      repo: 'jinwon-int/caller',
      lane: 'claude-code-overlay',
      overlay: ['style.md'],
      runsDir: 'eval/fleet-eval/runs',
    })
  );
  fs.writeFileSync(path.join(caller, 'style.md'), '# style\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'main']);
  const base = git(['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(caller, 'README.md'), 'unrelated\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'pr']);
  const head = git(['rev-parse', 'HEAD']);

  const env = { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') };
  const run = (extra) =>
    spawnSync(
      process.execPath,
      [
        path.join(out, 'scripts', 'fleet-eval-ci.js'),
        '--repo-dir',
        caller,
        '--base',
        base,
        '--head',
        head,
        ...extra,
      ],
      { encoding: 'utf8', env, cwd: tmpDir() }
    );
  const ok = run(['--qset-manifest', path.join(out, 'qset-manifest.json'), '--json']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(JSON.parse(ok.stdout).status, 'not_applicable');

  const noQset = run([]);
  assert.equal(noQset.status, 2, 'without --qset-manifest the bundle has no Q-set to read');
  assert.match(noQset.stdout, /Q-set directory not found/);
  const both = run(['--qset-manifest', path.join(out, 'qset-manifest.json'), '--qset-dir', out]);
  assert.equal(both.status, 2);
  assert.match(both.stdout, /mutually exclusive/);
});
