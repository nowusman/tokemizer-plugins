# Tokemizer for agents

In VS Code with a supported Copilot harness, run `Chat: Install Plugin from Source` and select this folder. Authorize Tokemizer from MCP settings. In the Tokemizer extension, `Tokemizer: Set Up Workspace Tools` opens the same setup. For local tools, use the matching SDK wheel with its `mcp` extra and run `tokemizer-local-mcp --install vscode --root . --authorize-upload --authorize-workspace` in the approved workspace. Use your usual model with the skill and MCP tools. Select `/tokemizer:tokemizer-paste` in chat when the Paste card is enabled. The bundled tool-result hook uses the `tokemizer-copilot` launcher from the matching SDK wheel. Start it with `--authorize-upload` to opt in and add `--file` for each approved file.

Connect the Tokemizer account you use for your references. In your agent, use the remote MCP endpoint at https://www.tokemizer.com/api/mcp/agent. Get a sample or authorize a file on the [Integration page](https://www.tokemizer.com/dashboard/integration?app=vscode&try=sample). Copy the example question into the same agent. The Integration page lists available in-app Paste options for your host.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference for local files. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).

## Tokemizer repository tools

Install this release's Python SDK wheel with its `mcp` extra in the environment where your agent runs. Set `TOKEMIZER_API_KEY` there. From the project root, replace `logs/build.log` with a relative path you authorize.

```text
tokemizer-local-mcp --install copilot --root . --authorize-upload --file logs/build.log
```

Reload the project and enable `tokemizer-local` if prompted. Ask Tokemizer to read an exact line range or prepare the authorized log. Use `--authorize-workspace` in place of `--file` to approve a searchable Git workspace. Repeat the install command to reuse the same configuration.

```text
tokemizer-local-mcp --uninstall copilot --root .
```

