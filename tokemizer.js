import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const server = fileURLToPath(new URL("./dist/mcp.mjs", import.meta.url));
const capabilities = ["mcp", "commands"];

function skill(name) {
  const raw = readFileSync(new URL(`./skills/${name}/SKILL.md`, import.meta.url), "utf8");
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
}

export default {
  name: "tokemizer",
  manifest: { capabilities },
  setup(api, ctx) {
    const root = ctx?.workspaceInfo?.rootPath;
    const env = {};
    // The standalone Cline executable runs JavaScript in Bun mode.
    if (process.versions.bun) env.BUN_BE_BUN = "1";
    const workspaceRoot = typeof root === "string" && isAbsolute(root) ? root : null;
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
