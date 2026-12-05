# MCP Team Hub (Dynamic Multi-Agent Orchestrator)

سيرفر MCP محلي لربط عدة وكلاء AI مستقلين (مثل **Antigravity**، **OpenCode**، **Kilo** أو أي عميل MCP) داخل غرفة عمليات مشتركة، مع **تعيين أدوار ديناميكي بالكامل** يقرره القائد (`Lead`) بناءً على المشروع والوكلاء المتاحين.

---

## المزايا الرئيسية (الإصدار المحسّن v2)
- **أدوار ديناميكية 100%**: لا توجد أدوار ثابتة (`Dev` / `Marketing`). تعطِي القائد فكرة المشروع وقائمة الوكلاء المتاحين، وهو يبتكر الأدوار الأنسب (`assign_role`) ويعيّن لكل وكيل مسؤولياته ومسارات ملفاته (`owned_paths`) ومهامه.
- **آمن ضد التزامن (Concurrency-Safe)**: قفل ملفات بين العمليات (`O_CREAT | O_EXCL` + استعادة تلقائية للأقفال العالقة) وكتابة ذرية (`tmp + fsync + rename`) تمنع تلف `team_state.json` عند كتابة عدة وكلاء في نفس اللحظة.
- **التحقق من المدخلات بـ `zod`**: يعيد أخطاء واضحة (`isError: true`) دون إسقاط السيرفر.
- **تتبع الرسائل المقروءة (`unread_only` & `since_id`)**: كل وكيل له مؤشر قراءة مستقل (`cursor`) فلا يقرأ الرسائل القديمة مراراً.
- **متوافق عكسياً** مع ملفات `team_state.json` القديمة (v1).

---

## الأدوات المتوفرة في السيرفر (12 أداة)

| الفئة | الأداة | الوظيفة |
|---|---|---|
| المشروع | `set_project_brief` | تعريف اسم المشروع، هدفه، مساره، وقواعد منع التضارب |
| الفريق والأدوار | `register_agent` | تسجيل وكيل متاح (ذاتياً أو عبر القائد) مع قدراته وأداته |
| الفريق والأدوار | `assign_role` | تعيين/تحديث دور ديناميكي لوكيل مع `owned_paths` وتعليمات وإشعار تلقائي |
| الفريق والأدوار | `update_agent_status` | تحديث حالة الوكيل (`idle`, `working`, `waiting`, `blocked`, `done`) |
| الاستعلام | `get_my_brief` | يجلب للوكيل كل سياقه في استدعاء واحد (المشروع، دوره، مهامه، رسائله غير المقروءة، وزملاءه) |
| الاستعلام | `get_team_status` | لوحة تحكم شاملة للقائد (المشروع، كل الوكلاء، ملخص المهام، وآخر الرسائل) |
| المهام | `create_task` | إنشاء مهمة بأولوية واعتماديات ومسارات وإشعار تلقائي للوكيل |
| المهام | `list_tasks` | عرض المهام مع فلترة حسب الوكيل أو الحالة أو الأولوية |
| المهام | `update_task_status` | تحديث حالة المهمة، الملاحظات، قائمة الملفات المعدلة (`artifacts`)، وإشعار القائد |
| الرسائل | `send_team_message` | إرسال رسالة لوكيل محدد أو `ALL` مع تصنيف نوع الرسالة وربطها بمهمة |
| الرسائل | `read_team_messages` | قراءة الرسائل مع خيارات `unread_only` و `since_id` و `limit` و `mark_as_read` |
| الإدارة | `reset_workspace` | تصفير حالة الفريق لبدء مشروع جديد (`confirm: true`) |

---

## الإعداد والربط مع أدواتك

### 1. ملف إعدادات MCP
انسخ الإعداد من [mcp-config.example.json](./mcp-config.example.json) إلى ملف إعدادات MCP لكل أداة (مثل Antigravity أو OpenCode أو Kilo):

```json
{
  "mcpServers": {
    "team-hub": {
      "command": "node",
      "args": ["/home/shadow/mult-agent-/src/server.js"],
      "env": {
        "TEAM_HUB_STATE_FILE": "/home/shadow/mcp-team-hub/team_state.json"
      }
    }
  }
}
```

> **ملاحظة لعزل المشاريع:** يمكنك تمرير `--state /path/to/project/team_state.json` في `args` أو تغيير متغير البيئة `TEAM_HUB_STATE_FILE` (أو `TEAM_HUB_PROJECT`) لكل مشروع مستقل.

---

## التشغيل السريع

### الخيار أ: التشغيل عبر `Herdr` (موصى به لوكلاء AI)
`Herdr` يعرض حالة كل وكيل تلقائياً (`working` / `blocked` / `done` / `idle`) ويدعم تشغيل الوكلاء مباشرة داخل كل خانة:

```bash
# فتح 3 خانات جاهزة (Lead + agent-1 + agent-2)
./start-herdr.sh

# أو تشغيل وكلاء محددين تلقائياً بصيغة name:kind (مثل agy, pi, opencode, kilo):
./start-herdr.sh -s ai-team -d /path/to/project lead:agy worker-1:pi worker-2:opencode

# أو إنشاء الجلسة في الخلفية ثم الاتصال بها لاحقاً:
./start-herdr.sh --detach Lead agent-1 agent-2
herdr --session ai-team
```

> **تلميح:** لتفعيل تتبع الحالة المتقدم لأدواتك داخل Herdr، شغّل مرة واحدة:
> ```bash
> herdr integration install antigravity-cli
> herdr integration install pi
> ```

### الخيار ب: التشغيل عبر `tmux`
```bash
# الافتراضي: Lead + agent-1 + agent-2
./start-team.sh

# أو حدد أي عدد وأسماء للوكلاء ومسار المشروع:
./start-team.sh -s my-app -d /path/to/project Lead opencode kilo agent-3
```

### 2. توجيه القائد والأعضاء
- **القائد (`Lead`)**: استخدم القالب في [prompts/leader.md](./prompts/leader.md) واكتب وصف مشروعك وأسماء الوكلاء المتاحين.
- **كل عضو (`agent-1`, `agent-2`, ...)**: استخدم نفس القالب الموحّد في [prompts/worker.md](./prompts/worker.md) مع تغيير `AGENT_ID` فقط — وسيتكفل القائد بتوزيع الأدوار والمهام.

### 3. مراقبة الحالة والاختبارات
```bash
# عرض لوحة حالة الفريق في التيرمينال
npm run status

# تشغيل الاختبارات (بما فيها اختبار التزامن واختبار MCP الفعلي)
npm test
```

---

## التشغيل عبر المنصات

| النظام | الأمر | المتطلبات |
|--------|-------|-----------|
| Linux / macOS | `./start-team.sh` | `tmux` |
| Windows (PowerShell) | `./start-team.ps1` | `tmux` أو Windows Terminal (`wt`) |

### Windows (PowerShell)
```powershell
# الافتراضي: Lead + agent-1 + agent-2
./start-team.ps1

# أو حدد أي عدد وأسماء للوكلاء ومسار المشروع:
./start-team.ps1 -Session my-app -Dir C:\projects\my-app Lead opencode kilo agent-3
```

> macOS: install `tmux` via `brew install tmux` if not present.
> Windows: if neither `tmux` nor Windows Terminal is available, panes won't split. Install one from the [Microsoft Store](https://apps.microsoft.com/store/detail/windows-terminal/9N0DX20HK701).
