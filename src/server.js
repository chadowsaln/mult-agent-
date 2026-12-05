#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { TeamStateStore } from "./store.js";
import { executeTool, listTools } from "./tools.js";

function parseCliArgs(argv) {
  let statePath = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--state" && argv[i + 1]) {
      statePath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--state=")) {
      statePath = arg.slice("--state=".length);
    }
  }
  return { statePath };
}

export function createTeamHubServer(statePath) {
  const store = new TeamStateStore(statePath);
  const server = new Server(
    { name: "team-orchestrator-mcp", version: "2.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: listTools() };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return executeTool(store, name, args);
  });

  return { server, store };
}

async function main() {
  const { statePath } = parseCliArgs(process.argv.slice(2));
  const { server } = createTeamHubServer(statePath);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    process.stderr.write(`[mcp-team-hub] Fatal error: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
