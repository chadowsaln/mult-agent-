# خطة ربط وتشغيل فريق وكلاء AI متكامل عبر بروتوكول MCP

## 1. النظرة العامة والمعمارية (Architecture)
تعتمد هذه الخطة على تشغيل عدة أدوات برمجية مستقلة في التيرمينال (مثل **Antigravity**، **OpenCode**، **Kilo**) وربطها جميعاً بـ **سيرفر MCP محلي واحد** يعمل كغرفة عمليات مركزية (Shared Message Bus & Task Board).

```text
+-------------------+      +-------------------+      +-------------------+
|   Terminal 1      |      |   Terminal 2      |      |   Terminal 3      |
|   Antigravity     |      |   OpenCode        |      |   Kilo            |
|  (Role: Lead)     |      |  (Role: Dev)      |      |  (Role: Marketing)|
+---------+---------+      +---------+---------+      +---------+---------+
          |                          |                          |
          +--------------------------+--------------------------+
                                     | (MCP Stdio)
                                     v
                    +---------------------------------+
                    |   Local Team MCP Server         |
                    |   (Node.js + JSON State)        |
                    +---------------------------------+
```

---

## 2. المتطلبات وتجهيز البيئة
* **Node.js** (الإصدار 18 أو أحدث).
* **tmux** (لتقسيم شاشة التيرمينال ومراقبة جميع الوكلاء في نافذة واحدة).
* **Git Worktrees** (اختياري لكنه ضروري إذا كان هناك أكثر من مبرمج يعدل الكود في نفس الوقت لمنع تضارب الملفات).

### خطوات إنشاء مجلد السيرفر وتثبيت الحزم:
```bash
mkdir -p ~/mcp-team-hub && cd ~/mcp-team-hub
npm init -y
npm pkg set type="module"
npm install @modelcontextprotocol/sdk zod
```

---

## 3. الكود الكامل لسيرفر MCP المشترك (`server.js`)
احفظ الكود التالي في المسار `~/mcp-team-hub/server.js`. يوفر هذا السيرفر 4 أدوات أساسية لأي وكيل يتصل به: إرسال رسالة، قراءة الرسائل، إضافة مهمة، وتحديث حالة المهمة.

```javascript
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import fs from "fs";
import path from "path";

// ملف تخزين الحالة المشتركة بين جميع الوكلاء
const STATE_FILE = path.join(process.env.HOME || ".", "mcp-team-hub", "team_state.json");

function loadState() {
  if (!fs.existsSync(STATE_FILE)) {
    const initialState = { messages: [], tasks: [] };
    fs.writeFileSync(STATE_FILE, JSON.stringify(initialState, null, 2));
    return initialState;
  }
  return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

const server = new Server(
  { name: "team-orchestrator-mcp", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

// تعريف الأدوات المتاحة للوكلاء
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "send_team_message",
        description: "إرسال رسالة أو تكليف أو رد إلى وكيل آخر في الفريق",
        inputSchema: {
          type: "object",
          properties: {
            from: { type: "string", description: "اسم الوكيل المرسل (مثل: Lead, Dev, Marketing)" },
            to: { type: "string", description: "اسم الوكيل المستلم أو ALL للجميع" },
            content: { type: "string", description: "محتوى الرسالة أو التفاصيل التقنية" }
          },
          required: ["from", "to", "content"]
        }
      },
      {
        name: "read_team_messages",
        description: "قراءة الرسائل الواردة للوكيل أو جميع رسائل الفريق",
        inputSchema: {
          type: "object",
          properties: {
            agent_name: { type: "string", description: "اسم الوكيل لجلب رسائله (أو ALL)" }
          },
          required: ["agent_name"]
        }
      },
      {
        name: "create_task",
        description: "إنشاء مهمة جديدة في لوحة المهام المشتركة",
        inputSchema: {
          type: "object",
          properties: {
            title: { type: "string", description: "عنوان المهمة" },
            assigned_to: { type: "string", description: "الوكيل المسؤول عن التنفيذ" },
            details: { type: "string", description: "وصف ومعايير القبول" }
          },
          required: ["title", "assigned_to", "details"]
        }
      },
      {
        name: "update_task_status",
        description: "تحديث حالة مهمة موجودة",
        inputSchema: {
          type: "object",
          properties: {
            task_id: { type: "number", description: "رقم المهمة" },
            status: { type: "string", enum: ["pending", "in_progress", "review", "done"] },
            notes: { type: "string", description: "ملاحظات التنفيذ أو مسار الملفات المعدلة" }
          },
          required: ["task_id", "status"]
        }
      }
    ]
  };
});

// تنفيذ الأدوات
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const state = loadState();

  if (name === "send_team_message") {
    const msg = {
      id: state.messages.length + 1,
      timestamp: new Date().toISOString(),
      from: args.from,
      to: args.to,
      content: args.content
    };
    state.messages.push(msg);
    saveState(state);
    return { content: [{ type: "text", text: `تم إرسال الرسالة بنجاح (ID: ${msg.id})` }] };
  }

  if (name === "read_team_messages") {
    const filtered = args.agent_name === "ALL"
      ? state.messages
      : state.messages.filter(m => m.to === args.agent_name || m.to === "ALL");
    return { content: [{ type: "text", text: JSON.stringify(filtered, null, 2) }] };
  }

  if (name === "create_task") {
    const task = {
      id: state.tasks.length + 1,
      title: args.title,
      assigned_to: args.assigned_to,
      details: args.details,
      status: "pending",
      notes: ""
    };
    state.tasks.push(task);
    saveState(state);
    return { content: [{ type: "text", text: `تم إنشاء المهمة #${task.id}: ${task.title}` }] };
  }

  if (name === "update_task_status") {
    const task = state.tasks.find(t => t.id === args.task_id);
    if (!task) return { content: [{ type: "text", text: "المهمة غير موجودة" }] };
    task.status = args.status;
    if (args.notes) task.notes = args.notes;
    saveState(state);
    return { content: [{ type: "text", text: `تم تحديث المهمة #${task.id} إلى ${args.status}` }] };
  }

  throw new Error(`أداة غير معروفة: ${name}`);
});

