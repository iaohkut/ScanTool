import { z } from "zod";
import { translator } from "./messages.js";
import { clearEngagement, markerPath, readEngagement, writeEngagement } from "./engagement.js";

const TARGET_KINDS = ["exact_domain", "fuzzy_domain", "exact_ip", "fuzzy_ip", "cidr", "exact_url", "fuzzy_url"];
const ASSET_TYPES = ["root_domain", "subdomain", "ip", "service", "endpoint"];
const IDLE_STATUSES = ["done", "failed", "timeout"];
// ScanTool skill directories and the files inside them, relative and without traversal.
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKILL_FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*){0,7}$/;

function validationError(language, t) {
  const english = z.locales.en().localeError;
  return issue => {
    // Preserve Zod's installed English wording without changing global settings.
    if (language === "en") return english(issue);
    switch (issue.code) {
      case "invalid_type": {
        const received = issue.input === null ? "null" : Array.isArray(issue.input) ? "array"
          : typeof issue.input === "number" && Number.isNaN(issue.input) ? "NaN" : typeof issue.input;
        return t("validation.invalid_type", { expected: issue.expected, received });
      }
      case "invalid_value":
        return t("validation.invalid_value", { values: issue.values.map(value => JSON.stringify(value)).join("|") });
      case "too_small":
      case "too_big": {
        const minimum = issue.code === "too_small";
        const length = issue.origin === "string" || issue.origin === "array";
        return t("validation." + issue.code + (length ? "_length" : ""), {
          type: issue.origin, comparison: (minimum ? ">" : "<") + (issue.inclusive ? "=" : ""),
          bound: minimum ? issue.minimum : issue.maximum,
          unit: length ? t(issue.origin === "string" ? "validation.unit.characters" : "validation.unit.items") : "",
        });
      }
      case "invalid_format":
        return t("validation.invalid_format", { pattern: issue.pattern });
      case "unrecognized_keys":
        return t(issue.keys.length === 1 ? "validation.unrecognized_key" : "validation.unrecognized_keys",
          { keys: issue.keys.map(key => JSON.stringify(key)).join(", ") });
      default:
        return t("validation.invalid_input");
    }
  };
}


const outputSchema = z.object({ data: z.unknown() });

