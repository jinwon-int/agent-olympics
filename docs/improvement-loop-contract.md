# Improvement Loop Contract (anti-overfitting)

> Related issues: [ccc-node#2996](https://github.com/jinwon-int/ccc-node/issues/2996) (design and
> owner decisions) · [#325](https://github.com/jinwon-int/agent-olympics/issues/325) (fleet
> evaluation gate) · seoyoon-family-wiki#10730 (Wiki search evaluation) · ccc-node#2462 G1 (skill
> promotion gate) · Wiki roadmap TM-4444 ④, TM-4652, TM-4653 plan 2

A **self-improvement loop** edits something the fleet owns (a prompt, an output style, a skill
description, a page digest, an index setting), measures the edit with an evaluation, and keeps or
drops it. This document is the contract every such loop must follow **before** it runs. It does not
define a loop, add items, or call a model. The loop itself (roadmap ④) starts only after the
[fleet evaluation gate](fleet-eval.md) moves to enforcement.

Status: **draft for owner review**. The five decisions in [Decisions](#decisions) were made by the
owner on 2026-12-01 (ccc-node#2996). The rules C1–C6 are proposed wording; they become binding when
this document is merged.

## Why

What the fleet has already seen:

1. **An edit tuned to one question pushed another one out.** A Wiki page digest was edited on
   2026-11-16 to answer one memory-benchmark question. The weekly Wiki search evaluation then lost a
   different item (`node-facts`) out of the top 10 (MRR 0.909 → 0.864). The drop stayed above the
   absolute thresholds, raised no alert, and was found two weeks later (seoyoon-family-wiki#10727,
   reproduced on a copied index).
2. **The evaluations are at their ceiling.** The gated Q-set baseline is 129/129, and the
   [capability set](fleet-eval.md#capability-set) has no failing item left after one item fix. A
   ceiling evaluation can show that an edit made things worse, never that it made them better.
3. **Run-to-run spread and grader errors.** The weekly memory benchmark has moved from 41 % to 23 %
   unanswered on the same node between runs, and its grader was once wrong (ccc-node#2819). One run
   cannot decide keep or drop.
4. **The Q-set is public.** `fixtures/fleet-eval/qset/` is in this public repository. A loop whose
   proposal step can read the items it is judged on can learn the items instead of the skill.
5. External report, quoted in ccc-node#2462 (its own conditions, to be re-measured here): without a
   held-out validation gate a nightly skill-editing loop collapsed from 0.554 to 0.026 in five days;
   with the gate it gained +11.9 points.

## Rules

**C1 — Three kinds of items.** Every evaluation a loop uses is split into:

- **tuning** items — the proposal step may read them and their results;
- **validation** items — used only to decide keep or drop; the proposal step never sees their
  content, their expected answers, or per-item results;
- **sentinels** — the _other_ evaluations bound by C2, run as they are.

Validation items are not kept in a public repository. Their location and what is published follow
decision 1.

**C2 — No regression anywhere.** An edit is kept only when **both** hold:

- the target evaluation's validation items improve by more than its noise band (C3), and
- no bound evaluation (decision 2) drops by more than its noise band.

If any bound evaluation drops, the edit is dropped, whatever the target gained. The 2026-11-16 digest
edit above is the case this rule would have caught at edit time.

**C3 — Noise band and self-checking graders.** Each bound evaluation is repeated `k` times under the
same conditions (decision 2) to measure its band. A difference inside the band counts as "no
change". On every run, the grader checks itself with fixed outputs: an all-correct stub must score
full marks, an all-wrong stub must score zero, and negative controls must stay unanswered. A run
whose self-check fails decides nothing.

**C4 — Ceiling.** An evaluation whose validation baseline pass rate is at or above the ceiling
(decision 3) cannot be used to decide "improved". It may still be a sentinel. To become a loop
target it first needs harder items.

**C5 — Decision ledger and rollback.** Every edit adds one append-only line: target, change
(pull request), before and after scores per bound evaluation, bands, verdict, time, and the published
fingerprint of the validation items used (decision 1). Every kept edit is one pull request, so a
later regression is undone by reverting that pull request alone.
The ledger lives in this repository at `results/improvement-loop/<loop>.jsonl`, one JSON line per
edit (kept or dropped), checked by `test/improvement-loop-ledger.test.js`. It carries aggregates and
the validation fingerprint only, never validation items.

**C6 — Contamination and rotation.** A test proves that the proposal step's inputs exclude the
validation location. Validation items are replaced when exposure is suspected or after a fixed
period; an item moved to tuning is replaced by a new one, so the validation count does not shrink.
The check is `scripts/lib/loop-proposal-inputs.js` (test: `test/loop-proposal-inputs.test.js`): an input
list is rejected when an input resolves inside a validation root or contains one, is a copy of a
published validation file (fingerprint), or — on the evaluation node, where the items are — contains a
validation query verbatim. Missing inputs fail closed. Violations name inputs and reasons only.

**Not for loops.** Deployment and rollout, broker settings, security policy and credentials are never
loop targets: a wrong kept edit costs too much there, and each change already needs its own approval.

## Decisions

Owner decisions, 2026-12-01 ([ccc-node#2996](https://github.com/jinwon-int/ccc-node/issues/2996)):

| #   | Question                         | Decision                                                                                                                                                                                                   |
| --- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Where validation items live      | **On the node that runs the evaluation**, outside any repository. Only a **fingerprint (sha256) and the item count** are published. No new repository. Same handling as the 2026-11-24 catalog experiment |
| 2   | Evaluations bound by C2, and `k` | **Q-set, Wiki search evaluation, memory benchmark.** `k` = 1 for Wiki search (deterministic), 3 for the Q-set, 3 for the memory benchmark                                                                  |
| 3   | Ceiling (C4)                     | **95 %** validation baseline pass rate                                                                                                                                                                     |
| 4   | Recording real Wiki search queries | **Not now.** seoyoon-family-wiki#10730 keeps its rule of not using real user queries                                                                                                                    |
| 5   | Where this contract lives        | **This repository**, next to the fleet evaluation gate                                                                                                                                                     |

Consequences:

- Because validation items stay on one node, a verdict is reproduced by matching the published
  fingerprint against the C5 ledger and the run record on that node. CI can check the fingerprint and
  count; it cannot see the items.
- With `k` = 3 for two evaluations, one loop iteration calls a model several times. Each loop
  target's budget cap is set in that target's own issue.
- The Q-set `k` = 3 matches the gate's three attempts per item ([Gate rule](fleet-eval.md#gate-rule)).
  The C3 band is about whole-run spread, which the gate's "2 of 3" per-item rule does not measure.

## Relation to existing work

| Work                              | Relation                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Fleet evaluation gate](fleet-eval.md) (#325) | One of the bound evaluations. Its "held-out" means kept outside the fleet repositories, not hidden from a loop's proposal step — C1 adds the latter |
| seoyoon-family-wiki#10730         | Already applies C1 and C3 to Wiki search (more items, tuning/validation split, drop alert, evaluate a copied index before editing). Not duplicated here                 |
| ccc-node#2462 G1                  | Same principle (keep only edits that pass held-out validation) for skill promotion                                                                                   |

## Out of scope

The loop itself (proposing, evaluating, keeping or dropping edits), adding or replacing items in any
evaluation, and any measured run. The first loop target and its validation split get their own issue
after the fleet evaluation gate's observation summary on 2026-12-07 09:00 KST.
