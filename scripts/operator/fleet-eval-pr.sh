#!/usr/bin/env bash
# fleet-eval-pr.sh — record a caller-gate run on an operator node (agent-olympics#325 slice 4b).
# Operator helper: the only path that calls a model. Never run in CI
# (docs/fleet-eval.md "Operator helpers").
#
# PR mode (candidate run for a caller PR; commits the run file in a worktree):
#   fleet-eval-pr.sh --repo jinwon-int/ccc-node --pr <n> [--suffix s] [--push] [--dry-run]
# Ref mode (baseline/A-A run of any ref of a local clone; writes to --out, no commit):
#   fleet-eval-pr.sh --clone <dir> --ref <ref> --out <dir> [--suffix s] [--adapter stub] [--dry-run]
#
# The caller's eval/fleet-eval.lock.json (read from the ref, never the worktree)
# names the agent-olympics commit, lane, repo, overlay files and runsDir. The
# script checks out that agent-olympics commit, renders the overlay, runs the
# Q-set through claude-overlay-lane.sh (model calls: 43 items x 3 attempts) and,
# in PR mode, commits the body-free run file and runs fleet-eval-ci.js on it.
# --accept <list> (default pass): self-check statuses that still allow --push
# (introduction: baseline_needed for the first run, pass,fail for the A/A run).
# --push pushes only when the PR author is the local gh account (pushing to the
# other account's PR would leave nobody able to approve it under
# require_last_push_approval). --dry-run renders and prints, calls no model.
# --adapter stub (ref mode only) exercises the script without a model; such a
# run is not a measurement and must never be committed.
#
# Exit: 0 ok · 2 usage/input · 3 refused (external PR, closed, author mismatch)
#       4 run failed · 5 CI self-check did not pass (commit kept, not pushed)
#
# Env (all optional):
#   FLEET_EVAL_STATE         work area (default ~/.claude/state/fleet-eval): pinned
#                            agent-olympics worktrees, PR worktrees, temp files
#   FLEET_EVAL_AO_CLONE      agent-olympics clone (default ~/work/jinwon-int/agent-olympics)
#   FLEET_EVAL_CLONE_ROOT    where caller clones live in PR mode (default ~/work/jinwon-int);
#                            --clone <dir> overrides it for one repository
#   FLEET_EVAL_LANE_WRAPPER  lane wrapper to run. Default: the wrapper in the pinned
#                            agent-olympics commit (the lock then pins the lane too),
#                            else the copy next to this script
#   FLEET_EVAL_MODEL         target model (default claude-opus-5-5)
#   FLEET_EVAL_NODE          name written into the run commit message
set -euo pipefail

SELF_DIR=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
STATE=${FLEET_EVAL_STATE:-$HOME/.claude/state/fleet-eval}
AO_CLONE=${FLEET_EVAL_AO_CLONE:-$HOME/work/jinwon-int/agent-olympics}
CLONE_ROOT=${FLEET_EVAL_CLONE_ROOT:-$HOME/work/jinwon-int}
NODE_NAME=${FLEET_EVAL_NODE:-an operator node}
export FLEET_EVAL_STATE="$STATE"
MODEL=${FLEET_EVAL_MODEL:-claude-opus-5-5}
LOCK=eval/fleet-eval.lock.json

die() { echo "fleet-eval-pr: $2" >&2; exit "$1"; }

repo='' pr='' clone='' ref='' out='' suffix='' push=0 dry=0 adapter=command accept=pass
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) repo=${2:?}; shift 2 ;;
    --pr) pr=${2:?}; shift 2 ;;
    --clone) clone=${2:?}; shift 2 ;;
    --ref) ref=${2:?}; shift 2 ;;
    --out) out=${2:?}; shift 2 ;;
    --suffix) suffix=${2:?}; shift 2 ;;
    --adapter) adapter=${2:?}; shift 2 ;;
    --push) push=1; shift ;;
    --accept) accept=${2:?}; shift 2 ;;
    --dry-run) dry=1; shift ;;
    *) die 2 "unknown argument $1" ;;
  esac
done
[[ -z "$suffix" || "$suffix" =~ ^[a-z0-9-]+$ ]] || die 2 "--suffix must match [a-z0-9-]+"
[[ "$adapter" = command || "$adapter" = stub ]] || die 2 "--adapter must be command or stub"
[[ "$accept" =~ ^(pass|fail|baseline_needed)(,(pass|fail|baseline_needed))*$ ]] || die 2 "--accept takes pass,fail,baseline_needed"

