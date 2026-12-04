# Tokemizer for Antigravity

In the Antigravity App or IDE, put the extracted `antigravity` folder in your project’s `.agents/plugins/` directory. In the CLI, run `agy plugin validate --strict ./antigravity` and `agy plugin install ./antigravity` from the directory containing the extracted folder. Open Customizations and sign in to Tokemizer. [Integration page](https://www.tokemizer.com/dashboard/integration?app=antigravity)

When Paste is enabled in Antigravity App 2.34 or later, ask **Open Tokemizer Paste** before writing your draft. Paste into the inline card using Ctrl+V or Command+V. Review and copy the result, then paste it into your draft. Use **Load sample log** to try it first.

To prepare complete reads of an approved log or text file, open **Local workspace tools** in Integration, select the file scope, and enable preparation on read. Reload that project after running setup.

## Tokemizer repository tools

Install this release's Python SDK wheel with its `mcp` extra in the environment where your agent runs. Set `TOKEMIZER_API_KEY` there. From the project root, replace `logs/build.log` with a relative path you authorize.

```text
tokemizer-local-mcp --install antigravity --root . --authorize-upload --file logs/build.log
```

Reload the project and enable `tokemizer-local` if prompted. Ask Tokemizer to read an exact line range or prepare the authorized log. Use `--authorize-workspace` in place of `--file` to approve a searchable Git workspace. Repeat the install command to reuse the same configuration.

```text
tokemizer-local-mcp --uninstall antigravity --root .
```

