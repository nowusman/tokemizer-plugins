# Tokemizer for agents

In Cursor’s Customize → Plugins, choose Import from Disk and select this folder. Admin policy may limit local imports. Reload Cursor if prompted and connect Tokemizer from MCP settings. Run `/tokemizer-paste` in Agent when the Paste card is enabled.

For the optional native file hook, put Python and the matching SDK's `tokemizer-cursor-result` on PATH. Start Cursor with `TOKEMIZER_API_KEY`, `TOKEMIZER_CURSOR_WORKSPACE` (absolute path), `TOKEMIZER_CURSOR_READ_TOOL` (local MCP reader name), and `TOKEMIZER_CURSOR_READ_FILE` (approved workspace-relative file).

Connect the Tokemizer account you use for your references. In your agent, use the remote MCP endpoint at https://www.tokemizer.com/api/mcp/agent. Get a sample or authorize a file on the [Integration page](https://www.tokemizer.com/dashboard/integration?app=cursor&try=sample). Copy the example question into the same agent. The Integration page lists available in-app Paste options for your host.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference for local files. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).

## Tokemizer repository tools

Install this release's Python SDK wheel with its `mcp` extra in the environment where your agent runs. Set `TOKEMIZER_API_KEY` there. From the project root, replace `logs/build.log` with a relative path you authorize.

```text
tokemizer-local-mcp --install cursor --root . --authorize-upload --file logs/build.log
```

Reload the project and enable `tokemizer-local` if prompted. Ask Tokemizer to read an exact line range or prepare the authorized log. Use `--authorize-workspace` in place of `--file` to approve a searchable Git workspace. Repeat the install command to reuse the same configuration.

```text
tokemizer-local-mcp --uninstall cursor --root .
```

