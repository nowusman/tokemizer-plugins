# Tokemizer for Antigravity

In Antigravity IDE, put the extracted `antigravity` folder in your project's `.agents/plugins/` directory. In the CLI, run `agy plugin validate --strict ./antigravity` and `agy plugin install ./antigravity` from the directory containing the extracted folder. Open Customizations and authenticate Tokemizer. Try the sample build log or connect MCP directly from the [Integration page](https://www.tokemizer.com/dashboard/integration?app=antigravity).

## Tokemizer repository tools

Install this release's Python SDK wheel with its `mcp` extra in the environment where your agent runs. Set `TOKEMIZER_API_KEY` there. From the project root, replace `logs/build.log` with a relative path you authorize.

```text
tokemizer-local-mcp --install antigravity --root . --authorize-upload --file logs/build.log
```

Reload the project and enable `tokemizer-local` if prompted. Ask Tokemizer to read an exact line range or prepare the authorized log. Use `--authorize-workspace` in place of `--file` to approve a searchable Git workspace. Repeat the install command to reuse the same configuration.

```text
tokemizer-local-mcp --uninstall antigravity --root .
```

