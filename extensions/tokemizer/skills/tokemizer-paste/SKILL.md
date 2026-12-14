---
name: tokemizer-paste
description: Open the Tokemizer Paste card to optimize a log, diff, or text file before sending it in chat.
---

When this skill runs or the user asks to open Paste, call `open_paste_card` with no arguments if available. Never claim the card appeared or text was added. If visible, ask the user to paste there and choose **Optimize** or enable **Optimize on paste**. Where supported, **Add to draft** starts checked. Clear it to review first, then choose **Add to draft** or **Copy**. For **Ready to copy**, copy and paste into chat. Leave sending to the user.

If the tool is unavailable in Claude Code with the native pane installed, ask the user to run `/tokemizer paste`. Otherwise, point them to [Tokemizer Integration](https://www.tokemizer.com/dashboard/integration) to connect the card or find their clipboard command.
