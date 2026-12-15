# Tokemizer for agents

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

Find Tokemizer in the [Claude Directory](https://claude.ai/directory) when the listing is available. To use this ZIP, open Customize → Plugins → Add → Upload plugin in an eligible account. Open the plugin’s Connectors tab and connect Tokemizer. The bundle includes the Tokemizer context, setup, and Paste skills.

In Claude Chat, type `/` and choose `tokemizer-paste` when the card is enabled. With a connector-only install, ask **Open Tokemizer Paste** in the conversation. Paste into the card with Ctrl+V or Command+V.

The directory version also includes a Claude Code mod. In Code, run `/tokemizer login` and `/tokemizer on`. If your session does not sync directory plugins, run `/plugin install tokemizer-context --marketplace nowusman/tokemizer-plugins#claude`.

### What the Claude Code mod does

In the Desktop Code tab, check `/plugin` for Tokemizer and run `/tokemizer status`. Use `/tokemizer login` and `/tokemizer on` to approve a project. Paste works independently.

In Cowork, add the directory plugin through **Customize → Plugins** and start a new local task. Check for the registered Tokemizer command. If `/tokemizer status` is unavailable, use Paste or switch to Code. A working connector alone does not verify the mod.

At session start, Tokemizer restores Paste preferences, registers the `/tokemizer` command and provides two tools. It answers `tokemizer` for status and controls and `expand_context` for authorized recovery. The command hook handles only `/tokemizer`.

- **Paste** opens a review pane, displays progress above the prompt and clears the pane state on close. It prepares text submitted in the pane. When you enable Automatic Paste, the composer edit hook also prepares eligible incoming pasted text. These actions use your sign-in and Paste settings independently of workspace approval. Paste can append to your unsent draft or let you review and copy. It holds submission during an automatic paste and never sends a message.
- **Workspace** requires sign-in and folder confirmation. With `/tokemizer on`, native Bash runs first. The hook can replace stdout, stderr or error text with prepared output, or withhold it. It does not rerun the command. Native Read also runs first. The session hook can replace the model-facing text of eligible complete reads. Partial reads, excluded files and unrelated tools stay native.
- **Additional inputs** require `/tokemizer on all`. The submit hook can replace eligible SDK prompt text. The skill hook can replace the current project skill prompt in memory. The attachment hook can replace the text of an eligible mentioned file. They can hold content when required by privacy settings or strict mode. They do not edit project files or instructions on disk.

### What leaves the device

The mod contacts only `https://www.tokemizer.com` and rejects redirects. Hosted preparation sends the eligible item described above, which may contain sensitive text, to `/api/mcp/agent/drafts` or `/api/v1/optimize`. It does not attach the entire conversation or a separate local file path. A local reduction sends a receipt with counts, hashes and policy metadata to the commit endpoint. A hosted commit sends the operation and release identifiers. Hosted recovery sends the handle and range to `/api/mcp/agent/native-tools/expand_context`. Eligible Bash originals for local recovery stay in session memory for up to five minutes.

`/tokemizer login` uses Tokemizer device OAuth. The mod reads its saved Tokemizer credential, checks the origin and client, and authenticates to Tokemizer with the access token or a previously saved Tokemizer API key. The `/api/mcp/agent/oauth/` routes handle sign-in, refresh and disconnect. Refresh tokens go to the token endpoint. The mod does not read Claude credentials.

### Local programs and files

The mod runs these programs directly without a shell. It never runs a command received from Tokemizer. Its tokenizer and redaction code ship inside the plugin.

- `git rev-parse --path-format=absolute --git-common-dir` and `git worktree list --porcelain -z` identify the repository and worktrees. `git check-ignore --no-index -z --stdin` checks a validated relative path in the workspace. Credential files such as `.npmrc` are excluded.
- On macOS and Linux, `/usr/bin/id` and `/usr/bin/stat` check ownership and permissions. `/bin/mkdir` and `/bin/chmod` create and protect the Tokemizer profile using directory mode 700 and file mode 600.
- Under `~/.tokemizer` or Windows `%LOCALAPPDATA%/Tokemizer`, the mod reads and writes `credentials/claude-code.json` for sign-in and `workspaces.json` for approvals shared across local Tokemizer hosts. It creates adjacent locks and temporary files, uses Claude’s built-in `$.fs.rename` to replace the saved record, and removes temporary files. On Windows it creates and removes an empty `.init-*` marker to initialize a directory with inherited permissions. Claude’s store holds `automaticPaste` and `addToDraft`.

`/tokemizer off` pauses workspace preparation. `/tokemizer revoke` removes the workspace approval. `/tokemizer logout` disconnects this Claude Code sign-in.

Connect the Tokemizer account you use for your references. Choose **Sign in** or **Use API key** on the Tokemizer connection page. The remote MCP endpoint is https://www.tokemizer.com/api/mcp/agent.

To share a file, open the [Integration page](https://www.tokemizer.com/dashboard/integration?app=claude) and click **Choose text file**. Copy the resulting question into the same agent.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference when working with a file in Claude. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).
