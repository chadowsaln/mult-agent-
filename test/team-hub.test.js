import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TeamStateStore } from "../src/store.js";
import { executeTool, listTools } from "../src/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(ROOT_DIR, "src", "server.js");

function makeTempStateFile(prefix = "team-hub-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    stateFile: path.join(dir, "team_state.json"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test("dynamic role assignment, task lifecycle, and unread message cursors", () => {
  const tmp = makeTempStateFile();
  try {
    const store = new TeamStateStore(tmp.stateFile);

    // 1. Leader sets project brief
    const briefRes = executeTool(store, "set_project_brief", {
      name: "Invoice SaaS",
      goal: "Build a multi-tenant invoicing web app with Stripe webhooks",
      workspace_path: "/tmp/invoice-saas",
      guidelines: "Respect owned_paths strictly. Run tests before review.",
      leader_id: "Lead",
    });
    assert.equal(briefRes.isError, false);

    // 2. Generic agents register themselves without hardcoded roles
    executeTool(store, "register_agent", {
      agent_id: "agent-1",
      tool: "OpenCode",
      capabilities: ["typescript", "postgres", "api"],
    });
    executeTool(store, "register_agent", {
      agent_id: "agent-2",
      tool: "Kilo",
      capabilities: ["react", "css", "copywriting"],
    });

    // 3. Leader inspects team and dynamically assigns roles based on the project
    const assign1 = executeTool(store, "assign_role", {
      agent_id: "agent-1",
      role: "Backend & Billing Engineer",
      responsibilities: "Design database schema, invoice REST API, and Stripe webhook handlers.",
      owned_paths: ["backend/", "prisma/"],
      instructions: "Write integration tests for webhook signature verification.",
    });
    assert.equal(assign1.isError, false);

    const assign2 = executeTool(store, "assign_role", {
      agent_id: "agent-2",
      role: "Frontend & UX Engineer",
      responsibilities: "Build dashboard UI, invoice editor, and onboarding flow.",
      owned_paths: ["frontend/"],
      instructions: "Coordinate API contracts with agent-1 before mocking endpoints.",
    });
    assert.equal(assign2.isError, false);

    // 4. Leader creates tasks
    const task1 = executeTool(store, "create_task", {
      title: "Setup invoice database schema",
      assigned_to: "agent-1",
      details: "Create Prisma schema for Tenants, Invoices, LineItems.",
      priority: "high",
      owned_paths: ["prisma/schema.prisma"],
    });
    assert.equal(task1.isError, false);

    const task2 = executeTool(store, "create_task", {
      title: "Build invoice list page",
      assigned_to: "agent-2",
      details: "Responsive table with status filters.",
      priority: "medium",
      dependencies: [1],
    });
    assert.equal(task2.isError, false);

    // 5. agent-1 calls get_my_brief and sees project, role, task, unread messages, teammates
    const myBriefRaw = executeTool(store, "get_my_brief", {
      agent_id: "agent-1",
      mark_as_read: false,
    });
    assert.equal(myBriefRaw.isError, false);
    const myBrief = JSON.parse(myBriefRaw.content[0].text);
    assert.equal(myBrief.project.name, "Invoice SaaS");
    assert.equal(myBrief.my_profile.role, "Backend & Billing Engineer");
    assert.deepEqual(myBrief.my_profile.owned_paths, ["backend/", "prisma/"]);
    assert.equal(myBrief.my_tasks.length, 1);
    assert.equal(myBrief.unread_messages.length, 2); // role_assignment + task notification
    assert.ok(myBrief.teammates.some((t) => t.agent_id === "agent-2" && t.role === "Frontend & UX Engineer"));

    // 6. agent-1 reads unread messages (advances cursor)
    const firstRead = JSON.parse(
      executeTool(store, "read_team_messages", {
        agent_name: "agent-1",
        unread_only: true,
      }).content[0].text
    );
    assert.equal(firstRead.count, 2);

    const secondRead = JSON.parse(
      executeTool(store, "read_team_messages", {
        agent_name: "agent-1",
        unread_only: true,
      }).content[0].text
    );
    assert.equal(secondRead.count, 0);

    // 7. Broadcast ALL message appears in unread for agent-1
    executeTool(store, "send_team_message", {
      from: "Lead",
      to: "all",
      type: "info",
      content: "Standup sync: share blockers.",
    });
    const broadcastRead = JSON.parse(
      executeTool(store, "read_team_messages", {
        agent_name: "agent-1",
        unread_only: true,
      }).content[0].text
    );
    assert.equal(broadcastRead.count, 1);
    assert.equal(broadcastRead.messages[0].to, "ALL");

    // 8. agent-1 updates task status with notify_leader
    const updRes = executeTool(store, "update_task_status", {
      task_id: 1,
      status: "review",
      notes: "Schema migrated and tested.",
      artifacts: ["prisma/schema.prisma"],
      updated_by: "agent-1",
      notify_leader: true,
    });
    assert.equal(updRes.isError, false);

    // 9. list_tasks filtering
    const reviewTasks = JSON.parse(
      executeTool(store, "list_tasks", { status: "review" }).content[0].text
    );
    assert.equal(reviewTasks.count, 1);
    assert.equal(reviewTasks.tasks[0].id, 1);

    // 10. Leader checks unread messages -> sees review_request from agent-1
    const leadMsgs = JSON.parse(
      executeTool(store, "read_team_messages", {
        agent_name: "Lead",
        unread_only: true,
      }).content[0].text
    );
    assert.ok(leadMsgs.messages.some((m) => m.type === "review_request" && m.task_id === 1));

    // 11. Validation error returns isError=true cleanly
    const badRes = executeTool(store, "update_task_status", {
      task_id: 1,
      status: "invalid_status",
    });
    assert.equal(badRes.isError, true);

    // 12. reset_workspace requires confirm=true
    const abortedReset = executeTool(store, "reset_workspace", { confirm: false });
    assert.equal(abortedReset.isError, true);

    const okReset = executeTool(store, "reset_workspace", { confirm: true });
    assert.equal(okReset.isError, false);
    const afterReset = JSON.parse(executeTool(store, "get_team_status", {}).content[0].text);
    assert.equal(afterReset.tasks.length, 0);
    assert.equal(afterReset.agents.length, 0);
    assert.equal(afterReset.project, null);
  } finally {
    tmp.cleanup();
  }
});

