---
name: tokemizer-paste
description: Open the Tokemizer Paste card to prepare a log, diff, or text file before sending it in chat.
---

When this skill runs or the user asks to open Paste, call `open_paste_card` with no arguments if it is available. Once the card opens, ask the user to paste into it with Ctrl+V or Command+V and choose **Prepare**.

If the tool is unavailable in Claude Code and the native Tokemizer Paste pane is installed, ask the user to run `/tokemizer-paste`. Otherwise, direct them to [Tokemizer Integration](https://www.tokemizer.com/dashboard/integration) to connect the card or find the clipboard command for their host.
