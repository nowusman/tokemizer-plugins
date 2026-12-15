---
name: tokemizer-setup
description: Connect Tokemizer, open Paste, or share a source file.
---

# Set up Tokemizer

If the Tokemizer connector is disconnected, ask the user to connect their Tokemizer account from the host's plugin settings. Use the same account throughout setup.

When asked to open Tokemizer Paste, call `open_paste_card` with no arguments if it is available. Ask the user to paste text into the card and choose **Optimize**. For a question about a file, ask them to choose **File**, then **Share file**, then **Attach source** where available or copy and paste the reference with the question. Wait for the user's choice.

If the card is unavailable, use the available Paste options in the Tokemizer dashboard. To share a file from that page, ask the user to click **Choose text file** and paste the resulting question into chat.

For installation or automatic optimization, open setup for this app in the Tokemizer dashboard. Paste shortens a prompt, log or diff the user selects. Local hooks can shorten supported tool results with Paste closed. Choose the host's marketplace or manual install, then follow **Automatic optimization**. A hosted connection cannot verify local installation, hook trust or workspace approval. Leave approval to the user.

When the user provides a reference, use `expand_context` to find a named error or path, or `prepare_context` with `task_scoped` for a broader question. Verify the exact lines with `expand_context`. Explain the failure with the path, line and error. If the reference expired, ask for a new one.



Tokemizer in the Tokemizer dashboard · Plans and pricing in the Tokemizer dashboard
