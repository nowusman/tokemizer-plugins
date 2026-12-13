---
name: tokemizer-paste
description: Open the Tokemizer Paste card to optimize a log, diff, or text file before sending it in chat.
---

When this skill runs or the user asks to open Paste, call `open_paste_card` with no arguments if it is available. The tool cannot confirm that the host displayed the card. Avoid announcing that it opened. If visible, ask the user to paste there and choose **Optimize** or turn on **Optimize on paste here**. If the card says **Ready to copy**, choose **Copy** and paste into chat. Leave sending to the user.

If the tool is unavailable in Claude Code and the native Tokemizer Paste pane is installed, ask the user to run `/tokemizer paste`. Otherwise, direct them to [Tokemizer Integration](https://www.tokemizer.com/dashboard/integration) to connect the card or find the clipboard command for their host.
