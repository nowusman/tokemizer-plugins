# Tokemizer for Claude Code

The 0.3.1 mod prepares eligible Bash output, whole-file reads and opted-in SDK prompts, project skills and file mentions inside Claude Code. The mod includes the tokenizer: no Tokemizer service, Python, Node installation or native runtime download is required.

1. Install the **Tokemizer Context** Claude Code plugin from the channel listed on Tokemizer’s Integration page. Publication of a locally built candidate does not happen automatically.
2. Run `/tokemizer login` and follow the Tokemizer verification link in Claude. Complete the code confirmation in your browser.
3. Run `/tokemizer on` in the folder you want to enable. Read the folder, inputs and billing terms in Claude’s confirmation dialog. **Cancel** leaves the previous settings unchanged.

| Command | What it does |
| --- | --- |
| `/tokemizer status` | Show sign-in and workspace state. |
| `/tokemizer on` | Confirm Bash output, eligible reads and recovery; resume an existing grant. |
| `/tokemizer on all` | Additionally request SDK prompts, project skills and file mentions. |
| `/tokemizer strict` | Change strict mode only after confirming the displayed inputs and new setting. |
| `/tokemizer off` / `revoke` | Pause the workspace or remove its local approval. |
| `/tokemizer logout` | Disconnect this Claude sign-in. |
| `/tokemizer paste` | Choose **Optimize** to append the result to your unsent draft. Clear **Add to draft** to review first, then choose **Add to draft** or **Copy**. |

Claude’s ordinary composer remains yours: the mod does not replace Ctrl+V or send a message. Interactive Paste is the only owner of composer text; only eligible SDK-origin prompts use automatic prompt preparation. Sending while a preparation is pending cancels that operation. A redacted original known to be forbidden is not allowed back into the affected draft. When you select Copy, the mod rechecks the account and copy-policy version.

Two model tools are provided: `tokemizer` for controls/status and `expand_context` for permitted exact recovery from a shared-source handle. The native Read and Bash tools remain available. The mod never sends local paths with a draft. Unsupported tools, partial reads, excluded files and inactive workspaces stay native. Supported Python, TypeScript and TSX whole-file reads request an outline; exact range reads stay native.

Git in the host is used for repository boundaries, registered worktrees and ignore rules. Credentials are scoped to Claude Code under the user’s Tokemizer profile. Workspace approvals are shared with other local Tokemizer hosts for the same account. POSIX requires the private profile and standard filesystem utilities; Windows inherits the user's normal protected Local AppData profile. If access cannot be verified, preparation does not transmit the source. An automatic preparation failure normally passes through, except when the server forbids the original. Strict mode holds an eligible item that cannot be safely delivered.

An authorized Bash reduction can include a short-lived exact recovery handle, including a permitted, lossless reduction that sends only its receipt. It reads the requested lines from memory in that Claude Code session, after confirming current workspace and account policy. Tokemizer does not write an archive or upload the original again for recovery. Withheld originals do not get a Bash recovery handle. If adding a handle would consume too much of the saving, use `expand_context` with `latest-bash-stdout`, `latest-bash-stderr`, or `latest-bash-error` in the same session. These aliases refer to the most recent eligible prepared stream.

### Development

Install the locked dependencies under `integrations/core`. Run `node integrations/claude-code/build.mjs`; package **all** files under `dist/hooks/` as `hooks/`, the plugin manifest, icon and shared skill. The exact-token vocabulary is split because the Claude mod loader rejects modules larger than 1 MiB. On Windows, `integrations/claude-code/test.ps1` runs synthetic fixtures against the built plugin with a fresh temporary Claude configuration, without using your account. These fixtures are not a claim about a live signed-in CLI or IDE session.