export function createTools(client) {
  const t = translator(client.config.language);
  const error = validationError(client.config.language || "en", t);
  const id = z.string({ error }).regex(/^[1-9][0-9]*$/, { error }).max(19, { error }).describe(t("schema.id.description"));
  const page = z.number({ error }).int({ error }).min(1, { error }).max(100000, { error }).default(1);
  const limit = z.number({ error }).int({ error }).min(1, { error }).max(100, { error }).default(20);
  function tool(name, title, description, shape, readOnly, run) {
    return { name: `scantool_${name}`, title, description,
      schema: z.strictObject(shape, { error }), outputSchema, run,
      annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly,
        idempotentHint: readOnly || name === "control_task", openWorldHint: true } };
  }
  const read = (path, query, signal) => client.request(path, { query, signal });
  const tools = [
    tool("health", t("tools.health.title"), t("tools.health.description"), {}, true,
      async (_, signal) => {
        const result = await client.request("/api/health", { auth: false, signal });
        // Lets Claude tell a missing password or disabled writes apart before it calls a tool that needs them.
        const adapter = { credentials: Boolean(client.config.token || client.config.password), writes_enabled: client.config.allowWrites };
        return result && typeof result === "object" && !Array.isArray(result) ? { ...result, adapter } : { status: result, adapter };
      }),
    tool("list_tasks", t("tools.list_tasks.title"), t("tools.list_tasks.description"), { page, limit }, true,
      async (args, signal) => {
        const result = await read("/api/tasks", {}, signal);
        if (!Array.isArray(result.tasks)) throw new Error(t("response.task_list"));
        return { tasks: result.tasks.slice((args.page - 1) * args.limit, args.page * args.limit),
          total: result.tasks.length, page: args.page, page_size: args.limit, active: result.active };
      }),
    tool("get_task", t("tools.get_task.title"), t("tools.get_task.description"), { task_id: id }, true,
      (args, signal) => read(`/api/tasks/${args.task_id}`, {}, signal)),
    tool("get_coverage", t("tools.get_coverage.title"), t("tools.get_coverage.description"), { task_id: id }, true,
      (args, signal) => read(`/api/tasks/${args.task_id}/coverage`, {}, signal)),
    tool("list_findings", t("tools.list_findings.title"), t("tools.list_findings.description"), {
      task_id: id.optional(), page, limit,
      severity: z.enum(["critical", "high", "medium", "low", "info"], { error }).optional(),
      status: z.enum(["pending", "in_progress", "confirmed", "resolved", "fixed", "false_positive", "ignored", "duplicate", "risk_accepted"], { error }).optional(),
      q: z.string({ error }).max(500, { error }).optional(),
    }, true, (args, signal) => read("/api/exploration/findings", args, signal)),
    tool("get_finding", t("tools.get_finding.title"), t("tools.get_finding.description"), { finding_id: id }, true,
      (args, signal) => read(`/api/exploration/findings/${args.finding_id}`, {}, signal)),
    tool("get_report", t("tools.get_report.title"), t("tools.get_report.description"), { task_id: id }, true,
      async (args, signal) => ({ task_id: args.task_id,
        markdown: await client.request("/api/report", { query: { task: args.task_id }, signal, responseType: "text" }) })),
    tool("list_skills", t("tools.list_skills.title"), t("tools.list_skills.description"), {}, true, async (_, signal) => {
      const result = await read("/api/skills", {}, signal);
      return { skills: (result.skills || []).map(skill => ({ name: skill.name, description: skill.description || "", files: skill.files || [] })) };
    }),
    tool("read_skill", t("tools.read_skill.title"), t("tools.read_skill.description"), {
      name: z.string({ error }).regex(SKILL_NAME, { error }),
      file: z.string({ error }).regex(SKILL_FILE, { error }).refine(file => !file.split("/").includes(".."), { error }).default("SKILL.md"),
    }, true, (args, signal) => read(
      `/api/skills/${encodeURIComponent(args.name)}/files/${args.file.split("/").map(encodeURIComponent).join("/")}`, {}, signal)),
  ];
  if (client.config.allowWrites) {
    tools.push(
      tool("create_task", t("tools.create_task.title"), t("tools.create_task.description"), {
        name: z.string({ error }).max(200, { error }).optional(), description: z.string({ error }).trim().min(1, { error }).max(10000, { error }),
        goal: z.string({ error }).trim().min(1, { error }).max(10000, { error }), timeout_seconds: z.number({ error }).int({ error }).min(1, { error }).max(86400, { error }).default(600),
        company_ids: z.array(z.number({ error }).int({ error }).positive({ error }).max(Number.MAX_SAFE_INTEGER, { error }), { error }).max(32, { error }).optional(),
        start: z.boolean({ error }).default(true).describe(t("schema.start.description")),
        allow_targets: z.array(z.strictObject({
          kind: z.enum(TARGET_KINDS, { error }), pattern: z.string({ error }).trim().min(1, { error }).max(500, { error }),
        }, { error }), { error }).max(64, { error }).optional().describe(t("schema.allow_targets.description")),
      }, false, (args, signal) => {
        const { start, allow_targets: allowTargets, ...body } = args;
        // Without these options the request body is unchanged from earlier adapter versions.
        if (!start) body.start = false;
        if (allowTargets?.length) {
          body.intercept_rules = allowTargets.map(target => ({ enabled: true, action: "allow", kind: target.kind, pattern: target.pattern, note: "Claude Code" }));
        }
        return client.request("/api/tasks", { method: "POST", body, signal });
      }),
      tool("control_task", t("tools.control_task.title"), t("tools.control_task.description"), {
        task_id: id, action: z.enum(["pause", "resume"], { error }),
      }, false, (args, signal) => client.request(`/api/tasks/${args.task_id}/control`, {
        method: "POST", body: { action: args.action }, signal,
      })),
      tool("record_finding", t("tools.record_finding.title"), t("tools.record_finding.description"), {
        task_id: id, vulnclass: z.string({ error }).trim().min(1, { error }).max(200, { error }),
        name: z.string({ error }).max(200, { error }).optional(),
        severity: z.enum(["critical", "high", "medium", "low"], { error }),
        summary: z.string({ error }).trim().min(1, { error }).max(4000, { error }),
        evidence: z.string({ error }).max(100000, { error }).optional(),
        asset_ids: z.array(z.number({ error }).int({ error }).positive({ error }).max(Number.MAX_SAFE_INTEGER, { error }), { error }).max(200, { error }).optional(),
      }, false, (args, signal) => {
        const { task_id: taskID, ...body } = args;
        return client.request(`/api/tasks/${taskID}/findings`, { method: "POST", body, signal });
      }),
      tool("record_assets", t("tools.record_assets.title"), t("tools.record_assets.description"), {
        task_id: id,
        assets: z.array(z.strictObject({
          type: z.enum(ASSET_TYPES, { error }),
          domain: z.string({ error }).trim().min(1, { error }).max(253, { error }).optional(),
          ip: z.string({ error }).trim().min(1, { error }).max(64, { error }).optional(),
          url: z.string({ error }).trim().min(1, { error }).max(2048, { error }).optional(),
          port: z.number({ error }).int({ error }).min(1, { error }).max(65535, { error }).optional(),
          service_name: z.string({ error }).max(64, { error }).optional(),
          method: z.string({ error }).max(16, { error }).optional(),
          open_ports: z.array(z.strictObject({
            port: z.number({ error }).int({ error }).min(1, { error }).max(65535, { error }),
            service: z.string({ error }).max(64, { error }).optional(),
          }, { error }), { error }).max(200, { error }).optional(),
          technologies: z.array(z.string({ error }).max(100, { error }), { error }).max(50, { error }).optional(),
          page_title: z.string({ error }).max(500, { error }).optional(),
          status_code: z.number({ error }).int({ error }).min(100, { error }).max(599, { error }).optional(),
        }, { error }), { error }).min(1, { error }).max(100, { error }),
      }, false, (args, signal) => client.request(`/api/tasks/${args.task_id}/agent-assets`, {
        method: "POST", body: { assets: args.assets }, signal,
      })),
    );
  }
  if (client.config.projectDir) {
    const projectDir = client.config.projectDir;
    if (client.config.allowWrites) {
      tools.push(tool("engage", t("tools.engage.title"), t("tools.engage.description"), { task_id: id }, false,
        async (args, signal) => {
          const task = await read(`/api/tasks/${args.task_id}`, {}, signal);
          if (!task.paused && !IDLE_STATUSES.includes(task.status)) throw new Error(t("engagement.task_running", { id: args.task_id }));
          const listed = await read(`/api/tasks/${args.task_id}/intercept-rules`, {}, signal);
          const allowRules = (listed.rules || []).filter(rule => rule.enabled && rule.action === "allow");
          if (!allowRules.length) throw new Error(t("engagement.no_allow_rule", { id: args.task_id }));
          writeEngagement(projectDir, { task_id: args.task_id, origin: client.config.baseURL.origin, engaged_at: new Date().toISOString() });
          return { engaged: true, task_id: args.task_id, marker: markerPath(projectDir),
            allow_rules: allowRules.map(rule => ({ kind: rule.kind, pattern: rule.pattern })) };
        }));
    }
    tools.push(
      tool("disengage", t("tools.disengage.title"), t("tools.disengage.description"), {}, false, async () => {
        // A damaged marker is removed too; disengage is the way out of it.
        let previous = null;
        try { previous = readEngagement(projectDir); } catch { /* remove it anyway */ }
        clearEngagement(projectDir);
        return { engaged: false, previous_task_id: previous?.task_id ?? null };
      }),
      tool("engagement_status", t("tools.engagement_status.title"), t("tools.engagement_status.description"), {}, true,
        async () => {
          const engagement = readEngagement(projectDir);
          return engagement ? { engaged: true, ...engagement } : { engaged: false };
        }),
    );
  }
  return tools;
}

export async function executeTool(tool, args, signal) {
  const params = tool.schema.parse(args);
  const data = await tool.run(params, signal);
  return { content: [{ type: "text", text: JSON.stringify({ data }) }], structuredContent: { data } };
}
