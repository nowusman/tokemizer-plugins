# Tokemizer for Cline

Run `cline plugin install --git https://github.com/nowusman/tokemizer-plugins.git@cline`, then start a new Cline session.

Use `/tokemizer-login` and `/tokemizer-status` to sign in and check the workspace; confirm browser approval yourself. The package uses the Cline plugin process's executable to run stdio and does not install a second hosted connector. Hosts that load this package must support launching the bundled JavaScript with that executable. Paste is available only if the host displays MCP Apps. [Cline plugin package format](https://github.com/cline/cline/blob/main/sdk/.cline/skills/plugin.md).
