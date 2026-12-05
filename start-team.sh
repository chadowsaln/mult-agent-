#!/usr/bin/env bash
set -euo pipefail

SESSION="ai-team"
WORKDIR="$(pwd)"
STATE_FILE="${TEAM_HUB_STATE_FILE:-$HOME/mcp-team-hub/team_state.json}"
AGENTS=()

usage() {
  cat <<EOF
Usage: ./start-team.sh [options] [AGENT_1 AGENT_2 ...]

Options:
  -s, --session NAME     tmux session name (default: ai-team)
  -d, --dir PATH         working directory for all panes (default: current directory)
      --state PATH       shared team state JSON path (default: ~/mcp-team-hub/team_state.json)
  -h, --help             show this help

Examples:
  ./start-team.sh
  ./start-team.sh Lead agent-1 agent-2
  ./start-team.sh -s my-app -d ~/projects/my-app Lead opencode kilo agent-3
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
    --state)
      STATE_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      AGENTS+=("$1")
      shift
      ;;
  esac
done

if [[ ${#AGENTS[@]} -eq 0 ]]; then
  AGENTS=("Lead" "agent-1" "agent-2")
fi

if ! command -v tmux >/dev/null 2>&1; then
  echo "Error: tmux is not installed." >&2
  exit 1
fi

if tmux has-session -t "$SESSION" 2>/dev/null; then
  echo "Session '$SESSION' already exists. Attaching..."
  exec tmux attach-session -t "$SESSION"
fi

mkdir -p "$(dirname "$STATE_FILE")"

tmux new-session -d -s "$SESSION" -n "Team" -c "$WORKDIR"

for ((i = 1; i < ${#AGENTS[@]}; i++)); do
  if [[ $i -eq 1 ]]; then
    tmux split-window -h -t "$SESSION:0" -c "$WORKDIR"
  else
    tmux split-window -v -t "$SESSION:0" -c "$WORKDIR"
  fi
done

if [[ ${#AGENTS[@]} -gt 3 ]]; then
  tmux select-layout -t "$SESSION:0" tiled
fi

for ((i = 0; i < ${#AGENTS[@]}; i++)); do
  AGENT_ID="${AGENTS[$i]}"
  tmux send-keys -t "$SESSION:0.$i" "export TEAM_HUB_STATE_FILE='$STATE_FILE'" C-m
  tmux send-keys -t "$SESSION:0.$i" "export AGENT_ID='$AGENT_ID'" C-m
  tmux send-keys -t "$SESSION:0.$i" "clear && echo '=== AGENT: $AGENT_ID ===' && echo 'State: $STATE_FILE' && echo 'Workspace: $WORKDIR'" C-m
done

tmux select-pane -t "$SESSION:0.0"
exec tmux attach-session -t "$SESSION"
