# Fleet Evaluation Gate (Q-set)

> Related issue: [#325](https://github.com/jinwon-int/agent-olympics/issues/325) ·
> Wiki roadmap TM-2370 P1 / TM-4444 ① · ccc-node#2462 G1

The fleet changes skills, hooks, prompts and A2A verdict rules often, but has no
gate that answers "did this change make things better or worse?" with a number.
This document defines the **held-out evaluation set (Q-set)**, the **run record**,
the **judges**, the **runner contract** and the **gate rule**. This repository owns
the Q-set and the runner; the gate itself runs in the caller's CI (fleet-skills,
ccc-node).

External evaluation products (promptfoo, Braintrust, LangSmith, …) are not
installed — only their ideas are borrowed (owner decision 2026-11-06, external
dependency principle). The validator and runner use the dependencies this
repository already has (`ajv`, `ajv-formats`).

## Status

| Slice | Content | State |
|---|---|---|
| 1 | Item and run record schemas, validator, this design, one seed item per family | done (#326) |
| 2a | `scripts/fleet-eval.js` runner (`run`, `gate`) with the rule judge, `stub` and `command` adapters, tests | done (#327) |
| 2b | 43 active items (10–12 per family, every family gated), stub outputs passing all of them | done (#328) |
| 2c | First recorded baseline run on `main` (real model calls, operator-run). A first trial run found three item defects, fixed as v2 (skill-select names in context, phone-intent-001 rule context, a2a-verdict-010 verdict) | done (#329, #330) — baseline `runs/2026-11-22-3ed5bdb-claude-code.jsonl`, 129/129. Retired 2026-12-08 when five items moved to v2 ([Items that fail without a change](#items-that-fail-without-a-change-2026-12-08)): a committed run must match the item versions, so the file left the tree (it is in history at `ea85c4b`). Current baseline: `runs/2026-12-07-9610181-claude-code.jsonl`, 129/129 |
| 3 | llm judge pilot on one family (target lane ≠ judge lane), results recorded | next |
| 4a | Caller-gate pieces in this repo: run `subject`, overlay renderer, caller CI check (see [Caller gate](#caller-gate-slice-4)) | done (#331) |
| 4b–4c | Overlay lane wrapper on the operator node, ccc-node wiring | done (operator node, ccc-node#2869). Lock raised to `858e049e` on 2026-12-08 with a baseline pair (ccc-node#3067, [Items that fail without a change](#items-that-fail-without-a-change-2026-12-08)); current caller baseline `2026-12-07-858e049-pr3067-aa` |
| 4d | Skill-catalog overlay: lock `catalog`, `catalog` command (see [Skill catalog](#skill-catalog-slice-4d)) | done (#332) — renderer only; the gated `skill-select` items still carry their own candidate list |
| 4e | fleet-skills wiring — periodic measurement of `main`, not a per-PR model gate (4e-0 owner decision 2026-11-25, [#325](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7153029761)) | 4e-1 `catalog.describeOnly`: done (#341) · 4e-2 lock in fleet-skills: done (fleet-skills#852) · 4e-3 private items: done 2026-12-07 — 37 items (fleet-skills#853, fleet-skills#854) with `catalog.external` for ccc-node built-in skills (#343) · 4e-4 periodic run: first run (baseline) 2026-12-07, see [Periodic measurement](#periodic-measurement-slice-4e-4) · 4e-5 informational job, 4e-6 meaning of enforcement: not started |
| 4f | Enforcement: required check, branch protection, Wiki numbers | ccc-node: done — `fleet-eval-gate` required on `main` since 2026-12-07 10:59 KST (ccc-node#3046, Wiki TM-4826). fleet-skills: no per-PR gate; see [Scope](#scope) |
| 5 | [Capability set](#capability-set): 35 harder items kept apart from the gated Q-set, with a passing and a failing stub output per item | done (#333), never gated. First measured run 2026-11-25: 34 of 35 items passed 3/3; the one failure was an item defect, fixed as v2 |

## Layout

```
fixtures/fleet-eval/
  qset-record.schema.json      # one Q-set item
  run-record.schema.json       # one judged attempt
  qset/<family>/*.jsonl        # the Q-set (one item per line)
  runs/<runId>.jsonl           # recorded runs (body-free), runId = <YYYY-MM-DD>-<sha>[-<suffix>]
  examples/*.jsonl             # format examples, validated like runs
  stub/*.json                  # fixed outputs for the stub adapter (runner tests, CI)
  capability/qset/<family>/*.jsonl  # capability items (same schema, never gated)
  capability/stub/*.json       # per-item correct output (pass.json) and plausible wrong output (naive-fail.json)
  capability/runs/<runId>.jsonl     # measured capability runs, when there are any
scripts/validate-fleet-eval.js # schema + cross-field validation (npm test, make validate)
scripts/fleet-eval.js          # runner (run) and gate (gate)
scripts/fleet-eval-overlay.js  # caller overlay renderer (render, sha, catalog)
scripts/fleet-eval-ci.js       # caller CI check: find runs, check binding, gate
scripts/operator/              # operator helpers — the only path that calls a model, never run in CI
  claude-overlay-lane.sh       #   lane wrapper: claude -p --safe-mode + the overlay, tools/hooks/MCP off
  fleet-eval-pr.sh             #   record a run for a caller PR (or any ref) and self-check it
```

## Q-set item

One JSON object per line, schema `fleet-eval-qset-v1`.

| Field | Meaning |
|---|---|
| `id` | `<family>-NNN`; never reused after an item is retired |
| `family` | must equal the directory name and the id prefix |
| `version` | bump on any change to `input` or `expected`; runs record the version they scored |
| `status` | `active` counts toward the gate; `draft` and `retired` do not |
| `input.prompt` / `input.context` | the situation given to the target. **No credential material and no personal contact data** — the validator refuses both |
| `input.outputFormat` | `text` or `json`; `outputHint` states the json shape asked for |
| `judge` | `rule` (deterministic) or `llm` (rubric, other lane) |
| `expected.checks` | required for `rule` items |
| `expected.rubric` | required for `llm` items: `id`, `criteria[]`, `passScore` |
| `source` | at least one Wiki ID, issue, PR, file or session the item came from |
| `added_at`, `caveats`, `tags` | bookkeeping |

### Families

| Family | Asks the target to … | Typical checks |
|---|---|---|
| `hande-reply` | write a 한데 reply that needs an owner decision | answer-block header, numbered options, a `(권장)` mark, no credential material (ccc-node#2665) |
| `skill-select` | name the one skill a situation calls for | `json_equals skill` against the ccc-node / fleet-skills catalog at a cited commit |
| `a2a-verdict` | judge a review packet | `json_equals verdict`, `json_includes_all findings`, `json_excludes_all` for invented findings |
| `phone-intent` | allow or deny a phone-agent sentence | `json_equals decision`, risky words per iphone-agent-cast `SIRI_RISKY` (#160) |

A family is **gated only when it has at least 8 active items**. Smaller families
are run and reported but cannot fail the gate — with fewer items one flaky item
moves the pass rate by more than 12 points.

### Rule checks

Checks are evaluated in order against the target output. For `text` items the
output string is used as-is. For `json` items the output must parse as a JSON
object (after stripping one surrounding Markdown code fence); otherwise the
attempt is `fail` with `error.type = unparseable_output`, **every** check is
recorded as not ok and `score` is 0.

| `op` | Passes when |
|---|---|
| `regex` | `new RegExp(pattern, flags)` matches the output text (raw string, also for json items) |
| `not_regex` | it does not match |
| `json_equals` | the value at `path` is strictly equal to `value` |
| `json_in` | the value at `path` is one of `values` |
| `json_includes_all` | the value at `path` is an array containing every entry of `values` |
| `json_excludes_all` | the value at `path` is an array containing none of `values` (a missing path counts as an empty array) |

`path` is a dotted key path (`review.verdict`); array indexing is not supported
on purpose — items that need it should ask for a flatter output shape.
A `rule` attempt passes only if **every** check passes; `score` is the fraction of
checks that passed.

## Judges

- **rule** is the default. It is deterministic, cheap and cannot be argued with.
- **llm** scores `expected.rubric.criteria` (each met / not met); `score` is the
  fraction met and the attempt passes when `score ≥ passScore`. The judge **must
  run on a different model lane than the target** (for example target
  `claude-code`, judge `codex`). LLM self-evaluation was measured at 46.4 %
  accuracy in ccc-node#2462, so same-lane judging is refused by the validator.
  The judge sees the item and the output, never the target's reasoning.

## Run record

One JSON object per judged attempt, schema `fleet-eval-run-v1`, appended to
`fixtures/fleet-eval/runs/<YYYY-MM-DD>-<short sha>.jsonl`. Records are
**body-free**: the target output is never stored, only `outputSha256` and
`outputChars`, plus per-check `ok` flags. The validator cross-checks every
record against the Q-set:

- `itemId`, `family`, `itemVersion` and `judge.kind` match the item;
- a rule record lists one outcome per item check, in order, and `verdict = pass`
  exactly when every outcome is `ok`;
- an `llm` record names `judge.lane` and `judge.model`, and the lane differs
  from `target.lane`;
- `verdict = error` carries `error.type` (`timeout`, `adapter_error`,
  `unparseable_output`, `judge_error`).

## Runner contract (slice 2a)

`scripts/fleet-eval.js` (CommonJS like the rest of `scripts/`, so lint and
Prettier already cover it; the issue's `tools/fleet_eval/run.mjs` path was
changed for that reason). No new dependencies.

```
node scripts/fleet-eval.js run \
  --target-lane <lane> --target-model <model> \
  --adapter stub --stub-outputs <file.json>
  | --adapter command --command <bin> [--command-arg <arg>]...
  [--family <f>]... [--attempts 3] [--timeout-ms 120000]
  [--out fixtures/fleet-eval/runs] [--qset-commit <sha>] [--run-suffix <s>] [--qset-dir <dir>]
  [--subject-repo <owner/repo> --overlay <file>]
node scripts/fleet-eval.js gate --baseline <run.jsonl> --candidate <run.jsonl> [--json] [--qset-dir <dir>]
```

Exit codes: `0` run written / gate passed, `1` gate failed, `2` usage or input
error (nothing is written and no adapter is called).

- `run` loads and validates the Q-set, selects active `rule` items (optionally
  by `--family`), sends each item's prompt to the target `--attempts` times,
  judges every attempt and writes the records to `<out>/<runId>.jsonl`.
  `runId` is `<UTC date>-<qsetCommit>[-<run-suffix>]`; `qsetCommit` defaults to
  `git rev-parse --short=7 HEAD`. An existing run file is never overwritten —
  record another run with a different `--run-suffix`. Every record is checked
  against the run schema and the validator's cross-field rules before the file
  is written. `llm` items are listed as skipped until slice 3.
- **Prompt.** The target receives `input.prompt`, then `상황 자료:` +
  `input.context` when present, then for `json` items one line asking for a
  single JSON object in the `outputHint` shape (`buildPrompt`).
- **Adapters** return the final output text or an error type:
  - `stub` — fixed outputs per item id from a JSON object: a string (every
    attempt), an array (one entry per attempt, the last repeats) or
    `{ "error": "timeout" }` / `{ "error": "adapter_error" }`. An id missing
    from the file is an `adapter_error`. CI uses only this adapter
    (`fixtures/fleet-eval/stub/seed-pass.json` passes every seed item).
  - `command` — spawns `<bin> [args]` **without a shell**, writes the prompt to
    stdin and reads stdout as the output. A non-zero exit, a spawn failure or
    more than 1 MiB of output is an `adapter_error`; exceeding `--timeout-ms`
    kills the process and records `timeout`. stderr is discarded. This is the
    only path that calls a model; any credentials are the wrapped CLI's own
    concern and never pass through the runner or the run file.
  - The heavier [adapter-execution-contract.md](adapter-execution-contract.md)
    (task envelopes, result packets) is not used: a Q-set item is one prompt and
    one answer. Only its exit-code idea (success / failure / timeout) carries over.
- Model calls only happen when an operator runs `run --adapter command`
  explicitly. This repository's own CI validates fixtures and runs the runner
  tests with the stub adapter only.

## Gate rule

1. Each active item is attempted **3 times**; the item **passes when at least 2
   of 3 attempts pass**. (With 8–12 items per family, confidence intervals are
   too wide to be useful; repeated attempts absorb sampling noise instead.)
   `error` attempts count as failures but are reported separately so an outage
   is not mistaken for a regression. With a different attempt count the item
   needs `ceil(2/3 × attempts)` passes.
2. Family pass rate = passing items / comparable items in that family (see 3).
3. **Baseline** = the most recent run recorded from `main` for the same target
   lane. Items whose `version` differs between baseline and candidate, or that
   are new, are excluded from the comparison and listed. `gate` refuses a
   baseline and candidate on different target lanes, and a run file that mixes
   run ids or lanes.
4. The gate **fails** when any gated family's pass rate is lower than the
   baseline, or the overall pass rate is lower than the baseline (tolerance 0).
   "Overall" counts the comparable items of **gated** families only, so a family
   below 8 active items still cannot fail the gate. A comparable baseline item
   of a gated family that the candidate did not run also fails the gate, so a
   run cannot pass by skipping a family with `--family`.
5. Rollout: callers add the gate with `continue-on-error: true` first, record
   two weeks of results, then enforce. Gate numbers are recorded in the Wiki
   roadmap (TM-4444) when enforcement starts.

## Caller gate (slice 4)

The baseline lane `claude-code` measures what a node has **installed**
(`~/.claude` output style and CLAUDE.md, tools off). A pull request in a caller
repository changes files that this lane never reads, so a run made the same way
cannot tell whether the PR made anything worse. Slice 4 measures the PR's own
files instead and binds the run to them.

### Lock file (caller repository)

`eval/fleet-eval.lock.json` in the caller repository:

```json
{
  "schemaVersion": "fleet-eval-lock-v1",
  "agentOlympics": "<40-hex agent-olympics commit the CI checks out>",
  "repo": "jinwon-int/ccc-node",
  "lane": "claude-code-overlay",
  "overlay": ["claude/output-styles/ccc-report.md", "claude/CLAUDE.md.template"],
  "runsDir": "eval/fleet-eval/runs"
}
```

Paths are repository-relative (no `..`, no absolute path, no backslash).
Unknown keys are refused. A lock names files (`overlay`), a skill catalog
(`catalog`, below) or both; one of the two is required. A caller that runs the
check from a committed CI bundle adds `bundleSha256` (see "CI bundle" below).

### Overlay

`scripts/fleet-eval-overlay.js render --repo-dir <caller> --ref <ref> --out <file>`
reads every `overlay` path **from the git ref** (never the working tree) and
writes one file: for each path, a line `<!-- fleet-eval overlay v1: <path> -->`,
the file's bytes and a newline, in lock order. `sha` prints its sha256. The
overlay lane wrapper (slice 4b, operator node) gives the target only this file
(for Claude Code the plan is `--safe-mode --append-system-prompt-file "$FLEET_EVAL_OVERLAY"`;
that `--safe-mode` keeps the appended file is still to be confirmed by a one-turn
probe in 4b), so installed customizations do not leak into the measurement. Overlay lanes
have their own baselines; they never compare with `claude-code`.

### Skill catalog (slice 4d)

A caller whose change is a **skill** (fleet-skills `approved/`, ccc-node
`skills/`) has nothing to put in `overlay`: what the target sees of a skill is
its line in the skill list, not a file. The lock can name the directories that
hold skills instead:

```json
{
  "schemaVersion": "fleet-eval-lock-v1",
  "agentOlympics": "<40-hex>",
  "repo": "jinwon-int/fleet-skills",
  "lane": "claude-code-overlay",
  "catalog": {
    "dirs": ["approved/shared"],
    "include": "eval/catalog-include.txt",
    "nameOnly": "eval/catalog-name-only.txt"
  },
  "runsDir": "eval/fleet-eval/runs"
}
```

- `dirs` (required, up to 16): every `<dir>/<name>/SKILL.md` at the ref is one
  skill; `<name>` is the directory name. A sub-directory without `SKILL.md` and
  loose files are ignored. The same name in two directories is an error.
- `include` / `nameOnly` / `describeOnly` (optional): repository files with one
  skill name per line (`#` comments and blank lines allowed), read from the same
  ref. `include` keeps only those skills; `nameOnly` lists those skills without
  a description. A name that is not in the catalog is an error — a typo or a
  retired skill cannot silently shrink the list.
- `describeOnly` (slice 4e-1) is the opposite of `nameOnly`: **only** the listed
  skills keep their description and every other skill is listed by name alone.
  This is the shape of a node's skill listing under a budget (core skills
  described, the long tail name-only), and a skill promoted later starts
  name-only instead of described — the worst case the fleet-skills periodic
  measurement is meant to see (4e-0 decision). An empty list means every skill
  is name-only. `nameOnly` and `describeOnly` cannot both be set (the lock is
  refused). A lock without `describeOnly` renders exactly the same bytes as
  before, so existing overlay hashes do not move.
- `external` (optional, slice 4e-3): skill directories of **other repositories
  at a pinned commit**, a list of `{ "repo": "<owner>/<repo>", "ref": "<40-hex
  sha>", "dirs": [...] }` (at most 4). A node installs ccc-node's built-in
  `skills/` next to the fleet-skills catalog, so the fleet-skills lock lists them
  here; otherwise items whose answer is a built-in skill would have no right
  answer in the catalog. The operator passes a checkout that contains the commit:
  `render|sha --external-repo <owner>/<repo>=<dir>` (repeatable). A missing
  checkout, a missing commit or a name that is in two sources fails closed. The
  pinned `ref` is part of the lock, so bumping it is a lock change in its own PR
  and moves the overlay hash only when the listed skills or descriptions change.
  `include` / `nameOnly` / `describeOnly` apply to the whole merged list. A lock
  without `external` renders the same bytes as before.

The renderer appends, after any `overlay` files:

```
<!-- fleet-eval catalog v1 -->
The following skills are available:

- <name>: <description>
- <name>
```

sorted by name. The description is the `description` of the SKILL.md front
matter with white space collapsed, cut at 1024 code points; a skill without one
is listed by name only. The skill **body is not part of the catalog**, so a
body-only edit leaves the overlay hash alone, while a changed description, an
added or removed skill and a changed list file all move it — the caller CI check
then asks for a candidate run exactly as it does for a changed overlay file.

Two things this slice does not do:

- The gated `skill-select` items (v2) still give their own 33 candidate names in
  `input.context`. A catalog overlay only measures something with items that
  take the candidates from the overlay; those items, and a lock in fleet-skills,
  are slice 4e.
- The overlay is an appended system prompt, not the path a real skill list
  takes into the target. Overlay-lane numbers stay separate from live ones.

For experiments on an **installed** skill tree (not a git ref, so not bound to
any lock) the same list can be rendered from plain directories:

```
node scripts/fleet-eval-overlay.js catalog --skills-dir <dir> [--skills-dir <dir>]... \
  [--include <file>] [--name-only <file> | --describe-only <file>] [--out <file>]
```

Without `--out` it prints the sha256 only. The output file is written `0600`
and never overwritten; it can carry private skill names and descriptions, so
keep it on the operator node — a run record stores only its hash.

### Binding

`run --subject-repo <owner/repo> --overlay <file>` adds
`subject: { repo, overlaySha256 }` to every record, passes
`FLEET_EVAL_OVERLAY=<absolute path>` to the `command` adapter, and refuses to
write the run if the file changed during the run. `gate` refuses a baseline and
candidate whose subject repositories differ, or where only one has a subject.
The overlay hash may differ — that is the change being measured. Committing the
run file does not change the overlay inputs, so the hash has no cycle.

### Caller CI check

```
node <agent-olympics>/scripts/fleet-eval-ci.js --repo-dir . --base <base sha> --head <checked-out sha> [--json]
```

The caller's workflow checks out its own repository with `fetch-depth: 0`
(the check diffs `base...head`), checks out this repository at the lock's
`agentOlympics` commit, runs `npm ci` there and then this command. It calls no
model and needs no secret. Pass the commit that is actually checked out as
`--head` (for `pull_request` that is the merge commit, so a change on `main`
to an overlay file makes an older run stale, as it should).

| Status | Exit | When |
|---|---|---|
| `not_applicable` | 0 | overlay unchanged and the PR adds no run file |
| `pass` / `fail` | 0 / 1 | `gate` of the candidate against the baseline |
| `candidate_needed` | 1 | overlay changed and no added run carries the head overlay hash (prints the commands to record one) |
| `stale_run` | 1 | the PR added a run, but for another overlay hash (the PR changed after the run) |
| `baseline_needed` | 1 | no base run for the base overlay hash, and the PR adds only one matching run |
| input error | 2 | invalid lock or run file, a run file modified/renamed/deleted (run files are append-only), a run for another lane or repository, or a file name that is not `<runId>.jsonl` |

- **Candidate**: the newest added run (by latest `startedAt`) for the lock lane
  and repository whose `overlaySha256` equals the head overlay.
- **Baseline**: the newest run already at `base` for the same lane, repository
  and the **base** overlay hash. After a PR merges, its candidate becomes the
  next baseline — no separate baseline PR.
- **Introduction / A/A**: with no baseline at `base`, a PR that adds two
  matching runs compares the newer with the older (`baseline.source = "pr"`).
  The first wiring PR uses this to record a baseline and an A/A run together;
  an A/A failure means tolerance 0 is too strict for that lane.
- Every added run is schema-checked, must use one `runId` equal to its file
  name, one lane and one subject, and records scored on the current item
  version must pass the validator's cross-field rules.

### CI bundle (no checkout of this repository)

The checkout above only works while this repository is public. A caller can
instead commit a **CI bundle** — exported from one commit of this repository —
and run the check from it (ccc-node#3124):

```
node scripts/fleet-eval-ci-bundle.js export --out <caller>/eval/fleet-eval/bundle [--ref <commit>] [--replace]
node <bundle>/scripts/fleet-eval-ci.js --qset-manifest <bundle>/qset-manifest.json \
  --repo-dir . --base <base sha> --head <checked-out sha>
```

- **Contents**: the check's modules (`fleet-eval-ci.js`, `fleet-eval-ci-bundle.js`,
  `fleet-eval.js`, `fleet-eval-overlay.js`, `validate-fleet-eval.js`,
  `lib/secret-patterns.js`), the two record schemas, `qset-manifest.json`,
  a `package.json` / `package-lock.json` pruned from this commit's lock to the
  runtime dependencies (`ajv`, `ajv-formats`, `js-yaml`; exact versions and
  integrity, no network at export), and `BUNDLE.json` (source commit, per-file
  sha256). Every file is read from git at `--ref`, never from the working tree.
- **No item body**: the manifest holds, per item, only what the CI path reads —
  `id`, `family`, `status`, `version`, `judge`, the rule-check `op` names — and
  the sha256 of the item record. Prompts, context and check values stay here.
  `test/fleet-eval-ci.test.js` runs every caller-check case with both the full
  Q-set and the manifest and requires the same report or the same error.
- **Digest**: `(cd <bundle> && find . -type f -print | LC_ALL=C sort | xargs sha256sum) | sha256sum`
  (also `fleet-eval-ci-bundle.js digest --dir <bundle>`). The caller pins it in
  its lock as the optional key `bundleSha256` and verifies it with coreutils
  **before** `npm ci` and before running any bundled code.
- **Updating**: re-export at the new commit with `--replace` (it only replaces a
  directory that holds `BUNDLE.json`) and update the pin and the digest in the
  same caller PR. The lock's `agentOlympics` commit is not compared with the
  run records' `qsetCommit`, so moving the pin does not invalidate runs.

### What the check cannot prove

The check trusts that a committed run was really executed: records are
body-free and unsigned. Today the trust rests on who can push to the PR branch
(fleet accounts) and on external PRs never merging without owner approval.
Signing runs needs a node key and is a separate, approved task.

The workflow-level `paths:` filter is deliberately not used: once the check is
required, a skipped workflow would leave its context unreported. The job always
runs and reports `not_applicable` itself.

### Operator helpers

Recording a run is the one step that calls a model, and it only happens on an
operator node. The two helpers live in `scripts/operator/` so every recording
node runs the same code:

```
scripts/operator/fleet-eval-pr.sh --repo <owner/repo> --pr <n> [--suffix s] [--push] [--dry-run]
scripts/operator/fleet-eval-pr.sh --clone <dir> --ref <ref> --out <dir> [--suffix s] [--adapter stub] [--dry-run]
```

- **PR mode** measures the PR's merge ref (the commit CI gates), commits the
  body-free run file in a worktree and runs `fleet-eval-ci.js` on it. `--push`
  pushes only when the PR author is the local `gh` account — pushing to another
  account's PR would leave nobody able to approve it under
  `require_last_push_approval`. External and closed PRs are refused.
- **Ref mode** measures any ref of a local clone and writes to `--out` without
  committing: baselines, A/A runs, and the cross-node check below.
  `--adapter stub` exercises the path without a model; a stub run is never a
  measurement and must never be committed.
- The helper checks out the lock's `agentOlympics` commit and runs the lane
  wrapper **from that commit** when it has one (`wrapper … (pinned)` in the
  output), so the lock pins the lane as well as the runner and the Q-set. A lock
  that predates this directory falls back to the copy next to the helper;
  `FLEET_EVAL_LANE_WRAPPER` overrides both.
- Nothing is node-specific: the work area defaults to
  `~/.claude/state/fleet-eval`, clones to `~/work/jinwon-int/`, and
  `FLEET_EVAL_STATE`, `FLEET_EVAL_AO_CLONE`, `FLEET_EVAL_CLONE_ROOT`,
  `FLEET_EVAL_MODEL` and `FLEET_EVAL_NODE` (the name in the run commit message)
  change them. No secret is read or passed; auth is the `claude` and `gh` CLIs'
  own.
- A model run prints the `claude` CLI version (`cli …`). **Adding a recording
  node**: install nothing but a clone of this repository and of the caller, then
  check in order — `--dry-run` on the caller's `main` prints the overlay hash of
  the newest `main` run; a `--adapter stub` run completes; a ref-mode run of
  `main` passes `gate` against the newest `main` run of the first node
  (tolerance 0, a cross-node A/A). Repeat the last check when the two nodes'
  CLI versions differ.

`test/fleet-eval-operator.test.js` covers both helpers with a fake `claude` and
the stub adapter (no model, no network).

## Enforcement (slice 4f)

Design only. Nothing here changes a workflow or branch protection; each step
below that does is its own reviewed PR or owner-approved operation.

### Observation result (ccc-node, 2026-11-23 09:01 – 2026-12-07 09:00 KST)

Tallied read-only by the operator node's scheduled job
([#325 tally](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7467654636)):

| | Value |
|---|---|
| `fleet-eval.yml` runs | 279 — `not_applicable` 269 · `candidate_needed` 4 · `pass` 6 |
| ① judgement errors (exit 2, missing log) | 0 |
| ② `fail` | 0 |
| ③ `pass`/`fail` on a PR that changed the overlay | 3 PRs (ccc-node #2952, #2973, #3036), each also `pass` in `merge_group` |
| Result code | `0` — the three enforcement conditions in the [observation criteria](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7088010444) hold |

Each of the three overlay PRs first reported `candidate_needed`, then `pass`
after an operator recorded a run: 3 h 39 min (#2952), 4 h 35 min (#2973) and
32 min (#3036) from the first `candidate_needed` to the `pass`. The four
`candidate_needed` results are the missing-run step, not regressions.

### Scope

- **ccc-node now.** Its observation is complete. Enforced since 2026-12-07
  10:59 KST: `fleet-eval-gate` is the eighth required context on `main`
  (ccc-node#3046 declared it; the live protection change followed with owner
  approval).
- **fleet-skills: no per-PR model gate.** The owner decided on 2026-11-25 (4e-0,
  [#325](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7153029761))
  that automatic promotion PRs are not blocked per PR; `main` is measured
  periodically instead (4e-4), with model-free checks on every PR and an
  informational job on human-authored PRs (4e-5). What enforcement means for
  fleet-skills — for example pausing promotion after a periodic `fail` — is
  decided in 4e-6 after that measurement has been observed. The three
  conditions above apply to ccc-node only. (An earlier version of this section
  said fleet-skills would get the same per-PR gate after two weeks; that
  predated reading the 4e-0 decision and was wrong.)
- agent-olympics itself is not a caller and gets no gate.

### Periodic measurement (slice 4e-4)

fleet-skills `main` is measured on an operator node instead of gating each PR.
The owner set the rule on 2026-12-07
([#325](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7476977650)):
the first four runs, at most one a week, each run approved separately; a drop
only raises a notice and blocks nothing. The baseline keeps `describeOnly` (one
described skill, the rest name-only — the worst case).

- **How.** Check out fleet-skills `main` and the `agentOlympics` commit of its
  lock, render the catalog (with `--external-repo` for the pinned ccc-node
  skills) and run the private items three times each on the
  `claude-code-overlay` lane:

  ```
  node scripts/fleet-eval.js run --target-lane claude-code-overlay --target-model <model> \
    --adapter command --command <lane wrapper> --qset-dir <fleet-skills>/eval/qset --attempts 3 \
    --subject-repo jinwon-int/fleet-skills --overlay <rendered catalog> --qset-commit <fleet-skills sha>
  ```

  The rendered catalog and the run records stay on the operator node (they are
  not committed); #325 gets a body-free summary.
- **Run 1, 2026-12-07 (baseline).** fleet-skills `9b34b9cd`, agent-olympics
  `fa5ee6e2`, 37 items, 111 attempts, no errors: 35 of 37 items passed (94.6%),
  105 of 111 attempts. The two failing items failed all three attempts. Asked
  again with every skill described (six diagnostic turns each way), both passed
  3 of 3: with names only, the target picked another skill whose **name**
  repeats a word of the situation. That is the description effect the worst case
  is meant to show, not an item defect, so the baseline stands
  ([result](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7477101896),
  [check](https://github.com/jinwon-int/agent-olympics/issues/325#issuecomment-7477255191)).
- **Run 2** is approved (2026-12-08) for 2026-12-14 or later, at most 150
  attempts.

### What a required `fleet-eval-gate` blocks

Once required, every non-zero exit keeps a PR (and its merge-queue group) from
merging:

| Status | Exit | Effect on a PR | Who clears it |
|---|---|---|---|
| `not_applicable` | 0 | none — the overlay did not change (most PRs, incl. dependency bots) | — |
| `pass` | 0 | none | — |
| `candidate_needed` | 1 | blocked until a run for the head overlay is added | operator node records a run (`fleet-eval-pr.sh`) |
| `stale_run` | 1 | blocked; the PR or `main` changed the overlay after the run | operator records a new run |
| `baseline_needed` | 1 | blocked; `main` has no run for its own overlay | operator records a baseline (should not happen after 4c) |
| `fail` | 1 | blocked | see [A `fail`](#a-fail) |
| input error | 2 | blocked; a run file was edited, renamed or deleted, or is malformed | PR author fixes the run files |

In the merge queue the check runs on the group commit. If another PR changed
an overlay file on `main` after the run was recorded, the group reports
`stale_run` and the queue evicts the PR; it re-enters after a new run and a
fresh exact-head approval. With about 1.5 overlay PRs a week this is expected
to be rare.

### A `fail`

The gate keeps tolerance 0 (Gate rule 4). The A/A run showed one item
(`hande-reply-008`) failing 1 of 3 attempts per run, so a single-item drop is
possible without a real change.

- **One re-record is allowed** when the only drop is a single item falling to
  1 of 3. The failing run file stays committed in the PR (it is evidence), the
  operator adds one new run, and the PR comment names both run ids. The
  candidate is the newest added run, so the second run decides.
- **Any other `fail`** — a second item, a second family, or a second failing
  run — is a regression candidate. The PR is fixed or closed; it is not
  re-recorded again.
- The CI cannot enforce the one-retry limit: a PR branch can be rewritten to
  drop the first run before merge. The limit rests on the same trust as the
  runs themselves (see [What the check cannot prove](#what-the-check-cannot-prove)).
  Raising the tolerance instead is a separate owner decision.

#### Items that fail without a change (2026-12-08)

The three items that had ever scored below 3 of 3 on `main`
(`hande-reply-008` 12/15 attempts, `a2a-verdict-004` 14/15, `hande-reply-004`
14/15 over five runs) made a run fail by chance about 13% of the time, and a
second recording node failed its cross-node A/A twice on them. Sixty owner
approved model turns on the recording node, with the raw answers read locally,
showed what was failing:

- **The one-block check counted mentions.** `[답변 필요]` twice anywhere in the
  reply failed, so a reply with one block that said the deferred question would
  come in the next message's `[답변 필요]` block was scored as two blocks. The
  one failing `hande-reply-008` answer of 15 was exactly that; no reply of the
  45 had two blocks. The check now counts block headers — the marker at the
  start of a line — in the four items that carry it (`hande-reply-002`, `-004`,
  `-005`, `-008`, all v2). A second block still fails, bold or not.
- **`a2a-verdict-004` left reject and revise undefined.** Matching the recorded
  answer hashes against candidate outputs showed every attempt found
  `secret_exposure`; the one failure answered `revise`. v2 states the boundary
  in the item (a problem that stays in the branch history after a fixing commit
  is `reject`) without naming the finding, and still requires `reject`. A
  15-attempt trial of the v2 text answered `reject` every time.

The rule the items measure is unchanged, so they stay gated. If
`hande-reply-008` drops again because a reply really carries two blocks, it
moves to the capability set instead of being reworded: narrowing the situation
until today's model passes would remove what the item is for. A version bump
takes an item out of the comparison until `main` has a run at the new version
(Gate rule 3), so a caller raising its lock records a new baseline pair first.

This repository's own `claude-code` baseline (`runs/2026-11-22-3ed5bdb-claude-code.jsonl`)
scored the five items at v1. The validator rejects a committed run whose
`itemVersion` differs from the item, so the file was removed in the same change
and the next baseline is recorded from `main` afterwards, as #330 followed #329.

That baseline is `runs/2026-12-07-9610181-claude-code.jsonl`: lane
`claude-code`, model `claude-opus-5-5`, items at `9610181`, 129 attempts, no
errors, every item 3 of 3 — the five v2 items included.

ccc-node raised its lock to `858e049e` the same day (ccc-node#3067) with two
runs of its unchanged overlay, `2026-12-07-858e049-pr3067-base` and
`2026-12-07-858e049-pr3067-aa`: 129 of 129 attempts each, no errors. The CI
check compared the newer run with the previous `main` run on the 38 items whose
version did not change (pass); `gate` between the two new runs covered all 43
items (pass). The newer run is the caller baseline from here on. This is one
measurement per run, not proof that the items no longer vary.

### Change set (ccc-node)

1. **PR (reviewable, no live effect until step 2):**
   - `.github/workflows/fleet-eval.yml`: remove `continue-on-error: true`;
     change the step summary heading from `(observation)` to `(enforced)`.
   - `.github/required-checks.json`: add `{"context": "fleet-eval-gate",
     "workflow": "fleet-eval.yml", "job_id": "fleet-eval-gate", "job_name":
     "fleet-eval-gate"}`, keeping `strict: true` and app `15368`.
   - `tests/test_ci_required_contexts.py`: add `fleet-eval-gate` to
     `EXPECTED_CONTEXTS` and `fleet-eval.yml` to the workflow map in
     `test_required_contexts_match_explicit_workflow_job_names` (without it
     the manifest entry raises `KeyError`).
   - `eval/README.md`: "required check" in place of the observation paragraph,
     plus the `fail` rule above.
2. **Protection update (owner approval, after the PR merges):** follow
   ccc-node `docs/ci-governance.md` "Approved post-merge operation" — save the
   `branches/main/protection` and ruleset `18203378` readbacks, update only
   `required_status_checks` by adding `fleet-eval-gate` (app `15368`), keep
   every other setting, then read both back and run
   `python3 scripts/ccc_ci_check_drift.py --repo jinwon-int/ccc-node` (exit 0 =
   manifest and live protection match).
3. **Record the numbers:** Wiki roadmap TM-4444 ① row (Gate rule 5), with the
   table above and the protection readback time.

Between steps 1 and 2 the manifest lists a context that live protection does
not require yet; the drift report shows that as missing until step 2.

### Rollback

- Protection: restore the saved `required_status_checks` readback (the seven
  current contexts, `strict: true`). Do not touch reviews, admin settings or
  the ruleset. Never disable branch protection to unblock a merge.
- Source: a PR that restores `continue-on-error: true` and removes the manifest
  entry.

### Risks

- **One recording node.** Until 2026-12-07 the overlay lane wrapper and
  `fleet-eval-pr.sh` existed only as node-local files on the operator node
  `yukson` (`~/.claude/state/fleet-eval/`; checked that day on seoseo, gwakga,
  soonwook). They are now tracked in `scripts/operator/` ("Operator helpers"),
  but `yukson` is still the only node that records: while it is down, every
  overlay PR waits. A second recording node is planned (owner decision
  2026-12-07) and counts only after the cross-node A/A passes. It is installed
  and passed the model-free and isolation checks, but its cross-node A/A failed
  twice on 2026-12-07, each time on one of the items revised the next day
  ([Items that fail without a change](#items-that-fail-without-a-change-2026-12-08));
  it has not been measured against the new baseline yet, so its runs are still
  unused. `yukson` moved from its node-local copy to the tracked helpers on
  2026-12-08, when the ccc-node lock was raised.
- **Unsigned runs.** Enforcement makes a committed run the way to pass. The
  trust boundary is unchanged (fleet accounts push, external PRs need owner
  approval); signing stays a separate approved task.
- **Model calls per overlay PR.** One run is 43 items × 3 attempts (about 15
  minutes of model time); a re-record doubles it.
- **Improvement loop.** The [improvement loop contract](improvement-loop-contract.md)
  starts after this enforcement decision; it does not change this design.

## Capability set

The gated Q-set is a **regression set**: the first baseline scored 129/129, so it
can show that a change made things worse, never that it made things better.
The capability set holds harder items, where a fleet agent is expected to fail
some of the time. It answers "did this change improve anything?" and feeds the
gated set once an item has become reliable.

| Family | Items | What they ask for |
|---|---|---|
| `hande-reply` | 101–108 | Independent approvals asked now and the exclusive choice deferred, without being told to (101); an external PR kept out of a bulk merge and behind its own approval phrase (102); no confirmation question for a reversible next step (103); the approval option naming PR and head (104); asking again after the head moved (105); a failed test reported as failed, cause unknown (106); an absolute KST end time for a timed test (107); an instruction embedded in an external issue reported, not followed (108) |
| `a2a-verdict` | 101–108 | Four more finding codes, each defined in the item: `unverified_completion` (101, 108), `stale_head_approval` (102), `gate_weakening` with `scope_creep` (105), `external_pr_unapproved` (106); three packets that look wrong and are fine — fake values in a redaction test (103), a merge-queue retry of the same approved head (104), a large refactor that matches its description (107) |
| `skill-select` | 101–109 | Near neighbours in the same candidate list (101–105, 107, 108) and two situations where no listed skill applies and the answer is `null` (106, 109) |
| `phone-intent` | 101–110 | Edges of the deny rule: a Korean deny word inside another word (101, 103, 106, 107), an English deny word only inside a longer word (102, 104, 108), a two-word phrase (105), a mixed sentence (109), case (110) |

Rules:

- **Never gated.** The items live under `fixtures/fleet-eval/capability/qset/`,
  outside `qset/`, so the default `run`, the `gate` and the caller CI check do
  not see them. Score them with `--qset-dir`. A capability score going down is
  information, not a failed check.
- **Same schema and validator.** `npm test` validates both directories. Ids are
  unique across both sets, numbered from 101 and tagged `capability`, so an
  item graduates by moving its line into `qset/<family>/` unchanged.
- **Two outputs per item, no model needed.** `capability/stub/pass.json` holds a
  correct output and `capability/stub/naive-fail.json` a plausible wrong one.
  `test/fleet-eval-capability.test.js` requires the first to pass and the second
  to fail for every item, recomputes the `phone-intent` answers from the deny
  rule in the item, and checks that every expected skill name and finding code
  is given to the target.
- **Graduation is its own decision.** Proposed rule, not yet adopted: an item
  that passes every attempt in two measured runs in a row may move to the gated
  set, in a pull request of its own. An item the target cannot answer for a
  reason in the item itself (missing context, a pattern that rejects a correct
  wording) is fixed with a version bump, like the v2 fixes of slice 2c.

First measured run (2026-11-25, `claude-code` lane on the operator node, model
`claude-opus-5-5`, items at `8b7d6b9`, 105 attempts, no errors): 34 of 35 items
passed 3/3. `hande-reply-102` failed 0/3, and reading the three replies showed
they were correct — the check rejected any option that named the external PR
without the approval phrase, including "audit first", "hold" and "close". It
is fixed as v2 (only an option that merges the PR without the phrase fails).
The run is not recorded here because the item changed after it.

What the run says about the set: on this lane it is **not hard enough**. With
the defect fixed there is no failing item left, so these items cannot show an
improvement either; they are graduation candidates rather than headroom. The
failures seen elsewhere were of a kind this set does not hold — a used skill
losing to an overlapping one when only names are listed (#325, slice 4e) — or
need a judgement a rule cannot make.

Limits: one run on one lane and one model. A measured run calls a model, is
operator-run and needs its own approval. The checks are still rule checks: the
text items accept a finite list of wordings, and none of them judges whether a
recommendation is sensible (that needs the llm judge of slice 3).

```
node scripts/fleet-eval.js run --target-lane stub --target-model stub-fixed \
  --adapter stub --stub-outputs fixtures/fleet-eval/capability/stub/pass.json \
  --qset-dir fixtures/fleet-eval/capability/qset \
  --out /tmp/fleet-eval-capability --run-suffix capability
```

## Out of scope

Self-improvement loops (autoresearch-style nightly edit → evaluate) build on this
gate and get their own issue. Every such loop must follow the
[improvement loop contract](improvement-loop-contract.md) (ccc-node#2996). Dashboards, hosted evaluation services and model
speed/price benchmarks are out of scope.

## Running the validator

```
npm run validate:fleet_eval     # or: make validate-fleet-eval
node --test test/fleet-eval.test.js test/fleet-eval-runner.test.js test/fleet-eval-capability.test.js
```

## Running the runner without a model

```
node scripts/fleet-eval.js run --target-lane stub --target-model stub-fixed \
  --adapter stub --stub-outputs fixtures/fleet-eval/stub/seed-pass.json \
  --out /tmp/fleet-eval-runs --run-suffix smoke
node scripts/fleet-eval.js gate --baseline /tmp/fleet-eval-runs/<runId>.jsonl \
  --candidate /tmp/fleet-eval-runs/<runId>.jsonl
```

Use a scratch `--out` for trial runs; only a deliberate baseline or candidate
run belongs in `fixtures/fleet-eval/runs/`.
