import type { EngineInterface, EventOf, PluginOptions, RenderNode, RenderSurface } from "claude-code";

import { approvedWorkspace, preparationHelper } from "./setup";

const PANE = "tokemizer-paste";
const MAX_BYTES = 200_000;
const MAX_PREVIEW_CHARS = 99_000;

type Review = {
  text: string;
  input_tokens: number;
  delivered_tokens: number;
  policy_version: string;
  estimated: boolean;
  representation: "original" | "redacted";
};

let helper: ReturnType<typeof preparationHelper>;
let workspace: unknown;
let source = "";
let status = "";
let review: Review | undefined;
let operation: { controller: AbortController; surface: RenderSurface } | undefined;
let writing = false;

async function run($: EngineInterface, signal: AbortSignal, args: string[], input?: string) {
  if (!helper || !await approvedWorkspace($, workspace) || signal.aborted) return;
  const stream = $.process.spawn({ argv: [...helper.argv, ...args], env: helper.env, input });
  const result = stream.result.catch(() => undefined);
  const cancel = () => { void stream.return({ code: null, signal: "SIGTERM" }).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    let stdout = "";
    for await (const piece of stream) {
      if (piece.stream === "stdout") stdout += piece.text;
      if (signal.aborted || stdout.length > MAX_BYTES * 6) return;
    }
    if ((await result)?.code === 0 && !signal.aborted && await approvedWorkspace($, workspace) && !signal.aborted) {
      return stdout;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function redraw($: EngineInterface, message: string) {
  status = message;
  $.ui.invalidate("ui.render");
}

function begin($: EngineInterface, surface: RenderSurface, message: string) {
  const current = operation = { controller: new AbortController(), surface };
  redraw($, message);
  return current;
}

async function prepare($: EngineInterface, surface: RenderSurface, text: string) {
  if (operation || review || !text.trim()) return;
  source = text;
  if (text.includes("\0") || new TextEncoder().encode(text).length > MAX_BYTES) {
    redraw($, "Paste a smaller text excerpt.");
    return;
  }
  const current = begin($, surface, "Preparing paste…");
  const result = await run($, current.controller.signal, ["--review", "--authorize-upload"], text).catch(() => undefined);
  if (operation !== current) return;
  operation = undefined;
  try {
    if (result) {
      const candidate = JSON.parse(result) as Review;
      if (candidate.text?.trim() && /^[a-f0-9]{64}$/.test(candidate.policy_version)
          && Number.isInteger(candidate.input_tokens) && Number.isInteger(candidate.delivered_tokens)) {
        if (candidate.text.length > MAX_PREVIEW_CHARS) {
          redraw($, "Paste a smaller excerpt to review the full result.");
          return;
        }
        review = candidate;
        redraw($, "");
        return;
      }
    }
  } catch {
    // A different helper version may not support review.
  }
  redraw($, "Could not prepare this paste. Try again.");
}

async function copy($: EngineInterface, surface: RenderSurface, prepared: Review) {
  if (operation || review !== prepared) return;
  const current = begin($, surface, "Checking access…");
  const checked = await run($, current.controller.signal, ["--check-policy", prepared.policy_version]).catch(() => undefined);
  if (operation !== current) return;
  if (checked === undefined) {
    operation = review = undefined;
    redraw($, "Access changed. Prepare the paste again.");
    return;
  }
  writing = true;
  redraw($, "Copying…");
  const copied = await $.ui.copy({ text: prepared.text, surface }).catch(() => undefined);
  if (operation !== current) return;
  writing = false;
  operation = undefined;
  if (!copied?.isCopied) {
    redraw($, "Could not copy. Try again.");
    return;
  }
  resetPaste();
  try {
    await $.ui.close({ id: PANE });
    $.ui.toast(surface === "vscode" ? "Copied. Replace the original text in your draft." : "Copied. Paste into your draft.");
  } catch {
    redraw($, "Copied. Paste into your draft.");
  }
}

export function configurePaste(options: PluginOptions) {
  helper = preparationHelper(options);
  workspace = options.workspace;
  return Boolean(helper);
}

export async function registerPasteCommand($: EngineInterface) {
  if (await approvedWorkspace($, workspace)) {
    await $.command.register({ name: PANE, description: "Open Tokemizer Paste" });
  }
}

export async function openPaste($: EngineInterface) {
  if (!await approvedWorkspace($, workspace)) return { text: "Open Tokemizer Paste from the approved workspace." };
  const opened = await $.ui.open({ id: PANE, title: "Tokemizer Paste", focus: true, closeOnEscape: true, rows: 10 });
  return opened.isPlaced ? {} : { text: "Open Tokemizer Paste in an interactive Claude Code session." };
}

export function resetPaste() {
  operation?.controller.abort();
  operation = review = undefined;
  writing = false;
  source = status = "";
}

export function activePasteSurface() {
  return operation?.surface;
}

export function restoreVSCodeDraft(submitted: string, captured = source): string {
  // The VS Code composer adds delimiters around pasted blocks when it submits them.
  return submitted.replace(
    /(?:\n\n)?(<pasted_content id="([a-f0-9]{4})">\n([\s\S]*?)\n<\/pasted_content id="\2">)(?:\n\n)?/gu,
    (serialized, wrapped: string, _id: string, body: string) =>
      body && captured.includes(body) && !captured.includes(wrapped) ? body : serialized,
  );
}

export function renderPaste($: EngineInterface, event: EventOf["ui.render"]) {
  const { Box, Button, Code, Input, Text } = $.ui.resolve(event);
  const receipt = review;
  const current = operation;
  const rows: RenderNode[] = [];
  const fromDraft = event.surface === "vscode";
  if (!current && !receipt && fromDraft) {
    rows.push(Text({ children: ["Paste the source into Claude’s draft."] }));
    rows.push(Button({
      label: "Prepare draft", variant: "primary", onPress: async () => {
        const { text } = await $.prompt.read();
        if (text.trim()) void prepare($, event.surface, text);
        else if (!operation && !review) redraw($, "Paste text to prepare.");
      },
    }));
  } else if (!current && !receipt) {
    rows.push(Input({
      key: "paste", label: "Paste a log or diff", rows: 3, autoFocus: true, value: source,
      submitLabel: "Prepare",
      onInput: text => { if (!operation) source = text; },
      onSubmit: text => { void prepare($, event.surface, text); },
    }));
  }
  if (status) rows.push(Text({ children: [status] }));
  if (receipt) {
    const { input_tokens: before, delivered_tokens: after } = receipt;
    const savings = before > after ? ` · ${Math.floor(100 * (before - after) / before)}% fewer` : "";
    rows.push(Text({ children: [
      `${before.toLocaleString()} → ${after.toLocaleString()}${receipt.estimated ? " estimated" : ""} tokens`
        + savings + (receipt.representation === "redacted" ? " · redacted" : ""),
    ], tabular: true }));
  }
  if (current && !writing) {
    rows.push(Button({
      label: "Cancel", onPress: () => {
        if (operation !== current || writing) return;
        current.controller.abort();
        operation = undefined;
        redraw($, "Cancelled.");
      },
    }));
  } else if (!operation && receipt) {
    rows.push(Button({ label: "Copy", variant: "primary", onPress: () => copy($, event.surface, receipt) }));
  }
  if (receipt) rows.push(fromDraft ? Code({ source: receipt.text }) : Text({ children: [receipt.text], mono: true }));
  return Box({ flexDirection: "column", children: rows });
}
