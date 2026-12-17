# Tokemizer for Codex

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

Use **Open Tokemizer Paste** in a conversation that supports MCP Apps to shorten a log or draft you choose. Paste needs a connected account. Workspace approval is separate. The public directory package includes hosted tools only.

## Automatic optimization

For local workspace tools, install the local package. With Node.js 20+ and the Codex CLI available, run these commands in a terminal.

```sh
codex plugin marketplace add https://github.com/nowusman/tokemizer-plugins --ref codex
codex plugin add tokemizer@tokemizer
```

For completed shell output, install the optional [Automatic optimization](https://www.tokemizer.com/install?app=codex#automatic-optimization) add-on.

1. Restart Codex and ask Tokemizer to sign in.
2. Open **Settings → Hooks** on desktop or `/hooks` in the CLI. Review and trust Tokemizer’s `SessionStart` and `PostToolUse` hooks. Review any changes after an update.
3. Ask Tokemizer to enable the current workspace. Check the folder and inputs in your browser before approving.
4. Ask Tokemizer for workspace status. You can pause or revoke access at any time.

Workspace approval and hook trust are separate. Earlier streamed text may already have reached the model. If Codex stops a hook, it can pass through the original output.