if [ -n "$pr" ]; then
  mode=pr
  [[ "$pr" =~ ^[0-9]+$ ]] || die 2 "--pr must be a number"
  [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die 2 "--repo must be <owner>/<repo>"
  [ -z "$ref$out" ] || die 2 "--ref/--out are ref-mode options"
  [ "$adapter" = command ] || die 2 "--adapter stub is ref-mode only (stub runs are never committed)"
  clone=${clone:-$CLONE_ROOT/${repo#*/}}
else
  mode=ref
  [ -n "$clone" ] && [ -n "$ref" ] && [ -n "$out" ] || die 2 "ref mode needs --clone, --ref and --out"
  [ "$push" -eq 0 ] || die 2 "--push is PR-mode only"
fi
[ -d "$clone/.git" ] || [ -f "$clone/.git" ] || die 2 "$clone is not a git checkout"
[ -d "$AO_CLONE/.git" ] || die 2 "agent-olympics clone not found at $AO_CLONE"

# --- resolve the ref to measure ---------------------------------------------
if [ "$mode" = pr ]; then
  meta=$(gh pr view "$pr" --repo "$repo" \
    --json state,isCrossRepository,author,headRefName,headRefOid,baseRefName) || die 2 "gh pr view failed"
  [ "$(jq -r .state <<<"$meta")" = OPEN ] || die 3 "PR #$pr is not open"
  [ "$(jq -r .isCrossRepository <<<"$meta")" = false ] || die 3 "PR #$pr is cross-repository (external); refused"
  author=$(jq -r .author.login <<<"$meta")
  case "$author" in jinon86|seoseo-ai) ;; *) die 3 "PR #$pr author $author is not a fleet account; refused" ;; esac
  head_sha=$(jq -r .headRefOid <<<"$meta")
  head_ref=$(jq -r .headRefName <<<"$meta")
  base_ref=$(jq -r .baseRefName <<<"$meta")
  git -C "$clone" fetch -q origin "$base_ref" "+refs/pull/$pr/head:refs/fleet-eval/pr-$pr-head" \
    || die 2 "fetch failed"
  [ "$(git -C "$clone" rev-parse "refs/fleet-eval/pr-$pr-head")" = "$head_sha" ] || die 2 "fetched head != $head_sha"
  # CI gates the merge commit; measure it when GitHub has one, else the head.
  if git -C "$clone" fetch -q origin "+refs/pull/$pr/merge:refs/fleet-eval/pr-$pr-merge" 2>/dev/null; then
    measure=$(git -C "$clone" rev-parse "refs/fleet-eval/pr-$pr-merge")
    measure_desc="refs/pull/$pr/merge ($measure)"
  else
    measure=$head_sha
    measure_desc="PR head $head_sha (no merge ref: conflicting?)"
  fi
else
  measure=$(git -C "$clone" rev-parse --verify "$ref^{commit}") || die 2 "unknown ref $ref"
  measure_desc="$ref ($measure)"
fi

lock_json=$(git -C "$clone" show "$measure:$LOCK" 2>/dev/null) || die 2 "$LOCK not found at $measure"
ao_sha=$(jq -r .agentOlympics <<<"$lock_json")
lane=$(jq -r .lane <<<"$lock_json")
lock_repo=$(jq -r .repo <<<"$lock_json")
runs_dir=$(jq -r .runsDir <<<"$lock_json")
[[ "$ao_sha" =~ ^[0-9a-f]{40}$ ]] || die 2 "lock agentOlympics is not a 40-hex sha"
[ "$mode" = ref ] || [ "$lock_repo" = "$repo" ] || die 2 "lock repo $lock_repo != $repo"

# --- pinned agent-olympics checkout ------------------------------------------
ao_dir=$STATE/ao/$ao_sha
if [ ! -d "$ao_dir" ]; then
  git -C "$AO_CLONE" fetch -q origin
  git -C "$AO_CLONE" cat-file -e "$ao_sha^{commit}" || die 2 "agent-olympics $ao_sha not found"
  mkdir -p "$STATE/ao"
  git -C "$AO_CLONE" worktree add -q --detach "$ao_dir" "$ao_sha"
fi
[ "$(git -C "$ao_dir" rev-parse HEAD)" = "$ao_sha" ] || die 2 "$ao_dir is not at $ao_sha"
[ -z "$(git -C "$ao_dir" status --porcelain)" ] || die 2 "$ao_dir has local changes"
[ -d "$ao_dir/node_modules" ] || (cd "$ao_dir" && npm ci --ignore-scripts --silent >/dev/null) \
  || die 2 "npm ci failed in $ao_dir"

# --- lane wrapper: env > pinned commit > next to this script ------------------
if [ -n "${FLEET_EVAL_LANE_WRAPPER:-}" ]; then
  LANE_WRAPPER=$FLEET_EVAL_LANE_WRAPPER; wrapper_src='env'
elif [ -f "$ao_dir/scripts/operator/claude-overlay-lane.sh" ]; then
  LANE_WRAPPER=$ao_dir/scripts/operator/claude-overlay-lane.sh; wrapper_src=pinned
else
  LANE_WRAPPER=$SELF_DIR/claude-overlay-lane.sh; wrapper_src=sibling
fi
[ -x "$LANE_WRAPPER" ] || die 2 "lane wrapper not found or not executable: $LANE_WRAPPER"

# --- overlay -------------------------------------------------------------
mkdir -p "$STATE"
tmp=$(mktemp -d "$STATE/tmp.XXXXXX")
chmod 700 "$tmp"
# Keep the overlay and logs only when something failed (for diagnosis).
trap 'rc=$?; if [ "$rc" -eq 0 ]; then rm -rf "$tmp"; else echo "fleet-eval-pr: kept $tmp" >&2; fi' EXIT
overlay=$tmp/overlay.md
node "$ao_dir/scripts/fleet-eval-overlay.js" render --repo-dir "$clone" --ref "$measure" --out "$overlay" >/dev/null \
  || die 2 "overlay render failed"
overlay_sha=$(sha256sum "$overlay" | cut -d' ' -f1)

# --- where the run file goes ----------------------------------------------
if [ "$mode" = pr ]; then
  wt=$STATE/work/${lock_repo#*/}-pr$pr
  if [ -e "$wt" ]; then
    [ -z "$(git -C "$wt" status --porcelain 2>/dev/null)" ] || die 2 "$wt has uncommitted changes"
    git -C "$clone" worktree remove "$wt"
  fi
  mkdir -p "$STATE/work"
  git -C "$clone" worktree add -q --detach "$wt" "$head_sha"
  out_dir=$wt/$runs_dir
  run_suffix=pr$pr${suffix:+-$suffix}
else
  out_dir=$out
  run_suffix=${suffix:-ref}
fi

if [ "$adapter" = stub ]; then
  adapter_args=(--adapter stub --stub-outputs "$ao_dir/fixtures/fleet-eval/stub/seed-pass.json")
  model_arg=stub-fixed
else
  adapter_args=(--adapter command --command "$LANE_WRAPPER")
  model_arg=$MODEL
fi
cmd=(node "$ao_dir/scripts/fleet-eval.js" run --target-lane "$lane" --target-model "$model_arg"
  "${adapter_args[@]}" --subject-repo "$lock_repo" --overlay "$overlay"
  --qset-commit "${ao_sha:0:7}" --out "$out_dir" --run-suffix "$run_suffix")

echo "measure  $measure_desc"
echo "lock     agent-olympics ${ao_sha:0:12} lane $lane repo $lock_repo"
echo "overlay  sha256 $overlay_sha"
echo "wrapper  $LANE_WRAPPER ($wrapper_src)"
if [ "$adapter" = command ]; then
  echo "cli      $(claude --version 2>/dev/null || echo 'claude CLI not found')"
fi
if [ "$dry" -eq 1 ]; then
  printf 'dry-run  '; printf '%q ' "${cmd[@]}"; echo
  exit 0
fi

mkdir -p "$out_dir"
log=$tmp/run.log
FLEET_EVAL_MODEL=$MODEL "${cmd[@]}" | tee "$log" || die 4 "run failed (log $log)"
run_file=$(sed -n 's/^run .*-> //p' "$log" | head -1)
run_id=$(sed -n 's/^run \([^:]*\):.*/\1/p' "$log" | head -1)
[ -n "$run_id" ] && [ -f "$out_dir/$run_id.jsonl" ] || die 4 "run file not found (log $log)"
echo "run file $out_dir/$run_id.jsonl"
[ "$mode" = pr ] || exit 0

# --- PR mode: commit, self-check, optional push ------------------------------
git -C "$wt" add -- "$runs_dir/$run_id.jsonl"
git -C "$wt" commit -q -F - <<EOF
eval(fleet-eval): candidate run $run_id for #$pr

Body-free fleet-eval run (agent-olympics#325) recorded on $NODE_NAME.
Lane $lane, model $MODEL, agent-olympics ${ao_sha:0:12}.
Measured $measure_desc, overlay sha256 $overlay_sha.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
base_sha=$(git -C "$clone" rev-parse "origin/$base_ref")
set +e
node "$ao_dir/scripts/fleet-eval-ci.js" --repo-dir "$wt" --base "$base_sha" --head HEAD | tee "$tmp/ci.log"
ci_rc=${PIPESTATUS[0]}
set -e
ci_status=$(sed -n '1s/^fleet-eval \([A-Z_]*\) .*/\1/p' "$tmp/ci.log" | tr 'A-Z' 'a-z')
if [ "$ci_rc" -eq 2 ] || [[ ",$accept," != *",$ci_status,"* ]]; then
  die 5 "CI self-check status '${ci_status:-?}' (exit $ci_rc) not in --accept $accept; commit kept in $wt, not pushed"
fi
echo "self-check $ci_status (accepted: $accept)"
if [ "$push" -eq 1 ]; then
  me=$(gh api user --jq .login)
  [ "$me" = "$author" ] || die 3 "PR author $author != local gh $me: not pushing (would block approval). Hand $wt/$runs_dir/$run_id.jsonl to the author."
  git -C "$wt" push -q origin "HEAD:refs/heads/$head_ref"
  echo "pushed   $(git -C "$wt" rev-parse HEAD) -> $head_ref"
else
  echo "not pushed (pass --push); commit $(git -C "$wt" rev-parse HEAD) in $wt"
fi
