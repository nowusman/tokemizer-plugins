# Tokemizer for Claude Code

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

The mod includes Paste, sign-in, workspace controls and exact recovery. For eligible Bash results, complete reads and opted-in inputs, install the optional [Automatic optimization](https://www.tokemizer.com/install?app=claude-code#automatic-optimization) add-on with Node.js 20+.

1. If your session does not sync the Claude Directory plugin, run `/plugin install tokemizer-context --marketplace nowusman/tokemizer-plugins#claude`.
2. Run `/tokemizer login` and follow the Tokemizer verification link in Claude. Complete the code confirmation in your browser.
3. Run `/tokemizer paste` to optimize pasted text. Both modes require a connection.
4. For workspace tools and hooks, run `/tokemizer on` in the folder you want to enable. Review the folder, inputs and billing terms in Claude’s confirmation dialog.

| Command | What it does |
| --- | --- |
| `/tokemizer status` | Show sign-in and workspace state. |
| `/tokemizer on` | Confirm Bash output, eligible reads and recovery; resume an existing grant. |
| `/tokemizer on all` | Additionally request SDK prompts, project skills and file mentions. |
| `/tokemizer strict` | Change strict mode only after confirming the displayed inputs and new setting. |
| `/tokemizer off` / `revoke` | Pause the workspace or remove its local approval. |
| `/tokemizer logout` | Disconnect this Claude sign-in. |
| `/tokemizer paste` | Choose **Optimize** to append the result to your unsent draft. Clear **Add to draft** to review first, then choose **Add to draft** or **Copy**. |

When you select Copy, the mod rechecks the account and copy-policy version. A forbidden original cannot be added back to the affected draft. With the add-on, supported Python, TypeScript and TSX whole-file reads request an outline. Exact range reads stay native.

An authorized Bash reduction can include a short-lived exact recovery handle, including a permitted, lossless reduction that sends only its receipt. It reads the requested lines from memory in that Claude Code session, after confirming current workspace and account policy. Tokemizer does not write an archive or upload the original again for recovery. Withheld originals do not get a Bash recovery handle. If adding a handle would consume too much of the saving, use the add-on’s `expand_context` with `latest-bash-stdout`, `latest-bash-stderr`, or `latest-bash-error` in the same session. These aliases refer to the most recent eligible prepared stream.

### Development

Install the locked dependencies under `integrations/core`. Run `node integrations/claude-code/build.mjs` and use the Claude Code host packager to include the hooks, manifest, icon, license, skills and access disclosures. The exact-token vocabulary is split because the Claude mod loader rejects modules larger than 1 MiB. On Windows, `integrations/claude-code/test.ps1` runs synthetic fixtures against the built plugin with a fresh temporary Claude configuration, without using your account.

### What the Claude Code mod does

In the Desktop Code tab, check `/plugin` for Tokemizer and run `/tokemizer status`. Use `/tokemizer login` and `/tokemizer on` to approve a project. Paste works independently.

In Cowork, add the directory plugin through **Customize → Plugins** and start a new local task. Check for the registered Tokemizer command. If `/tokemizer status` is unavailable, use Paste or switch to Code. A working connector alone does not verify the mod.

At session start, Tokemizer restores Paste preferences, registers the `/tokemizer` command and provides two tools. It answers `tokemizer` for status and controls and `expand_context` for authorized recovery. The command hook handles only `/tokemizer`.

**Paste** opens a review pane, displays progress above the prompt and clears the pane state on close. It prepares text submitted in the pane. When you enable Automatic Paste, the composer edit hook also prepares eligible incoming pasted text. These actions use your sign-in and Paste settings independently of workspace approval. Paste can append to your unsent draft or let you review and copy. It holds submission during an automatic paste and never sends a message.

The following hooks run only with the optional [Automatic optimization add-on](https://www.tokemizer.com/install?app=claude-code#automatic-optimization).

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
