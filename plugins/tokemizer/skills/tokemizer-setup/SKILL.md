---
name: tokemizer-setup
description: Connect Tokemizer, open its Paste card, or try a sample build log.
---

# Set up Tokemizer

If the Tokemizer connector is disconnected, ask the user to connect their Tokemizer account from the host's plugin settings. Use the same account throughout setup.

When asked to open Tokemizer Paste or try the sample log, call `open_paste_card` with no arguments if it is available. Ask the user to paste into the card or choose **Load sample log**, then choose **Prepare** to review the reduction. For a question about the sample, ask them to choose **Share as source**, then **Attach source** where available or copy and paste the reference with the question. Wait for the user's choice.

If the card is unavailable, ask the user to open the Integration page in their Tokemizer dashboard for other Paste options. For a sample source, ask them to choose **Try sample log** there and paste the resulting question here.

When the user provides a reference, use `expand_context` to find a named error or path, or `prepare_context` with `task_scoped` for a broader question. Verify the exact lines with `expand_context`. Explain the failure with the path, line and error. If the reference expired, ask for a new one.


