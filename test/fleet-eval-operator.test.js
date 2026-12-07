'use strict';

// Operator helpers (scripts/operator/): the lane wrapper and fleet-eval-pr.sh.
// No model is called here — the wrapper runs against a fake `claude` on PATH and
// the helper runs in ref mode with the stub adapter or --dry-run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LANE = path.join(ROOT, 'scripts', 'operator', 'claude-overlay-lane.sh');
const HELPER = path.join(ROOT, 'scripts', 'operator', 'fleet-eval-pr.sh');
const HEAD = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

function tmpdir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function run(file, args, env) {
  return spawnSync('bash', [file, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
}

// Exact-line check on helper output (paths are compared as plain strings).
function hasLine(text, line) {
  return text.split('\n').includes(line);
}

// A fake `claude` that prints its cwd and one argument per line.
function fakeClaude(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const file = path.join(bin, 'claude');
  fs.writeFileSync(
    file,
    '#!/usr/bin/env bash\nif [ "${1:-}" = --version ]; then echo "9.9.9 (fake)"; exit 0; fi\n' +
      'echo "cwd=$PWD"\nfor a in "$@"; do echo "arg=[$a]"; done\n'
  );
  fs.chmodSync(file, 0o755);
  return bin;
}

test('lane wrapper: refuses to run without a non-empty overlay file', (t) => {
  const dir = tmpdir(t, 'fe-lane-');
  const bin = fakeClaude(dir);
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    FLEET_EVAL_STATE: path.join(dir, 'state'),
  };

  let r = run(LANE, [], env);
  assert.equal(r.status, 64);
  assert.match(r.stderr, /FLEET_EVAL_OVERLAY must name a non-empty file/);
  assert.equal(r.stdout, '', 'the CLI is never started');

  const empty = path.join(dir, 'empty.md');
  fs.writeFileSync(empty, '');
  r = run(LANE, [], { ...env, FLEET_EVAL_OVERLAY: empty });
  assert.equal(r.status, 64);
  assert.equal(r.stdout, '');
});

test('lane wrapper: isolates the target to the overlay and runs in an empty cwd', (t) => {
  const dir = tmpdir(t, 'fe-lane-');
  const bin = fakeClaude(dir);
  const state = path.join(dir, 'state');
  const overlay = path.join(dir, 'overlay.md');
  fs.writeFileSync(overlay, 'overlay text\n');
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: dir,
    FLEET_EVAL_STATE: state,
    FLEET_EVAL_OVERLAY: overlay,
  };

  const r = run(LANE, [], env);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], `cwd=${path.join(state, 'cwd')}`);
  assert.deepEqual(fs.readdirSync(path.join(state, 'cwd')), [], 'no project file in reach');
  const args = lines.slice(1).map((l) => l.replace(/^arg=\[(.*)\]$/, '$1'));
  assert.deepEqual(args, [
    '-p',
    '--model',
    'claude-opus-5-5',
    '--safe-mode',
    '--append-system-prompt-file',
    overlay,
    '--settings',
    '{"disableAllHooks":true}',
    '--tools',
    '',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--output-format',
    'text',
  ]);

  const other = run(LANE, [], { ...env, FLEET_EVAL_MODEL: 'some-model' });
  assert.match(other.stdout, /arg=\[some-model\]/);
});

test('fleet-eval-pr.sh: usage errors exit 2 before anything runs', (t) => {
  const dir = tmpdir(t, 'fe-pr-');
  const env = { HOME: dir, FLEET_EVAL_STATE: path.join(dir, 'state') };
  const cases = [
    [['--nope'], /unknown argument/],
    [['--clone', dir, '--ref', 'HEAD'], /ref mode needs --clone, --ref and --out/],
    [['--clone', dir, '--ref', 'HEAD', '--out', dir, '--push'], /--push is PR-mode only/],
    [['--repo', 'o/r', '--pr', '1', '--adapter', 'stub'], /stub is ref-mode only/],
    [['--repo', 'o/r', '--pr', 'x'], /--pr must be a number/],
    [
      ['--clone', dir, '--ref', 'HEAD', '--out', dir, '--suffix', 'Bad_Suffix'],
      /--suffix must match/,
    ],
  ];
  for (const [args, message] of cases) {
    const r = run(HELPER, args, env);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, message);
  }
  assert.equal(fs.existsSync(path.join(dir, 'state')), false, 'nothing was created');
});

