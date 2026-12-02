# Tokemizer for agents

From the directory containing the extracted marketplace, run `claude plugin marketplace add ./claude-marketplace` and `claude plugin install tokemizer-context@tokemizer`. Use `/mcp` to authorize Tokemizer.

For optional workspace tools, install the released Python SDK wheel with its `mcp` extra. Set `TOKEMIZER_API_KEY` in the Claude Code process environment and from your approved workspace run `claude mcp add --transport stdio tokemizer-local -- tokemizer-local-mcp --authorize-upload --root "/absolute/path/to/approved/workspace" --file logs/build.log`, substituting the approved workspace and a relative file you authorize. Repeat `--file` for each approved path or use `--authorize-workspace` for the approved Git root. The Tokemizer skill can map and search that scope. Add `--allow-exact-recovery` to authorize exact original recovery.

Connect the Tokemizer account you use for your references. In your agent, use the remote MCP endpoint at https://www.tokemizer.com/api/mcp/agent. Get a sample or authorize a file on the [Integration page](https://www.tokemizer.com/dashboard/integration?app=claude-code&try=sample). Copy the example question into the same agent. The Integration page lists available in-app Paste options for your host.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference for local files. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).
