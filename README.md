# Tokemizer for Gemini CLI

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

Install the Tokemizer Gemini extension. Node.js 20+ must be available on the hook and MCP process PATH. If it is missing there, Gemini CLI reports the hook or server startup error; Tokemizer cannot run until that PATH is fixed. Sign in with `/tokemizer:login` and enable the workspace with `/tokemizer:on`. Workspace access requires human confirmation. `/tokemizer:off` pauses, and `/tokemizer:status` shows the current state.

The optional [Automatic optimization](https://www.tokemizer.com/install?app=gemini-cli#automatic-optimization) add-on handles eligible reads and shell output. Gemini CLI's AfterTool replacement can appear as “Tool result blocked” while the model receives the prepared result instead of the original. A host-cancelled hook may deliver the original.

For exact shell lines, call `expand_context` with `handle: "cmd:list"` to find recoverable results in the current Gemini session. Use a returned handle with a line range. Only approved, original-permitted results can be recovered. Recovery expires and is not available to another session.