const transport = new StdioServerTransport();
await server.connect(transport);
```

---

## 4. ربط السيرفر مع الأدوات (MCP Configuration)
أضف هذا الإعداد في ملف إعدادات MCP الخاص بكل أداة (مثل `opencode.json` لـ OpenCode أو إعدادات MCP في Kilo و Antigravity):

```json
{
  "mcpServers": {
    "team-hub": {
      "command": "node",
      "args": ["/home/YOUR_USERNAME/mcp-team-hub/server.js"]
    }
  }
}
```
*(استبدل `YOUR_USERNAME` باسم المستخدم الخاص بك على النظام)*.

---

## 5. أوامر التوجيه وتوزيع الأدوار (System Prompts)

### أولاً: الوكيل الأول — قائد الفريق (`Antigravity` - Role: `Lead`)
```text
أنت قائد الفريق التقني (Tech Lead) واسمك في النظام "Lead".
لديك أدوات MCP للتواصل مع فريقك: "Dev" (المبرمج) و "Marketing" (التسويق).
مهمتك:
1. تحليل فكرة المشروع وتقسيمها إلى مهام برمجية وتسويقية واضحة باستخدام أداة `create_task`.
2. إرسال التعليمات لكل عضو عبر `send_team_message`.
3. فحص الرسائل الواردة إليك دورياً عبر `read_team_messages` لمراجعة عمل الفريق وتوجيههم للخطوة التالية.
لا تكتب الكود بنفسك إلا للضرورة القصوى؛ ركز على التخطيط والمراجعة والتنسيق.
```

### ثانياً: الوكيل الثاني — المبرمج (`OpenCode` - Role: `Dev`)
```text
أنت مهندس البرمجيات (Developer) واسمك في النظام "Dev".
مهمتك:
1. افحص رسائلك الواردة عبر `read_team_messages(agent_name="Dev")`.
2. نفذ المهام البرمجية المطلوبة منك داخل مجلد المشروع بدقة ونظافة.
3. بعد الانتهاء من كل مهمة، حدث حالتها عبر `update_task_status` وأبلغ "Lead" بالتفاصيل عبر `send_team_message`.
```

### ثالثاً: الوكيل الثالث — التسويق والمنتج (`Kilo` - Role: `Marketing`)
```text
أنت مسؤول التسويق وتجربة المنتج (Marketing & Growth) واسمك في النظام "Marketing".
مهمتك:
1. افحص رسائلك الواردة عبر `read_team_messages(agent_name="Marketing")`.
2. بناءً على تفاصيل المشروع التي يرسلها "Lead"، قم بكتابة ملفات `README.md` احترافية، نصوص الهبوط (Landing Page Copy)، خطة الإطلاق، وتوصيات تحسين تجربة المستخدم.
3. أرسل مخرجاتك وملفاتك إلى "Lead" عبر `send_team_message`.
```

---

## 6. سكربت التشغيل السريع في نافذة واحدة (`start-team.sh`)
احفظ هذا السكربت لتشغيل الوكلاء الثلاثة في شاشة مقسمة تلقائياً عبر `tmux`:

```bash
#!/bin/bash
SESSION="ai-team"

tmux new-session -d -s $SESSION -n "Workspace"

# تقسيم الشاشة إلى 3 خانات
tmux split-window -h -t $SESSION:0
tmux split-window -v -t $SESSION:0.1

# الخانة 0 (اليسار): القائد
tmux send-keys -t $SESSION:0.0 "echo '=== LEAD AGENT (Antigravity) ==='" C-m

# الخانة 1 (أعلى اليمين): المبرمج
tmux send-keys -t $SESSION:0.1 "echo '=== DEV AGENT (OpenCode) ==='" C-m

# الخانة 2 (أسفل اليمين): التسويق
tmux send-keys -t $SESSION:0.2 "echo '=== MARKETING AGENT (Kilo) ==='" C-m

tmux attach-session -t $SESSION
```
*(أعطه صلاحية التنفيذ عبر `chmod +x start-team.sh` ثم شغله بـ `./start-team.sh`)*

---

## 7. قواعد منع التضارب (Best Practices)
1. **عزل المسارات:** اجعل وكيل `Dev` يعمل داخل مجلد `src/` ووكيل `Marketing` يعمل داخل مجلد `docs/` أو `marketing/` حتى لا يعدلا نفس الملف في نفس اللحظة.
2. **إذا أضفت مبرمجاً ثانياً (`Dev2`):** أنشئ له نسخة معزولة عبر الأمر:
   ```bash
   git worktree add ../project-dev2 -b feat/dev2-tasks
   ```
3. **تنظيف الجلسة:** لبدء مشروع جديد من الصفر، احذف ملف `~/mcp-team-hub/team_state.json` وسيعيد السيرفر إنشاءه تلقائياً.