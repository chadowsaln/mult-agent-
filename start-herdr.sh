#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

SESSION="ai-team"
WORKDIR="$(pwd)"
LABEL=""
STATE_FILE="${TEAM_HUB_STATE_FILE:-$HOME/mcp-team-hub/team_state.json}"
DETACH=0
SPECS=()

usage() {
  cat <<EOF
Usage: ./start-herdr.sh [options] [AGENT[:KIND] ...]

Options:
  -s, --session NAME     Herdr named session (default: ai-team)
  -d, --dir PATH         working directory for all panes (default: current directory)
  -l, --label TEXT       workspace label (default: directory basename)
      --state PATH       shared team state JSON path (default: ~/mcp-team-hub/team_state.json)
      --detach           create workspace/panes in background without attaching TUI
  -h, --help             show this help

Agent specs:
  Use bare names (e.g. Lead agent-1 agent-2) to open labeled shell panes ready for any CLI,
  or name:kind (e.g. lead:agy worker-1:pi worker-2:opencode) to auto-start supported agents.

Supported kinds include:
  agy, pi, opencode, kilo, claude, codex, gemini, cursor, cline, grok, copilot, ...

Examples:
  ./start-herdr.sh
  ./start-herdr.sh Lead agent-1 agent-2
  ./start-herdr.sh -s my-app -d ~/projects/my-app lead:agy dev1:pi dev2:opencode
  ./start-herdr.sh --detach Lead agent-1 agent-2
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -s|--session)
      SESSION="$2"
      shift 2
      ;;
    -d|--dir)
      WORKDIR="$2"
      shift 2
      ;;
    -l|--label)
      LABEL="$2"
      shift 2
      ;;
    --state)
      STATE_FILE="$2"
      shift 2
      ;;
    --detach)
      DETACH=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      SPECS+=("$1")
      shift
      ;;
  esac
done

if [[ ${#SPECS[@]} -eq 0 ]]; then
  SPECS=("Lead" "agent-1" "agent-2")
fi

if [[ -z "$LABEL" ]]; then
  LABEL="$(basename "$WORKDIR")"
fi

if ! command -v herdr >/dev/null 2>&1; then
  echo "Error: 'herdr' is not installed or not in PATH (~/.local/bin/herdr)." >&2
  echo "Install with: curl -fsSL https://herdr.dev/install.sh | sh" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: 'node' is required to parse Herdr JSON responses." >&2
  exit 1
fi

mkdir -p "$(dirname "$STATE_FILE")"

json_get() {
  local expr="$1"
  node -e "
    const fs = require('node:fs');
    const data = JSON.parse(fs.readFileSync(0, 'utf8'));
    const val = ${expr};
    if (val === undefined || val === null) process.exit(1);
    process.stdout.write(String(val));
  "
}

herdr_s() {
  herdr --session "$SESSION" "$@"
}

# Ensure headless server is running for this named session
if ! herdr_s workspace list >/dev/null 2>&1; then
  nohup herdr --session "$SESSION" server >/dev/null 2>&1 &
  ready=0
  for _ in $(seq 1 50); do
    if herdr_s workspace list >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 0.1
  done
  if [[ "$ready" -ne 1 ]]; then
    echo "Error: failed to start Herdr server for session '$SESSION'." >&2
    exit 1
  fi
fi

parse_spec() {
  local spec="$1"
  if [[ "$spec" == *:* ]]; then
    SPEC_NAME="${spec%%:*}"
    SPEC_KIND="${spec#*:}"
  else
    SPEC_NAME="$spec"
    SPEC_KIND=""
  fi
}

PANE_IDS=()
PANE_NAMES=()
PANE_KINDS=()

# Create workspace with first agent's root pane
parse_spec "${SPECS[0]}"
FIRST_NAME="$SPEC_NAME"
FIRST_KIND="$SPEC_KIND"

CREATED_JSON="$(herdr_s workspace create \
  --cwd "$WORKDIR" \
  --label "$LABEL" \
  --env "TEAM_HUB_STATE_FILE=$STATE_FILE" \
  --env "AGENT_ID=$FIRST_NAME" \
  --focus)"

WS_ID="$(printf '%s' "$CREATED_JSON" | json_get 'data.result?.workspace?.workspace_id ?? data.result?.workspace_id')"
ROOT_PANE="$(printf '%s' "$CREATED_JSON" | json_get 'data.result?.root_pane?.pane_id ?? data.result?.pane?.pane_id')"

herdr_s pane rename "$ROOT_PANE" "$FIRST_NAME" >/dev/null || true

PANE_IDS+=("$ROOT_PANE")
PANE_NAMES+=("$FIRST_NAME")
PANE_KINDS+=("$FIRST_KIND")

LAST_RIGHT_PANE="$ROOT_PANE"
for ((i = 1; i < ${#SPECS[@]}; i++)); do
  parse_spec "${SPECS[$i]}"
  NAME="$SPEC_NAME"
  KIND="$SPEC_KIND"

  if [[ $i -eq 1 ]]; then
    TARGET="$ROOT_PANE"
    DIR="right"
  else
    TARGET="$LAST_RIGHT_PANE"
    DIR="down"
  fi

  SPLIT_JSON="$(herdr_s pane split "$TARGET" \
    --direction "$DIR" \
    --cwd "$WORKDIR" \
    --env "TEAM_HUB_STATE_FILE=$STATE_FILE" \
    --env "AGENT_ID=$NAME" \
    --no-focus)"

  NEW_PANE="$(printf '%s' "$SPLIT_JSON" | json_get 'data.result?.pane?.pane_id ?? data.result?.pane_id')"
  herdr_s pane rename "$NEW_PANE" "$NAME" >/dev/null || true

  PANE_IDS+=("$NEW_PANE")
  PANE_NAMES+=("$NAME")
  PANE_KINDS+=("$KIND")
  LAST_RIGHT_PANE="$NEW_PANE"
done

# Initialize each pane (auto-start agent if :kind was given, otherwise show ready banner)
for ((i = 0; i < ${#PANE_IDS[@]}; i++)); do
  PID="${PANE_IDS[$i]}"
  NAME="${PANE_NAMES[$i]}"
  KIND="${PANE_KINDS[$i]}"

  if [[ -n "$KIND" ]]; then
    SAFE_NAME="$(printf '%s' "$NAME" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]/-/g')"
    herdr_s agent start "$SAFE_NAME" --kind "$KIND" --pane "$PID" >/dev/null
  else
    herdr_s pane run "$PID" "clear && echo '=== AGENT: $NAME ===' && echo 'State: $STATE_FILE' && echo 'Workspace: $WORKDIR'" >/dev/null
  fi
done

echo "Herdr session '$SESSION' ready (workspace: $WS_ID)"
for ((i = 0; i < ${#PANE_IDS[@]}; i++)); do
  if [[ -n "${PANE_KINDS[$i]}" ]]; then
    echo "  - ${PANE_NAMES[$i]} (${PANE_KINDS[$i]}) -> pane ${PANE_IDS[$i]}"
  else
    echo "  - ${PANE_NAMES[$i]} (shell) -> pane ${PANE_IDS[$i]}"
  fi
done

if [[ "$DETACH" -eq 1 || ! -t 0 || ! -t 1 ]]; then
  echo ""
  echo "Attach from your terminal with:"
  echo "  herdr --session $SESSION"
  exit 0
fi

exec herdr --session "$SESSION"