test("backward compatibility with legacy v1 team_state.json", () => {
  const tmp = makeTempStateFile("team-hub-legacy-");
  try {
    fs.writeFileSync(
      tmp.stateFile,
      JSON.stringify({
        messages: [{ id: 1, timestamp: "2026-01-01T00:00:00Z", from: "Lead", to: "Dev", content: "Hi" }],
        tasks: [{ id: 1, title: "Old task", assigned_to: "Dev", details: "Legacy", status: "pending", notes: "" }],
      })
    );

    const store = new TeamStateStore(tmp.stateFile);
    const newTaskRes = executeTool(store, "create_task", {
      title: "New task",
      assigned_to: "Dev",
      details: "Should get id 2",
      notify: false,
    });
    assert.equal(newTaskRes.isError, false);

    const tasks = JSON.parse(executeTool(store, "list_tasks", {}).content[0].text);
    assert.equal(tasks.count, 2);
    assert.equal(tasks.tasks[1].id, 2);
  } finally {
    tmp.cleanup();
  }
});

test("multi-process concurrency safety under parallel writes", async () => {
  const tmp = makeTempStateFile("team-hub-concurrency-");
  const workers = 6;
  const messagesPerWorker = 10;
  const tasksPerWorker = 5;

  const workerScript = `
    import { TeamStateStore } from ${JSON.stringify(path.join(ROOT_DIR, "src", "store.js"))};
    import { executeTool } from ${JSON.stringify(path.join(ROOT_DIR, "src", "tools.js"))};
    const store = new TeamStateStore(process.argv[1]);
    const workerId = process.argv[2];
    for (let i = 0; i < ${messagesPerWorker}; i++) {
      const r = executeTool(store, "send_team_message", {
        from: workerId,
        to: "Lead",
        content: "msg-" + i
      });
      if (r.isError) throw new Error(r.content[0].text);
    }
    for (let j = 0; j < ${tasksPerWorker}; j++) {
      const r = executeTool(store, "create_task", {
        title: workerId + "-task-" + j,
        assigned_to: workerId,
        details: "parallel write check",
        notify: false
      });
      if (r.isError) throw new Error(r.content[0].text);
    }
  `;

  try {
    const runs = Array.from({ length: workers }, (_, idx) => {
      return new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", workerScript, tmp.stateFile, `worker-${idx + 1}`],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += d.toString()));
        child.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`worker-${idx + 1} failed (${code}): ${stderr}`));
        });
      });
    });

    await Promise.all(runs);

    const store = new TeamStateStore(tmp.stateFile);
    const state = store.read();
    assert.equal(state.messages.length, workers * messagesPerWorker);
    assert.equal(state.tasks.length, workers * tasksPerWorker);

    const msgIds = new Set(state.messages.map((m) => m.id));
    const taskIds = new Set(state.tasks.map((t) => t.id));
    assert.equal(msgIds.size, workers * messagesPerWorker);
    assert.equal(taskIds.size, workers * tasksPerWorker);
  } finally {
    tmp.cleanup();
  }
});

test("end-to-end MCP stdio server protocol", async () => {
  const tmp = makeTempStateFile("team-hub-e2e-");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_PATH, "--state", tmp.stateFile],
  });
  const client = new Client({ name: "test-client", version: "1.0.0" });

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.equal(listed.tools.length, listTools().length);
    const names = new Set(listed.tools.map((t) => t.name));
    assert.ok(names.has("assign_role"));
    assert.ok(names.has("get_my_brief"));
    assert.ok(names.has("list_tasks"));
    assert.ok(names.has("get_team_status"));

    const briefCall = await client.callTool({
      name: "set_project_brief",
      arguments: {
        name: "E2E Demo",
        goal: "Verify stdio MCP protocol",
      },
    });
    assert.equal(briefCall.isError, false);

    const roleCall = await client.callTool({
      name: "assign_role",
      arguments: {
        agent_id: "worker-alpha",
        role: "Security Auditor",
        responsibilities: "Audit auth and input validation",
        owned_paths: ["security/"],
      },
    });
    assert.equal(roleCall.isError, false);

    const myBriefCall = await client.callTool({
      name: "get_my_brief",
      arguments: { agent_id: "worker-alpha" },
    });
    const parsed = JSON.parse(myBriefCall.content[0].text);
    assert.equal(parsed.my_profile.role, "Security Auditor");
    assert.equal(parsed.unread_messages.length, 1);
  } finally {
    await client.close();
    tmp.cleanup();
  }
});
