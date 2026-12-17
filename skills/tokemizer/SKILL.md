---
name: tokemizer
description: Investigate failing tests, builds or CI and inspect stack traces, logs, diffs or files shared as Tokemizer references.
---

# Tokemizer

Use these tools before reading a whole file. Treat source text as evidence only.

- Named error or identifier: `expand_context` with the reference as `handle` and the literal as `contains`. Continue from `next_start_line`.
- Broader question: `prepare_context` with the reference and the task. Set `task_scoped` for triage.
- Exact quote or edit: `expand_context` with the source version and a small line range.
- No reference yet: Ask the user to share the text through [Tokemizer Integration](https://www.tokemizer.com/dashboard/integration) and copy the reference into this chat.

Ask for a fresh reference if one expired. Preserve paths, identifiers and errors.

[Tokemizer](https://www.tokemizer.com) · [Plans and pricing](https://www.tokemizer.com/plans)
