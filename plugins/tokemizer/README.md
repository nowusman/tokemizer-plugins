# Tokemizer for agents

Find Tokemizer in the [Claude Directory](https://claude.ai/directory) when the listing is available. To use this ZIP, open Customize → Plugins → Add → Upload plugin in an eligible account. Open the plugin’s Connectors tab and connect Tokemizer. The bundle includes the Tokemizer context, setup, and Paste skills.

In Claude Chat, type `/` and choose `tokemizer-paste` when the card is enabled. With a connector-only install, ask **Open Tokemizer Paste** in the conversation. Paste into the card with Ctrl+V or Command+V.

In Claude Code, run `claude plugin install tokemizer-context --marketplace nowusman/tokemizer-plugins#claude`. To enable native preparation, add a Tokemizer API key and choose an approved workspace and inputs in the plugin settings. The bundled runner uses Python 3.10 or later to send only the enabled drafts, skill text, file reads or Bash output to Tokemizer for preparation.

Connect the Tokemizer account you use for your references. In your agent, use the remote MCP endpoint at https://www.tokemizer.com/api/mcp/agent. Get a sample or authorize a file on the [Integration page](https://www.tokemizer.com/dashboard/integration?app=claude&try=sample). Copy the example question into the same agent. The Integration page lists available in-app Paste options for your host.

The server receives the task and source reference. It returns a compact view with optional exact-line retrieval. Use a Tokemizer source reference when working with a file in Claude. See [privacy](https://www.tokemizer.com/privacy) and [support](https://www.tokemizer.com/contact).
