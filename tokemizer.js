import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { dispatchNodeHook } from "./dist/hook.mjs";

const server = fileURLToPath(new URL("./dist/mcp.mjs", import.meta.url));
const capabilities = ["mcp", "commands", "hooks"];
let hookRoot;

function skill(name) {
  const raw = readFileSync(new URL(`./skills/${name}/SKILL.md`, import.meta.url), "utf8");
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

export default {
  name: "tokemizer",
  manifest: { capabilities },
  hooks: {
    async afterTool({ toolCall, result, snapshot }) {
      const workspaceRoot = hookRoot;
      const { toolName, toolCallId } = toolCall;
      if (!workspaceRoot || !["run_commands", "read_files"].includes(toolName) ||
          result.isError || !Array.isArray(result.output)) return;
      const output = [...result.output];
      const deadlineAt = Date.now() + 2500;
      let changed = false;
      for (const [index, row] of output.entries()) {
        if (Date.now() >= deadlineAt) break;
        if (row?.success !== true || row.error || typeof row.result !== "string") continue;
        // Cline appends :start-end to ranged queries. Never turn one into a full read.
        const path = toolName === "read_files" ? row.query : undefined;
        if (path && /:\d+-(?:\d+|EOF)$/.test(path)) continue;
        const raw = Buffer.from(JSON.stringify({
          hookEventName: "afterTool", tool_name: toolName, path, result: row.result,
          sessionId: snapshot.conversationId, toolCallId: toolCallId && toolCallId + ":" + index,
        }));
        const { text } = await dispatchNodeHook("cline", raw, {
          workspaceRoot, deadlineAt, origin: process.env.TOKEMIZER_AGENT_ORIGIN,
        });
        if (typeof text === "string") {
          output[index] = { ...row, result: text };
          changed = true;
        }
      }
      if (changed) return { result: { ...result, output } };
    },
  },
  setup(api, ctx) {
    const root = ctx?.workspaceInfo?.rootPath;
    const env = {};
    // The standalone Cline executable runs JavaScript in Bun mode.
    if (process.versions.bun) env.BUN_BE_BUN = "1";
    const workspaceRoot = typeof root === "string" && isAbsolute(root) ? root : null;
    // afterTool has no setup session ID. A shared instance cannot attribute output across roots.
    hookRoot = hookRoot === undefined || hookRoot === workspaceRoot ? workspaceRoot : null;
    if (workspaceRoot) env.TOKEMIZER_WORKSPACE_ROOT = workspaceRoot;
    api.registerMcpServer({
      name: "tokemizer",
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [server, "cline"],
        env,
      },
    });
    for (const [name, description, instructions] of [
      ["tokemizer", "Prepare and recover workspace context with Tokemizer.", skill("tokemizer")],
      ["tokemizer-paste", "Open the Paste card if Cline supports it.", skill("tokemizer-paste")],
      ["tokemizer-login", "Sign in to Tokemizer.", 'Call the Tokemizer tool with action "sign_in".'],
      ["tokemizer-status", "Check Tokemizer status.", 'Call the Tokemizer tool with action "status".'],
    ]) {
      api.registerCommand({ name, description,
        handler: input => ({ submitPrompt: [instructions, input].filter(Boolean).join("\n\n") }) });
    }
  },
};