test('fleet-eval-pr.sh: ref mode renders the overlay, pins the lane and records a stub run', (t) => {
  const home = tmpdir(t, 'fe-pr-');
  // Default work area: $HOME/.claude/state/fleet-eval (no FLEET_EVAL_STATE).
  const state = path.join(home, '.claude', 'state', 'fleet-eval');
  const aoDir = path.join(state, 'ao', HEAD);
  fs.mkdirSync(path.dirname(aoDir), { recursive: true });
  // The helper checks out the locked agent-olympics commit and runs `npm ci`
  // there; do both here so the test needs no network.
  git(ROOT, 'worktree', 'add', '-q', '--detach', aoDir, HEAD);
  t.after(() => {
    try {
      git(ROOT, 'worktree', 'remove', '--force', aoDir);
    } catch {
      git(ROOT, 'worktree', 'prune');
    }
  });
  fs.cpSync(path.join(ROOT, 'node_modules'), path.join(aoDir, 'node_modules'), { recursive: true });

  // A caller repository with a lock and one overlay file.
  const caller = path.join(home, 'caller');
  fs.mkdirSync(path.join(caller, 'eval'), { recursive: true });
  git(home, 'init', '-q', caller);
  const lock = {
    schemaVersion: 'fleet-eval-lock-v1',
    agentOlympics: HEAD,
    repo: 'example/caller',
    lane: 'claude-code-overlay',
    overlay: ['style.md'],
    runsDir: 'eval/fleet-eval/runs',
  };
  fs.writeFileSync(
    path.join(caller, 'eval', 'fleet-eval.lock.json'),
    JSON.stringify(lock, null, 2) + '\n'
  );
  fs.writeFileSync(path.join(caller, 'style.md'), '# style\nAnswer briefly.\n');
  git(caller, 'add', '-A');
  git(
    caller,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-q',
    '-m',
    'init'
  );

  const bin = fakeClaude(home);
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, FLEET_EVAL_AO_CLONE: ROOT };
  const out = path.join(home, 'out');
  const base = ['--clone', caller, '--ref', 'HEAD', '--out', out];

  // --dry-run: renders and prints, writes no run.
  const dry = run(HELPER, [...base, '--dry-run'], env);
  assert.equal(dry.status, 0, dry.stderr);
  const sha = dry.stdout.match(/^overlay {2}sha256 ([0-9a-f]{64})$/m)[1];
  assert.match(
    dry.stdout,
    /^lock {5}agent-olympics [0-9a-f]{12} lane claude-code-overlay repo example\/caller$/m
  );
  assert.ok(
    hasLine(dry.stdout, `wrapper  ${aoDir}/scripts/operator/claude-overlay-lane.sh (pinned)`),
    dry.stdout
  );
  assert.match(
    dry.stdout,
    /^cli {6}9\.9\.9 \(fake\)$/m,
    'the CLI version is in the log of a model run'
  );
  assert.match(dry.stdout, /^dry-run {2}/m);
  assert.equal(fs.existsSync(out), false);

  // An explicit wrapper wins over the pinned one.
  const custom = path.join(home, 'my-lane.sh');
  fs.copyFileSync(LANE, custom);
  fs.chmodSync(custom, 0o755);
  const viaEnv = run(HELPER, [...base, '--dry-run'], { ...env, FLEET_EVAL_LANE_WRAPPER: custom });
  assert.ok(hasLine(viaEnv.stdout, `wrapper  ${custom} (env)`), viaEnv.stdout);
  const missing = run(HELPER, [...base, '--dry-run'], {
    ...env,
    FLEET_EVAL_LANE_WRAPPER: path.join(home, 'nope.sh'),
  });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /lane wrapper not found or not executable/);

  // Stub run: the whole path without a model. Never a measurement.
  const r = run(HELPER, [...base, '--adapter', 'stub', '--suffix', 'selftest'], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.doesNotMatch(r.stdout, /^cli /m, 'a stub run names no CLI');
  const files = fs.readdirSync(out);
  assert.equal(files.length, 1);
  assert.match(files[0], /-selftest\.jsonl$/);
  assert.ok(hasLine(r.stdout, `run file ${out}/${files[0]}`), r.stdout);
  const records = fs
    .readFileSync(path.join(out, files[0]), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(records.length > 0);
  for (const record of records) {
    assert.deepEqual(record.subject, { repo: 'example/caller', overlaySha256: sha });
  }
  // The rendered overlay is what the hash covers, and a clean run leaves no temp dir.
  const rendered = execFileSync(
    process.execPath,
    [
      path.join(aoDir, 'scripts', 'fleet-eval-overlay.js'),
      'sha',
      '--repo-dir',
      caller,
      '--ref',
      'HEAD',
    ],
    { encoding: 'utf8' }
  );
  assert.ok(rendered.includes(sha), rendered);
  assert.deepEqual(
    fs.readdirSync(state).filter((name) => name.startsWith('tmp.')),
    []
  );
  // Sanity: the hash is a sha256 of some non-empty overlay, not of an empty file.
  assert.notEqual(sha, crypto.createHash('sha256').update('').digest('hex'));
});
