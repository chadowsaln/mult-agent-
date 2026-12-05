#!/usr/bin/env node
import { TeamStateStore } from "./store.js";

const args = process.argv.slice(2);
let statePath = "";
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--state" && args[i + 1]) {
    statePath = args[i + 1];
    i += 1;
  } else if (args[i].startsWith("--state=")) {
    statePath = args[i].slice("--state=".length);
  }
}

const store = new TeamStateStore(statePath);
const state = store.read();

console.log(`=== MCP Team Hub Status ===`);
console.log(`State file : ${store.stateFile}`);
console.log(`Updated at : ${state.updated_at}`);
console.log("");

if (state.project) {
  console.log(`Project    : ${state.project.name} (Leader: ${state.project.leader_id})`);
  console.log(`Goal       : ${state.project.goal}`);
  if (state.project.workspace_path) {
    console.log(`Workspace  : ${state.project.workspace_path}`);
  }
} else {
  console.log("Project    : (not set yet)");
}

console.log("\n--- Agents ---");
const agents = Object.values(state.agents);
if (agents.length === 0) {
  console.log("  (no agents registered)");
} else {
  for (const a of agents) {
    const role = a.role || "(unassigned)";
    const paths = a.owned_paths?.length ? ` | paths: ${a.owned_paths.join(", ")}` : "";
    const note = a.status_note ? ` | note: ${a.status_note}` : "";
    console.log(`  - ${a.agent_id} [${a.status}] -> ${role}${paths}${note}`);
  }
}

console.log("\n--- Tasks ---");
if (state.tasks.length === 0) {
  console.log("  (no tasks yet)");
} else {
  for (const t of state.tasks) {
    console.log(`  #${t.id} [${t.status}] (${t.priority}) -> ${t.assigned_to}: ${t.title}`);
  }
}

console.log("\n--- Recent Messages (last 10) ---");
const recent = state.messages.slice(-10);
if (recent.length === 0) {
  console.log("  (no messages yet)");
} else {
  for (const m of recent) {
    const snippet = m.content.replace(/\s+/g, " ").slice(0, 100);
    console.log(`  #${m.id} [${m.type || "info"}] ${m.from} -> ${m.to}: ${snippet}`);
  }
}
