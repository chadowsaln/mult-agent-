import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
const DEFAULT_STALE_LOCK_MS = 15_000;

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

export function resolveStateFilePath(explicitPath) {
  if (explicitPath && explicitPath.trim()) {
    return path.resolve(explicitPath.trim());
  }
  if (process.env.TEAM_HUB_STATE_FILE && process.env.TEAM_HUB_STATE_FILE.trim()) {
    return path.resolve(process.env.TEAM_HUB_STATE_FILE.trim());
  }
  const baseDir = process.env.TEAM_HUB_DIR
    ? path.resolve(process.env.TEAM_HUB_DIR)
    : path.join(os.homedir(), "mcp-team-hub");
  const projectSlug = process.env.TEAM_HUB_PROJECT
    ? process.env.TEAM_HUB_PROJECT.replace(/[^a-zA-Z0-9._-]/g, "_")
    : "";
  const fileName = projectSlug ? `team_state_${projectSlug}.json` : "team_state.json";
  return path.join(baseDir, fileName);
}

export function createInitialState() {
  return {
    version: 2,
    updated_at: new Date().toISOString(),
    project: null,
    agents: {},
    tasks: [],
    messages: [],
    cursors: {},
    counters: {
      task: 0,
      message: 0,
    },
  };
}

function normalizeState(raw) {
  const base = createInitialState();
  if (!raw || typeof raw !== "object") {
    return base;
  }

  const tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const messages = Array.isArray(raw.messages) ? raw.messages : [];
  const maxTaskId = tasks.reduce((max, t) => Math.max(max, Number(t?.id) || 0), 0);
  const maxMsgId = messages.reduce((max, m) => Math.max(max, Number(m?.id) || 0), 0);

  return {
    version: 2,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : base.updated_at,
    project: raw.project && typeof raw.project === "object" ? raw.project : null,
    agents: raw.agents && typeof raw.agents === "object" && !Array.isArray(raw.agents) ? raw.agents : {},
    tasks,
    messages,
    cursors: raw.cursors && typeof raw.cursors === "object" && !Array.isArray(raw.cursors) ? raw.cursors : {},
    counters: {
      task: Math.max(Number(raw.counters?.task) || 0, maxTaskId),
      message: Math.max(Number(raw.counters?.message) || 0, maxMsgId),
    },
  };
}

export class TeamStateStore {
  constructor(stateFilePath, options = {}) {
    this.stateFile = resolveStateFilePath(stateFilePath);
    this.lockFile = `${this.stateFile}.lock`;
    this.lockTimeoutMs = options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
  }

  ensureDir() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
  }

  acquireLock() {
    this.ensureDir();
    const deadline = Date.now() + this.lockTimeoutMs;

    while (true) {
      try {
        const fd = fs.openSync(this.lockFile, "wx", 0o600);
        try {
          fs.writeFileSync(
            fd,
            JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
            "utf8"
          );
        } finally {
          fs.closeSync(fd);
        }
        return;
      } catch (err) {
        if (err.code !== "EEXIST") {
          throw err;
        }

        // Recover stale lock if owner crashed
        try {
          const stat = fs.statSync(this.lockFile);
          if (Date.now() - stat.mtimeMs > this.staleLockMs) {
            fs.unlinkSync(this.lockFile);
            continue;
          }
        } catch (statErr) {
          if (statErr.code === "ENOENT") {
            continue;
          }
        }

        if (Date.now() >= deadline) {
          throw new Error(
            `Timed out waiting for team state lock (${this.lockFile}) after ${this.lockTimeoutMs}ms`
          );
        }

        const jitter = 8 + Math.floor(Math.random() * 25);
        sleepSync(jitter);
      }
    }
  }

  releaseLock() {
    try {
      fs.unlinkSync(this.lockFile);
    } catch (err) {
      if (err.code !== "ENOENT") {
        throw err;
      }
    }
  }

  readUnlocked() {
    this.ensureDir();
    if (!fs.existsSync(this.stateFile)) {
      return createInitialState();
    }
    const content = fs.readFileSync(this.stateFile, "utf8");
    if (!content.trim()) {
      return createInitialState();
    }
    return normalizeState(JSON.parse(content));
  }

  writeUnlocked(state) {
    this.ensureDir();
    state.updated_at = new Date().toISOString();
    const payload = JSON.stringify(state, null, 2) + "\n";
    const tmpFile = `${this.stateFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;

    const fd = fs.openSync(tmpFile, "wx", 0o600);
    try {
      fs.writeFileSync(fd, payload, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    fs.renameSync(tmpFile, this.stateFile);
  }

  /**
   * Read-only snapshot under lock to avoid reading partial state or racing with resets.
   */
  read() {
    this.acquireLock();
    try {
      return this.readUnlocked();
    } finally {
      this.releaseLock();
    }
  }

  /**
   * Atomic read-modify-write transaction protected by cross-process lock + atomic rename.
   */
  update(mutator) {
    this.acquireLock();
    try {
      const state = this.readUnlocked();
      const result = mutator(state);
      this.writeUnlocked(state);
      return result;
    } finally {
      this.releaseLock();
    }
  }

  reset() {
    return this.update((state) => {
      const fresh = createInitialState();
      Object.assign(state, fresh);
      return fresh;
    });
  }
}
