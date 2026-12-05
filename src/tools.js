import { z } from "zod";

const AGENT_STATUSES = ["idle", "working", "waiting", "blocked", "done"];
const TASK_STATUSES = ["pending", "in_progress", "blocked", "review", "done", "cancelled"];
const TASK_PRIORITIES = ["low", "medium", "high", "critical"];
const MESSAGE_TYPES = [
  "info",
  "instruction",
  "role_assignment",
  "question",
  "review_request",
  "blocker",
  "handoff",
  "status_update",
];

function normalizeTarget(name) {
  const trimmed = name.trim();
  return trimmed.toUpperCase() === "ALL" ? "ALL" : trimmed;
}

function normalizeId(name) {
  return name.trim();
}

function isMessageForAgent(msg, agentName) {
  if (agentName === "ALL") return true;
  return msg.to === agentName || msg.to === "ALL";
}

function countUnread(state, agentId) {
  const cursor = Number(state.cursors[agentId]) || 0;
  return state.messages.filter(
    (m) => m.id > cursor && isMessageForAgent(m, agentId) && m.from !== agentId
  ).length;
}

function appendMessage(state, { from, to, content, type = "info", task_id = null }) {
  state.counters.message += 1;
  const msg = {
    id: state.counters.message,
    timestamp: new Date().toISOString(),
    from: normalizeId(from),
    to: normalizeTarget(to),
    type,
    task_id: task_id ?? null,
    content,
  };
  state.messages.push(msg);
  return msg;
}

function ensureAgentEntry(state, agentId) {
  const id = normalizeId(agentId);
  const now = new Date().toISOString();
  if (!state.agents[id]) {
    state.agents[id] = {
      agent_id: id,
      tool: "",
      role: "",
      responsibilities: "",
      owned_paths: [],
      instructions: "",
      capabilities: [],
      status: "idle",
      status_note: "",
      workspace_path: "",
      assigned_by: "",
      registered_at: now,
      updated_at: now,
    };
  }
  return state.agents[id];
}

