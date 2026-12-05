#!/usr/bin/env pwsh
[CmdletBinding()]
param(
  [string]$Session = "ai-team",
  [string]$Dir = (Get-Location),
  [string]$State = "$env:HOME/mcp-team-hub/team_state.json",
  [string[]]$Agents = @("Lead", "agent-1", "agent-2")
)

$ErrorActionPreference = "Stop"

$usage = @'
Usage: ./start-team.ps1 [options] [AGENT_1 AGENT_2 ...]

Options:
  -Session NAME     tmux/Windows Terminal session name (default: ai-team)
  -Dir PATH         working directory for all panes (default: current directory)
  -State PATH       shared team state JSON path (default: ~/mcp-team-hub/team_state.json)
  -Help             show this help

Examples:
  ./start-team.ps1
  ./start-team.ps1 Lead agent-1 agent-2
  ./start-team.ps1 -Session my-app -Dir C:\projects\my-app Lead opencode kilo agent-3
'@

if ($PSBoundParameters.ContainsKey('Help')) {
  Write-Output $usage
  exit 0
}

$stateDir = Split-Path -Parent $State
if (-not (Test-Path $stateDir)) {
  New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
}
if (-not (Test-Path $State)) {
  "{}" | Out-File -FilePath $State -Encoding utf8
}

$sessionDir = $Dir

function Send-Agent-Init {
  param([string]$PaneId, [string]$AgentId)
  $escapedState = $State.Replace("'", "''")
  $escapedDir = $sessionDir.Replace("'", "''")
  $cmd = "export TEAM_HUB_STATE_FILE='$escapedState'; export AGENT_ID='$AgentId'; clear; echo '=== AGENT: $AgentId ==='; echo 'State: $escapedState'; echo 'Workspace: $escapedDir'"
  & tmux send-keys -t "$Session:$PaneId" "$cmd" Enter 2>$null
}

$isWindows = $IsWindows
$hasTmux = (Get-Command tmux -ErrorAction SilentlyContinue) -ne $null
$hasWt = (Get-Command wt -ErrorAction SilentlyContinue) -ne $null

if ($isWindows -and -not $hasTmux) {
  if (-not $hasWt) {
    Write-Error "Neither tmux nor Windows Terminal (wt) is available. Install one to use split panes."
  }

  $wtArgs = @("wt")
  $wtArgs += @("-p", "PowerShell")
  $wtArgs += @("-d", $sessionDir)
  $wtArgs += @("-t", $Session)

  for ($i = 0; $i -lt $Agents.Count; $i++) {
    if ($i -eq 0) {
      $wtArgs += @("new-tab", "-d", $sessionDir)
    } elseif ($i -eq 1) {
      $wtArgs += @("split-pane", "-H", "-d", $sessionDir)
    } else {
      $wtArgs += @("split-pane", "-V", "-d", $sessionDir)
    }
    $wtArgs += @(";")
  }

  $wtArgs += @("send-keys", "`"export TEAM_HUB_STATE_FILE='$State'; export AGENT_ID='$($Agents[0])'; clear; echo '=== AGENT: $($Agents[0]) ==='`"")

  Start-Process wt -ArgumentList ($wtArgs -join ' ') -NoNewWindow
  return
}

if (-not $hasTmux) {
  Write-Error "tmux is not installed. Install tmux or use Windows Terminal."
}

if (tmux has-session -t $Session 2>$null) {
  Write-Output "Session '$Session' already exists. Attaching..."
  tmux attach-session -t $Session
  return
}

tmux new-session -d -s $Session -n "Team" -c $sessionDir | Out-Null

for ($i = 1; $i -lt $Agents.Count; $i++) {
  if ($i -eq 1) {
    tmux split-window -h -t "$Session:0" -c $sessionDir | Out-Null
  } else {
    tmux split-window -v -t "$Session:0" -c $sessionDir | Out-Null
  }
}

if ($Agents.Count -gt 3) {
  tmux select-layout -t "$Session:0" tiled | Out-Null
}

for ($i = 0; $i -lt $Agents.Count; $i++) {
  $agentId = $Agents[$i]
  tmux send-keys -t "$Session:0.$i" "export TEAM_HUB_STATE_FILE='$State'" Enter | Out-Null
  tmux send-keys -t "$Session:0.$i" "export AGENT_ID='$agentId'" Enter | Out-Null
  tmux send-keys -t "$Session:0.$i" "clear && echo '=== AGENT: $agentId ===' && echo 'State: $State' && echo 'Workspace: $sessionDir'" Enter | Out-Null
}

tmux select-pane -t "$Session:0.0" | Out-Null
tmux attach-session -t $Session
