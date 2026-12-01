---
name: tokemizer-setup
description: Help the user connect Tokemizer and try a sample build log.
---

# Set up Tokemizer

If the Tokemizer connector is disconnected, ask the user to connect their Tokemizer account from the host's plugin settings. Use the same account throughout setup.

1. Open the [Tokemizer sample](https://www.tokemizer.com/dashboard/integration?app=claude&try=sample) with the user. Have them choose **Try sample log** and copy the question into this chat.
2. When they provide a source reference, call prepare_context with task_scoped enabled. Use expand_context to verify the failing lines.
3. Explain the failure with the exact path, line, and error message. If the reference expired, ask them to generate a fresh one.

For a draft the user intends to paste, point to the [available in-app Paste options](https://www.tokemizer.com/dashboard/integration?app=claude). Keep the draft in the user’s host.

