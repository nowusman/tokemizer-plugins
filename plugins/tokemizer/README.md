# Tokemizer for Copilot CLI

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

Add the publisher with `copilot plugin marketplace add nowusman/tokemizer-plugins#copilot`, then run `copilot plugin install tokemizer@tokemizer`. Node.js 20+ must be available to Copilot. Ask Tokemizer to sign in and confirm this workspace in your browser. The tools and eligible shell and whole-file hooks share that sign-in. With no approval, the hook leaves normal tool output untouched. If the host stops a hook it may deliver the original. In VS Code install the Tokemizer extension instead.

## Exact shell recovery

After an eligible shell result is prepared, call `expand_context` with `handle: "cmd:list"`, then request exact lines using a returned handle. This works from the first eligible result; no advance tool call or workspace configuration is needed. Recovery uses the active Copilot session and workspace, lasts up to two minutes while the local MCP server is running, and is unavailable if recovery is not approved, the policy withholds the original, or the host does not send the required metadata.

Verified on Copilot CLI 1.0.124 (Windows ARM64) with a local synthetic model and optimizer. The test replaced the first shell response before the next model request, recovered the original line only on request, and showed the correct approved workspace in status. An unapproved workspace made no Tokemizer requests; a redacted result exposed no recovery handle. Signed-in live service and other platforms are separate checks.
