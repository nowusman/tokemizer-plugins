# Tokemizer Automatic Optimization

Requires Tokemizer 0.3.3 on both the client and server. Install the matching integration first. Earlier clients may already include automatic hooks. This optional add-on shortens eligible tool output in approved projects. Released savings count toward your plan. Local plugins run with your permissions. Only install packages you trust.

Use Node.js 20 or later. Run the following command and select one or more clients.

```sh
npx --package=https://raw.githubusercontent.com/nowusman/tokemizer-plugins/tokemizer-hooks-v0.3.3/tokemizer-hooks-0.3.3.tgz tokemizer-hooks install
```

Supported clients include `vscode`, `cursor`, `antigravity`, `antigravity-app`, `claude-code`, `codex`, `opencode`, `copilot`, `gemini-cli`, `cline`, `junie` and `devin`. Chat and browser Paste work independently.

[Download the package](https://raw.githubusercontent.com/nowusman/tokemizer-plugins/tokemizer-hooks-v0.3.3/tokemizer-hooks-0.3.3.tgz) · [SHA-256](./SHA256SUMS)

For a local download, verify the file against SHA256SUMS and run `npx --package=./tokemizer-hooks-0.3.3.tgz tokemizer-hooks install`. Append client names to skip the picker, for example `install vscode cursor`.

Setup uses each installed client’s plugin manager. Follow any printed instructions, restart and review client permissions. OpenCode discovers its local plugin on restart. To stage files for manual installation instead, use `prepare`. The matching base integration handles sign-in and workspace approval. Install only one copy of the hooks per client.

To update, run the new package and update the local plugin in your client. To remove, uninstall Tokemizer Automatic Optimization (`tokemizer-hooks`) in the client and remove its local marketplace if added. Run the same npm command with `remove` in place of `install`. For OpenCode only the removal command and restart are needed. Paste, credentials and workspace approvals remain separate.

[Tokemizer](https://www.tokemizer.com) · [Plans](https://www.tokemizer.com/plans) · [Privacy](https://www.tokemizer.com/privacy)