export const TOOL_DEFINITIONS = [
  {
    name: "set_project_brief",
    description:
      "Define or update the shared project brief (name, goal, workspace path, guidelines, and leader ID). Typically called first by the Leader.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short project name" },
        goal: { type: "string", description: "Clear project objective and deliverables" },
        workspace_path: { type: "string", description: "Absolute or relative workspace directory" },
        guidelines: {
          type: "string",
          description: "Shared architecture, coding standards, or path isolation rules",
        },
        leader_id: {
          type: "string",
          description: "Agent ID of the team leader (default: Lead)",
        },
      },
      required: ["name", "goal"],
    },
    schema: z.object({
      name: z.string().min(1),
      goal: z.string().min(1),
      workspace_path: z.string().optional(),
      guidelines: z.string().optional(),
      leader_id: z.string().min(1).optional(),
    }),
    handler(store, args) {
      const project = store.update((state) => {
        const now = new Date().toISOString();
        const leaderId = normalizeId(args.leader_id || state.project?.leader_id || "Lead");
        state.project = {
          name: args.name.trim(),
          goal: args.goal.trim(),
          workspace_path: args.workspace_path?.trim() ?? state.project?.workspace_path ?? "",
          guidelines: args.guidelines?.trim() ?? state.project?.guidelines ?? "",
          leader_id: leaderId,
          updated_at: now,
        };
        const leader = ensureAgentEntry(state, leaderId);
        if (!leader.role) {
          leader.role = "Team Leader";
          leader.responsibilities =
            "Analyze the project, dynamically assign roles to agents, break down tasks, review work, and coordinate delivery.";
          leader.updated_at = now;
        }
        return state.project;
      });
      return {
        text: `Project brief updated for "${project.name}" (Leader: ${project.leader_id}).\n${JSON.stringify(project, null, 2)}`,
      };
    },
  },
  {
    name: "register_agent",
    description:
      "Register an available agent in the team roster (self-registration on startup or pre-registration by the Leader).",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: {
          type: "string",
          description: "Unique identifier for the agent (e.g., Lead, agent-1, opencode, kilo)",
        },
        tool: {
          type: "string",
          description: "CLI or runtime powering this agent (e.g., Antigravity, OpenCode, Kilo)",
        },
        capabilities: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of strengths or tools available to this agent",
        },
        workspace_path: {
          type: "string",
          description: "Working directory or git worktree path for this agent",
        },
        status: {
          type: "string",
          enum: AGENT_STATUSES,
          description: "Initial status (default: idle)",
        },
        status_note: { type: "string", description: "Optional status note" },
      },
      required: ["agent_id"],
    },
    schema: z.object({
      agent_id: z.string().min(1),
      tool: z.string().optional(),
      capabilities: z.array(z.string()).optional(),
      workspace_path: z.string().optional(),
      status: z.enum(AGENT_STATUSES).optional(),
      status_note: z.string().optional(),
    }),
    handler(store, args) {
      const agent = store.update((state) => {
        const entry = ensureAgentEntry(state, args.agent_id);
        if (args.tool !== undefined) entry.tool = args.tool.trim();
        if (args.capabilities !== undefined) entry.capabilities = args.capabilities;
        if (args.workspace_path !== undefined) entry.workspace_path = args.workspace_path.trim();
        if (args.status !== undefined) entry.status = args.status;
        if (args.status_note !== undefined) entry.status_note = args.status_note.trim();
        entry.updated_at = new Date().toISOString();
        return entry;
      });
      return {
        text: `Agent "${agent.agent_id}" registered.\n${JSON.stringify(agent, null, 2)}`,
      };
    },
  },
  {
    name: "assign_role",
    description:
      "Dynamically assign or update a role, responsibilities, owned file paths, and tailored instructions for an agent. Optionally notifies the agent via team message.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Target agent ID" },
        role: {
          type: "string",
          description:
            "Dynamic role title chosen for this project (e.g., Backend Engineer, UI Designer, QA Tester, Docs Writer)",
        },
        responsibilities: {
          type: "string",
          description: "What this agent owns and is responsible for delivering",
        },
        owned_paths: {
          type: "array",
          items: { type: "string" },
          description: "Directories or file globs this agent owns to prevent edit conflicts",
        },
        instructions: {
          type: "string",
          description: "Detailed instructions, constraints, or handoff protocol for this role",
        },
        assigned_by: {
          type: "string",
          description: "ID of the assigning leader (defaults to project leader_id or 'Lead')",
        },
        notify: {
          type: "boolean",
          description: "Send a role_assignment message to the agent (default: true)",
        },
      },
      required: ["agent_id", "role", "responsibilities"],
    },
    schema: z.object({
      agent_id: z.string().min(1),
      role: z.string().min(1),
      responsibilities: z.string().min(1),
      owned_paths: z.array(z.string()).optional(),
      instructions: z.string().optional(),
      assigned_by: z.string().min(1).optional(),
      notify: z.boolean().optional(),
    }),
    handler(store, args) {
      const result = store.update((state) => {
        const assigner = normalizeId(args.assigned_by || state.project?.leader_id || "Lead");
        const entry = ensureAgentEntry(state, args.agent_id);
        entry.role = args.role.trim();
        entry.responsibilities = args.responsibilities.trim();
        if (args.owned_paths !== undefined) entry.owned_paths = args.owned_paths;
        if (args.instructions !== undefined) entry.instructions = args.instructions.trim();
        entry.assigned_by = assigner;
        entry.updated_at = new Date().toISOString();

        let notification = null;
        if (args.notify !== false) {
          const pathsLine =
            entry.owned_paths.length > 0
              ? `\nOwned paths: ${entry.owned_paths.join(", ")}`
              : "";
          const instrLine = entry.instructions ? `\nInstructions: ${entry.instructions}` : "";
          notification = appendMessage(state, {
            from: assigner,
            to: entry.agent_id,
            type: "role_assignment",
            content: `You have been assigned the role "${entry.role}".\nResponsibilities: ${entry.responsibilities}${pathsLine}${instrLine}`,
          });
        }
        return { agent: entry, notification };
      });

      const msgNote = result.notification
        ? ` (notification message #${result.notification.id} sent)`
        : "";
      return {
        text: `Assigned role "${result.agent.role}" to "${result.agent.agent_id}"${msgNote}.\n${JSON.stringify(result.agent, null, 2)}`,
      };
    },
  },
  {
    name: "update_agent_status",
    description: "Update an agent's current working status and optional status note.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Agent ID" },
        status: { type: "string", enum: AGENT_STATUSES, description: "Current status" },
        status_note: { type: "string", description: "Short summary of current activity or blocker" },
      },
      required: ["agent_id", "status"],
    },
    schema: z.object({
      agent_id: z.string().min(1),
      status: z.enum(AGENT_STATUSES),
      status_note: z.string().optional(),
    }),
    handler(store, args) {
      const agent = store.update((state) => {
        const entry = ensureAgentEntry(state, args.agent_id);
        entry.status = args.status;
        if (args.status_note !== undefined) entry.status_note = args.status_note.trim();
        entry.updated_at = new Date().toISOString();
        return entry;
      });
      return {
        text: `Agent "${agent.agent_id}" status updated to "${agent.status}".`,
      };
    },
  },
  {
    name: "get_my_brief",
    description:
      "Fetch an agent's complete working context in one call: project brief, assigned dynamic role, owned paths, instructions, assigned tasks, unread messages, and teammates.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Your agent ID" },
        mark_as_read: {
          type: "boolean",
          description: "Whether to advance your read cursor to the latest fetched message (default: false)",
        },
      },
      required: ["agent_id"],
    },
    schema: z.object({
      agent_id: z.string().min(1),
      mark_as_read: z.boolean().optional(),
    }),
    handler(store, args) {
      const agentId = normalizeId(args.agent_id);
      const snapshot = store.update((state) => {
        const profile = state.agents[agentId] || null;
        const cursor = Number(state.cursors[agentId]) || 0;
        const unreadMessages = state.messages.filter(
          (m) => m.id > cursor && isMessageForAgent(m, agentId)
        );
        if (args.mark_as_read && unreadMessages.length > 0) {
          state.cursors[agentId] = unreadMessages[unreadMessages.length - 1].id;
        }
        const myTasks = state.tasks.filter((t) => t.assigned_to === agentId);
        const teammates = Object.values(state.agents)
          .filter((a) => a.agent_id !== agentId)
          .map((a) => ({
            agent_id: a.agent_id,
            role: a.role || "(unassigned)",
            status: a.status,
            owned_paths: a.owned_paths,
          }));
        return {
          project: state.project,
          my_profile: profile,
          my_tasks: myTasks,
          unread_messages: unreadMessages,
          teammates,
        };
      });
      return {
        text: JSON.stringify(snapshot, null, 2),
      };
    },
  },
  {
    name: "get_team_status",
    description:
      "Get a full overview of the project brief, all registered agents (with roles, status, owned paths, unread counts), task summary, and recent messages.",
    inputSchema: {
      type: "object",
      properties: {
        recent_messages_limit: {
          type: "number",
          description: "Number of most recent messages to include (default: 15)",
        },
      },
    },
    schema: z.object({
      recent_messages_limit: z.number().int().min(0).max(200).optional(),
    }),
    handler(store, args) {
      const limit = args.recent_messages_limit ?? 15;
      const state = store.read();
      const taskCounts = {};
      for (const s of TASK_STATUSES) taskCounts[s] = 0;
      for (const t of state.tasks) {
        taskCounts[t.status] = (taskCounts[t.status] || 0) + 1;
      }

      const agents = Object.values(state.agents).map((a) => ({
        ...a,
        unread_messages: countUnread(state, a.agent_id),
        active_tasks: state.tasks.filter(
          (t) =>
            t.assigned_to === a.agent_id &&
            t.status !== "done" &&
            t.status !== "cancelled"
        ).length,
      }));

      const recentMessages = limit > 0 ? state.messages.slice(-limit) : [];
      const overview = {
        state_file: store.stateFile,
        updated_at: state.updated_at,
        project: state.project,
        agents,
        task_summary: {
          total: state.tasks.length,
          by_status: taskCounts,
        },
        tasks: state.tasks,
        recent_messages: recentMessages,
      };
      return {
        text: JSON.stringify(overview, null, 2),
      };
    },
  },
  {
    name: "send_team_message",
    description:
      "Send a message, instruction, question, review request, or handoff to another agent or ALL agents.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Sender agent ID" },
        to: { type: "string", description: "Recipient agent ID or ALL" },
        content: { type: "string", description: "Message body or technical details" },
        type: {
          type: "string",
          enum: MESSAGE_TYPES,
          description: "Message category (default: info)",
        },
        task_id: {
          type: "number",
          description: "Optional related task ID",
        },
      },
      required: ["from", "to", "content"],
    },
    schema: z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      content: z.string().min(1),
      type: z.enum(MESSAGE_TYPES).optional(),
      task_id: z.number().int().positive().optional(),
    }),
    handler(store, args) {
      const msg = store.update((state) =>
        appendMessage(state, {
          from: args.from,
          to: args.to,
          content: args.content,
          type: args.type ?? "info",
          task_id: args.task_id ?? null,
        })
      );
      return {
        text: `Message #${msg.id} sent from "${msg.from}" to "${msg.to}" (${msg.type}).`,
      };
    },
  },
  {
    name: "read_team_messages",
    description:
      "Read messages addressed to an agent (plus ALL broadcasts), or all messages when agent_name is ALL. Supports unread-only filtering, since_id cursor, and automatic read tracking.",
    inputSchema: {
      type: "object",
      properties: {
        agent_name: { type: "string", description: "Agent ID to fetch messages for, or ALL" },
        unread_only: {
          type: "boolean",
          description: "Return only unread messages since this agent's last read cursor (default: false)",
        },
        since_id: {
          type: "number",
          description: "Return only messages with id > since_id",
        },
        limit: {
          type: "number",
          description: "Maximum number of most recent matching messages to return",
        },
        mark_as_read: {
          type: "boolean",
          description: "Advance this agent's read cursor (default: true for specific agents, false for ALL)",
        },
      },
      required: ["agent_name"],
    },
    schema: z.object({
      agent_name: z.string().min(1),
      unread_only: z.boolean().optional(),
      since_id: z.number().int().min(0).optional(),
      limit: z.number().int().positive().max(500).optional(),
      mark_as_read: z.boolean().optional(),
    }),
    handler(store, args) {
      const target = normalizeTarget(args.agent_name);
      const shouldMarkRead =
        args.mark_as_read !== undefined ? args.mark_as_read : target !== "ALL";

      const result = store.update((state) => {
        const cursor = target !== "ALL" ? Number(state.cursors[target]) || 0 : 0;
        let filtered = state.messages.filter((m) => isMessageForAgent(m, target));

        if (args.unread_only && target !== "ALL") {
          filtered = filtered.filter((m) => m.id > cursor);
        }
        if (args.since_id !== undefined) {
          filtered = filtered.filter((m) => m.id > args.since_id);
        }
        if (args.limit !== undefined && filtered.length > args.limit) {
          filtered = filtered.slice(-args.limit);
        }

        let newCursor = cursor;
        if (shouldMarkRead && target !== "ALL" && filtered.length > 0) {
          const maxReturnedId = filtered[filtered.length - 1].id;
          if (maxReturnedId > cursor) {
            state.cursors[target] = maxReturnedId;
            newCursor = maxReturnedId;
          }
        }

        return {
          agent_name: target,
          count: filtered.length,
          cursor: newCursor,
          messages: filtered,
        };
      });

      return {
        text: JSON.stringify(result, null, 2),
      };
    },
  },
  {
    name: "create_task",
    description:
      "Create a new task on the shared task board and assign it to an agent (with optional priority, dependencies, owned paths, and automatic notification).",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short task title" },
        assigned_to: { type: "string", description: "Agent ID responsible for executing the task" },
        details: { type: "string", description: "Description and acceptance criteria" },
        priority: {
          type: "string",
          enum: TASK_PRIORITIES,
          description: "Task priority (default: medium)",
        },
        dependencies: {
          type: "array",
          items: { type: "number" },
          description: "Optional list of task IDs that must finish first",
        },
        owned_paths: {
          type: "array",
          items: { type: "string" },
          description: "Files or directories scoped to this task",
        },
        created_by: {
          type: "string",
          description: "Creator agent ID (defaults to project leader_id or 'Lead')",
        },
        notify: {
          type: "boolean",
          description: "Send an instruction message to the assigned agent (default: true)",
        },
      },
      required: ["title", "assigned_to", "details"],
    },
    schema: z.object({
      title: z.string().min(1),
      assigned_to: z.string().min(1),
      details: z.string().min(1),
      priority: z.enum(TASK_PRIORITIES).optional(),
      dependencies: z.array(z.number().int().positive()).optional(),
      owned_paths: z.array(z.string()).optional(),
      created_by: z.string().min(1).optional(),
      notify: z.boolean().optional(),
    }),
    handler(store, args) {
      const result = store.update((state) => {
        const now = new Date().toISOString();
        const creator = normalizeId(args.created_by || state.project?.leader_id || "Lead");
        const assignee = normalizeId(args.assigned_to);
        state.counters.task += 1;
        const task = {
          id: state.counters.task,
          title: args.title.trim(),
          assigned_to: assignee,
          created_by: creator,
          details: args.details.trim(),
          priority: args.priority ?? "medium",
          status: "pending",
          dependencies: args.dependencies ?? [],
          owned_paths: args.owned_paths ?? [],
          notes: "",
          artifacts: [],
          created_at: now,
          updated_at: now,
        };
        state.tasks.push(task);

        let notification = null;
        if (args.notify !== false) {
          notification = appendMessage(state, {
            from: creator,
            to: assignee,
            type: "instruction",
            task_id: task.id,
            content: `New task #${task.id} [${task.priority}]: ${task.title}\n${task.details}`,
          });
        }
        return { task, notification };
      });

      const msgNote = result.notification
        ? ` and notified "${result.task.assigned_to}" (message #${result.notification.id})`
        : "";
      return {
        text: `Created task #${result.task.id}: "${result.task.title}" assigned to "${result.task.assigned_to}"${msgNote}.\n${JSON.stringify(result.task, null, 2)}`,
      };
    },
  },
  {
    name: "list_tasks",
    description:
      "List tasks from the shared task board, with optional filtering by assigned_to, status, or priority.",
    inputSchema: {
      type: "object",
      properties: {
        assigned_to: { type: "string", description: "Filter by assigned agent ID" },
        status: {
          type: "string",
          enum: TASK_STATUSES,
          description: "Filter by task status",
        },
        priority: {
          type: "string",
          enum: TASK_PRIORITIES,
          description: "Filter by task priority",
        },
        include_done: {
          type: "boolean",
          description: "Include done and cancelled tasks (default: true)",
        },
      },
    },
    schema: z.object({
      assigned_to: z.string().min(1).optional(),
      status: z.enum(TASK_STATUSES).optional(),
      priority: z.enum(TASK_PRIORITIES).optional(),
      include_done: z.boolean().optional(),
    }),
    handler(store, args) {
      const state = store.read();
      let tasks = state.tasks;

      if (args.assigned_to) {
        const target = normalizeId(args.assigned_to);
        tasks = tasks.filter((t) => t.assigned_to === target);
      }
      if (args.status) {
        tasks = tasks.filter((t) => t.status === args.status);
      }
      if (args.priority) {
        tasks = tasks.filter((t) => t.priority === args.priority);
      }
      if (args.include_done === false) {
        tasks = tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
      }

      return {
        text: JSON.stringify({ count: tasks.length, tasks }, null, 2),
      };
    },
  },
  {
    name: "update_task_status",
    description:
      "Update an existing task's status, notes, modified file artifacts, or reassignment. Optionally notifies the leader.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "number", description: "Task ID" },
        status: {
          type: "string",
          enum: TASK_STATUSES,
          description: "New task status",
        },
        notes: { type: "string", description: "Implementation notes, results, or blocker details" },
        artifacts: {
          type: "array",
          items: { type: "string" },
          description: "List of created or modified file paths",
        },
        assigned_to: {
          type: "string",
          description: "Optional new assignee agent ID if reassigning the task",
        },
        updated_by: {
          type: "string",
          description: "Agent ID making the update",
        },
        notify_leader: {
          type: "boolean",
          description: "Automatically send a status_update message to the leader (default: false)",
        },
      },
      required: ["task_id", "status"],
    },
    schema: z.object({
      task_id: z.number().int().positive(),
      status: z.enum(TASK_STATUSES),
      notes: z.string().optional(),
      artifacts: z.array(z.string()).optional(),
      assigned_to: z.string().min(1).optional(),
      updated_by: z.string().min(1).optional(),
      notify_leader: z.boolean().optional(),
    }),
    handler(store, args) {
      const result = store.update((state) => {
        const task = state.tasks.find((t) => t.id === args.task_id);
        if (!task) {
          return { notFound: true };
        }
        task.status = args.status;
        if (args.notes !== undefined) task.notes = args.notes;
        if (args.artifacts !== undefined) task.artifacts = args.artifacts;
        if (args.assigned_to !== undefined) task.assigned_to = normalizeId(args.assigned_to);
        task.updated_at = new Date().toISOString();

        let notification = null;
        if (args.notify_leader) {
          const leaderId = state.project?.leader_id || "Lead";
          const sender = normalizeId(args.updated_by || task.assigned_to);
          const artifactsText =
            task.artifacts.length > 0 ? `\nArtifacts: ${task.artifacts.join(", ")}` : "";
          const notesText = task.notes ? `\nNotes: ${task.notes}` : "";
          notification = appendMessage(state, {
            from: sender,
            to: leaderId,
            type: task.status === "review" ? "review_request" : task.status === "blocked" ? "blocker" : "status_update",
            task_id: task.id,
            content: `Task #${task.id} ("${task.title}") updated to "${task.status}".${notesText}${artifactsText}`,
          });
        }

        return { task, notification };
      });

      if (result.notFound) {
        return {
          isError: true,
          text: `Task #${args.task_id} not found.`,
        };
      }

      const msgNote = result.notification
        ? ` (leader notified via message #${result.notification.id})`
        : "";
      return {
        text: `Updated task #${result.task.id} to "${result.task.status}"${msgNote}.\n${JSON.stringify(result.task, null, 2)}`,
      };
    },
  },
  {
    name: "reset_workspace",
    description:
      "Clear all project brief, agents, tasks, messages, and read cursors to start a fresh project. Requires confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        confirm: {
          type: "boolean",
          description: "Must be true to confirm resetting all team state",
        },
      },
      required: ["confirm"],
    },
    schema: z.object({
      confirm: z.boolean(),
    }),
    handler(store, args) {
      if (!args.confirm) {
        return {
          isError: true,
          text: "Reset aborted: pass confirm=true to clear the team state.",
        };
      }
      store.reset();
      return {
        text: `Team state reset cleanly (${store.stateFile}).`,
      };
    },
  },
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

export function listTools() {
  return TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
}

export function executeTool(store, name, rawArgs) {
  const tool = TOOL_MAP.get(name);
  if (!tool) {
    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  }

  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return {
      isError: true,
      content: [{ type: "text", text: `Invalid arguments for "${name}": ${issues}` }],
    };
  }

  try {
    const out = tool.handler(store, parsed.data);
    return {
      isError: Boolean(out.isError),
      content: [{ type: "text", text: out.text }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: `Tool "${name}" failed: ${err.message}` }],
    };
  }
}
