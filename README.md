# Tokemizer for agents

In Cursor’s Customize → Plugins, choose Import from Disk and select this folder. Admin policy may limit local imports. Reload Cursor if prompted and connect Tokemizer from MCP settings.

Connect the Tokemizer account you use for your references. In your agent, use the remote MCP endpoint at https://www.tokemizer.com/api/mcp/agent. Get a sample or authorize a file on the [Integration page](https://www.tokemizer.com/dashboard/integration?app=cursor&try=sample). Copy the example question into the same agent. For material you want to paste into a conversation, [optimize it before sending](https://www.tokemizer.com/playground?mode=before-send&app=cursor).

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

For text headed into the composer, use [Tokemizer Paste setup](https://www.tokemizer.com/paste?app=cursor).
