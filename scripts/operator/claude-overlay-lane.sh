#!/usr/bin/env bash
# fleet-eval command adapter target (agent-olympics#325 slice 4b): the claude-code-overlay lane.
# Operator helper — runs on an operator node, never in CI (docs/fleet-eval.md "Operator helpers").
#
# Prompt on stdin, final text on stdout. The target sees ONLY the overlay file
# the runner names in FLEET_EVAL_OVERLAY (rendered from a caller repo ref by
# scripts/fleet-eval-overlay.js; its sha256 is in every run record):
#   --safe-mode        installed CLAUDE.md, output styles, skills, hooks, MCP,
#                      plugins, agents off; OAuth still works.
#   --append-system-prompt-file  the overlay.
# Hooks, tools, MCP and session persistence are off. No secret is read or passed
# here; auth is the claude CLI's own.
#
# Env: FLEET_EVAL_OVERLAY (set by the runner), FLEET_EVAL_MODEL (default
# claude-opus-5-5), FLEET_EVAL_STATE (default ~/.claude/state/fleet-eval; the
# lane runs in its empty cwd/ so no project file is in reach).
set -euo pipefail
overlay="${FLEET_EVAL_OVERLAY:-}"
if [ -z "$overlay" ] || [ ! -f "$overlay" ] || [ ! -s "$overlay" ]; then
  echo "claude-overlay-lane: FLEET_EVAL_OVERLAY must name a non-empty file" >&2
  exit 64
fi
state="${FLEET_EVAL_STATE:-$HOME/.claude/state/fleet-eval}"
mkdir -p "$state/cwd"
cd "$state/cwd"
exec claude -p --model "${FLEET_EVAL_MODEL:-claude-opus-5-5}" \
  --safe-mode --append-system-prompt-file "$overlay" \
  --settings '{"disableAllHooks":true}' --tools "" --strict-mcp-config \
  --no-session-persistence --output-format text
