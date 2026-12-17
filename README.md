# Tokemizer Automatic Optimization

Requires Tokemizer 0.3.5 on both the client and server. Install the matching integration first. Earlier clients may already include automatic hooks. This optional add-on shortens eligible tool output in approved projects. Released savings count toward your plan. Local plugins run with your permissions. Only install packages you trust.

Use Node.js 20 or later. Run `npx @tokemizer/hooks@0.3.5 install` and select one or more clients. Append client names to skip the picker, for example `install vscode cursor`.

For manual installation, [download the archive](https://github.com/nowusman/tokemizer-plugins/releases/download/tokemizer-agent-v0.3.5/tokemizer-hooks-0.3.5.tgz) into an empty folder. Verify it against [SHA256SUMS](https://github.com/nowusman/tokemizer-plugins/releases/download/tokemizer-agent-v0.3.5/SHA256SUMS), then run the following commands there.

```sh
tar -xzf tokemizer-hooks-0.3.5.tgz
node package/setup.mjs install
```

Setup uses each installed client’s plugin manager. Follow any printed instructions, restart and review client permissions. OpenCode discovers its local plugin on restart. To stage files for manual installation instead, use `prepare`. The matching base integration handles sign-in and workspace approval. Install only one copy of the hooks per client.

To update, run the new package and update the local plugin in your client. To remove, uninstall Tokemizer Automatic Optimization (`tokemizer-hooks`) in the client and remove its local marketplace if added. Run the same installer command with `remove` in place of `install`. For OpenCode only the removal command and restart are needed. Paste, credentials and workspace approvals remain separate.

[Tokemizer](https://www.tokemizer.com) · [Plans](https://www.tokemizer.com/plans) · [Privacy](https://www.tokemizer.com/privacy)
