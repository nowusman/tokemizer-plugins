# Tokemizer for agents

Find Tokemizer in the [Claude Directory](https://claude.ai/directory) when the listing is available. To use this ZIP, open Customize → Plugins → Add → Upload plugin in an eligible account. Open the plugin’s Connectors tab and connect Tokemizer. The bundle includes the Tokemizer context, setup, and Paste skills.

In Claude Chat, type `/` and choose `tokemizer-paste` when the card is enabled. With a connector-only install, ask **Open Tokemizer Paste** in the conversation. Paste into the card with Ctrl+V or Command+V.

The directory version also includes a Claude Code mod. In Code, run `/tokemizer login` and `/tokemizer on`. Use the Claude Code marketplace source for sessions that do not sync plugins from Claude.ai.

### What the Claude Code mod accesses

- After sign-in and workspace approval, the mod prepares eligible Bash output and whole-file reads. `/tokemizer on all` also enables eligible SDK prompts, project skills, and file mentions. The hook sees the individual item from the current event. Paste prepares text you submit in its panel. If you enable automatic Paste, it also prepares eligible text pasted in the composer. Workspace file checks reject credential paths such as `.npmrc` before reading contents.
- The mod contacts only `https://www.tokemizer.com` and rejects redirects. The `/api/mcp/agent/oauth/` endpoints handle sign-in, token refresh, workspace confirmation, and disconnect. The `/api/mcp/agent/drafts` and `/api/v1/optimize` endpoints check usage and receive eligible text for server preparation. Their commit endpoints receive release identifiers or, for local log reduction, a receipt with counts and hashes. `/api/mcp/agent/native-tools/expand_context` receives an authorized recovery handle and the requested range. The bundled tokenizer requires no runtime download.
- The mod runs `git rev-parse --path-format=absolute --git-common-dir`, `git worktree list --porcelain -z`, and `git check-ignore --no-index -z --stdin` to verify repository boundaries, worktrees, and ignored files. The working directory is the active workspace. The ignore check receives a validated relative filename. On macOS and Linux, `/usr/bin/id`, `/usr/bin/stat`, `/bin/mkdir`, and `/bin/chmod` check ownership and set permissions for the local Tokemizer profile. These commands run without a shell and take no arguments from server responses.
- The mod reads and writes `credentials/claude-code.json` for its own sign-in and `workspaces.json` for workspace approvals, under `~/.tokemizer` on macOS and Linux or `%LOCALAPPDATA%/Tokemizer` on Windows. It uses adjacent lock and temporary files to update these records. On Windows, it creates and removes an empty `.init-*` marker when creating a missing profile directory, which inherits Local AppData permissions.
- `/tokemizer off` pauses workspace preparation. `/tokemizer revoke` removes the approval and `/tokemizer logout` disconnects this Claude Code sign-in.

Connect the Tokemizer account you use for your references. Choose **Sign in** or **Use API key** on the Tokemizer connection page. The remote MCP endpoint is https://www.tokemizer.com/api/mcp/agent.

To share a file, open the [Integration page](https://www.tokemizer.com/dashboard/integration?app=claude) and click **Choose text file**. Copy the resulting question into the same agent.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference when working with a file in Claude. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).
