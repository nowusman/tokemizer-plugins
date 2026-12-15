# Tokemizer for Cline

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)

Run `cline plugin install --git https://github.com/nowusman/tokemizer-plugins.git@cline`, then start a new Cline session.

Use `/tokemizer-login`, then ask Tokemizer to enable this workspace and confirm in your browser. Check `/tokemizer-status`. The plugin uses the same local sign-in for its MCP tools and `afterTool` hook. Eligible text results from `run_commands` and complete `read_files` operations can be shortened automatically. Ranges and images pass through. Paste requires a host that displays MCP Apps. [Cline plugin package format](https://github.com/cline/cline/blob/main/sdk/.cline/skills/plugin.md).
