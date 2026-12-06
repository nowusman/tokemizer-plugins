import type {
  EngineInterface,
  EventOf,
  PluginOptions,
  PromptSubmitInput,
  Register,
  SkillPromptInput,
  ToolCallResult,
} from "claude-code";

import { activePasteSurface, configurePaste, openPaste, registerPasteCommand, renderPaste, resetPaste, restoreVSCodeDraft } from "./paste";
import { approvedWorkspace, isAbsolutePath, normalized, preparationHelper, WINDOWS_PATH } from "./setup";

const WITHHELD = "Tokemizer could not prepare the Bash output. The command already ran. Do not rerun it automatically.";
const WITHHELD_SKILL = { text: "Tokemizer could not prepare this skill or command. Ask the user to retry." };
const WITHHELD_ATTACHMENT = "Tokemizer could not verify or prepare this file. Ask the user to attach it again.";
const WITHHELD_READ = "Tokemizer could not verify or prepare this file. Use Read with an explicit range for the exact lines needed.";
const PREPARED_SOURCE = "Prepared source view:\n";
const READ_HEADER = "<system-reminder>\nCalled the Read tool with the following input: ";
const READ_BODY = "<system-reminder>\nResult of calling the Read tool:\n";
const REMINDER_END = "\n</system-reminder>";
const MAX_DENIAL_CHARS = 4096;
type AppendEvent = EventOf["session.append"];

function eligiblePrompt(event: PromptSubmitInput): boolean {
  return (event.origin.kind === "composer" || event.origin.kind === "sdk")
    && !event.command && !event.isMeta && !event.attachments?.length && !event.context?.length
    && !!event.text.trim() && !event.text.trimStart().startsWith("/")
    && !/(?:^|\s)@/u.test(event.text);
}

async function restoreDraft($: EngineInterface, text: string, signal: AbortSignal, workspace: unknown) {
  const draft = await $.prompt.read().catch(() => undefined);
  if (typeof draft?.text !== "string" || !await approvedWorkspace($, workspace) || signal.aborted) return false;
  if (draft.text.includes(text)) return true;
  const prefix = draft.text ? "\n\n" : "";
  const result = await $.prompt.fill({ text: prefix + text, mode: "append" }).catch(() => undefined);
  return result?.isFilled === true;
}

function failedPrompt(event: PromptSubmitInput, signal: AbortSignal) {
  if (signal.aborted) return { drop: "Tokemizer preparation cancelled." };
  // Claude Code returns dropped composer submissions to the draft.
  const retry = event.origin.kind === "composer" ? "Review your draft and try again." : "Resubmit the original text to try again.";
  return { drop: `Tokemizer could not prepare this prompt. ${retry}` };
}

function approvedFile(workspace: unknown, selection: unknown) {
  // Claude Code trims string options. An explicit prefix protects leading filename spaces.
  if (typeof workspace !== "string" || !isAbsolutePath(workspace)
      || typeof selection !== "string" || !selection.startsWith("./")) return;
  const relative = selection.slice(2);
  const file = WINDOWS_PATH.test(workspace) ? relative.replaceAll("\\", "/") : relative;
  if (!file || file.includes("\0") || isAbsolutePath(file) || file.endsWith("/") || file.split("/").includes("..")) return;
  return { file, path: normalized(workspace) + "/" + file };
}

function selectedSkillPath(event: SkillPromptInput, workspace: unknown, selection: unknown): string | undefined {
  if (event.source !== "projectSettings" || !event.path) return;
  const approved = approvedFile(workspace, selection);
  return normalized(event.path) === approved?.path ? event.path : undefined;
}

function approvedSource(workspace: unknown, selection: unknown) {
  const approved = approvedFile(workspace, selection);
  if (!approved) return;
  const { file, path } = approved;
  const nativePath = WINDOWS_PATH.test(path) ? path.replaceAll("/", "\\") : path;
  return { file, path, header: READ_HEADER + JSON.stringify({ file_path: nativePath }) + REMINDER_END };
}

function attachmentParts(event: AppendEvent, header: string) {
  if (event.origin.kind !== "engine" || event.message.type !== "attachment" || event.message.name !== "file"
      || event.message.content.length !== 2) return;
  const [lead, body] = event.message.content;
  if (lead?.type === "text" && lead.text === header && body?.type === "text" && typeof body.text === "string") {
    return { lead, body, rendered: body.text };
  }
}

function numberedText(body: string): string | undefined {
  const lines = body.replaceAll("\r\n", "\n").split("\n");
  for (const [index, line] of lines.entries()) {
    const tab = line.indexOf("\t");
    if (tab < 0 || line.slice(0, tab).trim() !== String(index + 1)) return;
    lines[index] = line.slice(tab + 1);
  }
  return lines.join("\n");
}

function replaceAttachmentBody(event: AppendEvent, parts: NonNullable<ReturnType<typeof attachmentParts>>, body: string): AppendEvent {
  const text = "<system-reminder>\n" + body + REMINDER_END;
  return { ...event, message: { ...event.message, content: [parts.lead, { ...parts.body, text }] } };
}

async function prepare(
  $: EngineInterface,
  options: PluginOptions,
  text: string,
  signal: AbortSignal,
  showStatus = false,
  workspaceFile?: string,
): Promise<string | undefined> {
  if (!text.trim()) return text;
  const helper = preparationHelper(options);
  if (!helper || signal.aborted) return;
  const args = [...helper.argv, "--context", "--authorize-upload"];
  if (workspaceFile !== undefined) {
    if (typeof options.workspace !== "string") return;
    args.push("--root", options.workspace, "--path", workspaceFile, "--match-stdin");
  }
  if (showStatus) $.ui.status("Preparing context… Esc to cancel");
  try {
    const response = await $.process.run(args, {
      stdin: text,
      timeoutMs: 12_000,
      env: helper.env,
    });
    if (response.exitCode === 0 && !response.isStdoutTruncated && response.stdout.trim()
        && !signal.aborted && await approvedWorkspace($, options.workspace) && !signal.aborted) {
      return response.stdout;
    }
  } catch {
    // An already selected draft or result stays withheld if preparation fails.
  } finally {
    if (showStatus) $.ui.status(undefined);
  }
}

function exitCodeLine(result: ToolCallResult<"Bash">): string {
  return result.isError
    ? /^Exit code [1-9]\d{0,9}(?=\r?\n|$)/u.exec(result.text ?? "")?.[0] ?? ""
    : "";
}

export const register: Register = function register(on, options) {
  const { workspace, prepare_skill_file: skillFile } = options;
  if (configurePaste(options)) {
    on("session.start", async ($, event, next) => {
      await registerPasteCommand($);
      return next(event);
    });
    on("command.run", { command: "tokemizer-paste" }, $ => openPaste($))
      .catch(() => ({ text: "Could not open Tokemizer Paste. Try again." }));
    on("ui.close", { id: "tokemizer-paste" }, ($, event, next) => {
      resetPaste();
      return next(event);
    });
    on("ui.render", { component: "Pane" }, ($, event, next) =>
      event.requestId === "tokemizer-paste" ? renderPaste($, event) : next(event));
  }
  const prompts = options.prepare_prompts === true;
  const bashOutput = options.prepare_bash === true;
  const sourceFile = approvedSource(workspace, options.prepare_source_file);
  const readFile = options.prepare_read_file === true ? sourceFile : undefined;
  const pendingReads = new Set<string>();
  const readKey = (agentId: string | undefined, id: string) => `${agentId ?? ""}\0${id}`;
  const selectedRead = (event: { file_path: string; offset?: number; limit?: number; pages?: string }) =>
    readFile && event.offset === undefined && event.limit === undefined && event.pages === undefined
    && normalized(event.file_path) === readFile.path;

  function pendingReadParts(event: AppendEvent) {
    if (!pendingReads.size || event.origin.kind !== "tool" || event.origin.tool !== "Read") return [];
    return event.message.content.flatMap((part, index) => {
      if (part.type !== "tool_result" || typeof part.tool_use_id !== "string") return [];
      const key = readKey(event.agentId, part.tool_use_id);
      return pendingReads.has(key) ? [{ part, index, key }] : [];
    });
  }

  on("prompt.submit", async ($, event, next) => {
    const paste = activePasteSurface();
    if (paste && event.origin.kind === "composer" && !event.command) {
      if (paste === "vscode") {
        if (event.attachments?.length || event.context?.length || event.isMeta) return next(event);
        const text = restoreVSCodeDraft(event.text);
        if (!await restoreDraft($, text, next.signal, workspace)) {
          return { drop: "Paste is still preparing. Recover your draft from the previous message." };
        }
      }
      return { drop: "Finish or cancel Tokemizer Paste first." };
    }
    if (!prompts || !eligiblePrompt(event) || !await approvedWorkspace($, workspace)) return next(event);
    const text = await prepare($, options, event.text, next.signal, event.origin.kind === "composer");
    if (next.signal.aborted || text === undefined) return failedPrompt(event, next.signal);
    return next(text === event.text ? event : { ...event, text });
  }).catch(async ($, event, next) => {
    if (next.called || !prompts || !eligiblePrompt(event)
        || !await approvedWorkspace($, workspace)) return next(event);
    return failedPrompt(event, next.signal);
  });

  on("skill.prompt", async ($, event, next) => {
    const path = selectedSkillPath(event, workspace, skillFile);
    if (next.origin.plugin !== "engine" || !path || !await approvedWorkspace($, workspace)) return next(event);
    if (next.signal.aborted) return WITHHELD_SKILL;
    const { realPath } = await $.fs.stat(path, { resolve: true });
    if (!realPath || normalized(realPath) !== normalized(path)) return WITHHELD_SKILL;
    const text = await prepare($, options, event.text, next.signal, true);
    if (text === undefined || next.signal.aborted) return WITHHELD_SKILL;
    return next(text === event.text ? event : { ...event, text });
  }).catch(async ($, event, next) => {
    if (next.called || next.origin.plugin !== "engine" || !selectedSkillPath(event, workspace, skillFile)
        || !await approvedWorkspace($, workspace)) return next(event);
    return WITHHELD_SKILL;
  });

  on("session.append", { door: "attachment" }, async ($, event, next) => {
    if (!sourceFile || next.origin.plugin !== "engine") return next(event);
    const parts = attachmentParts(event, sourceFile.header);
    if (!parts || !await approvedWorkspace($, workspace)) return next(event);
    const { rendered } = parts;
    const source = rendered.startsWith(READ_BODY) && rendered.endsWith(REMINDER_END)
      ? numberedText(rendered.slice(READ_BODY.length, -REMINDER_END.length)) : undefined;
    const prepared = source?.trim() ? await prepare($, options, source, next.signal, true, sourceFile.file) : undefined;
    if (prepared === undefined || next.signal.aborted) return next(replaceAttachmentBody(event, parts, WITHHELD_ATTACHMENT));
    return next(prepared.replaceAll("\r\n", "\n") === source ? event : replaceAttachmentBody(event, parts, PREPARED_SOURCE + prepared));
  }).catch(async ($, event, next) => {
    if (!sourceFile || next.called || next.origin.plugin !== "engine") return next(event);
    const parts = attachmentParts(event, sourceFile.header);
    if (!parts || !await approvedWorkspace($, workspace)) return next(event);
    return next(replaceAttachmentBody(event, parts, WITHHELD_ATTACHMENT));
  });

  on("tool.call", { tool: "Read" }, async ($, event, next) => {
    if (next.origin.plugin !== "engine" || !selectedRead(event) || !event.tool_use_id
        || !await approvedWorkspace($, workspace)) return next(event);
    const result = await next(event);
    if (result.deny !== undefined || result.isError || result.result.type !== "text") return result;
    const { file } = result.result;
    if (result.ref === undefined || normalized(file.filePath) !== readFile?.path || file.startLine !== 1
        || file.numLines !== file.totalLines || file.truncatedByTokenCap) return { deny: WITHHELD_READ };
    // The native result carries the file record. Replace only its saved model-facing text.
    pendingReads.add(readKey(event.agentId, event.tool_use_id));
    return result;
  }).catch(async ($, event, next) => {
    if (next.origin.plugin !== "engine" || !selectedRead(event) || !await approvedWorkspace($, workspace)) {
      return next(event);
    }
    return { deny: WITHHELD_READ };
  });

  on("session.append", { door: "tool-result" }, async ($, event, next) => {
    if (!readFile || next.origin.plugin !== "engine") return next(event);
    const matches = pendingReadParts(event);
    if (!matches.length) return next(event);
    const content = [...event.message.content];
    const approved = await approvedWorkspace($, workspace);
    for (const { index, part } of matches) {
      const source = typeof part.content === "string" ? numberedText(part.content) : undefined;
      const prepared = approved && source?.trim()
        ? await prepare($, options, source, next.signal, true, readFile.file) : undefined;
      if (prepared === undefined || next.signal.aborted) {
        content[index] = { ...part, content: WITHHELD_READ };
      } else if (prepared.replaceAll("\r\n", "\n") !== source) {
        content[index] = { ...part, content: PREPARED_SOURCE + prepared };
      }
    }
    for (const { key } of matches) pendingReads.delete(key);
    return next({ ...event, message: { ...event.message, content } });
  }).catch((_$, event, next) => {
    if (next.called || next.origin.plugin !== "engine") return next(event);
    const matches = pendingReadParts(event);
    if (!matches.length) return next(event);
    const content = [...event.message.content];
    for (const { index, part, key } of matches) {
      content[index] = { ...part, content: WITHHELD_READ };
      pendingReads.delete(key);
    }
    return next({ ...event, message: { ...event.message, content } });
  });

  on("tool.call", { tool: "Bash" }, async ($, event, next) => {
    if (!bashOutput || !await approvedWorkspace($, workspace)) return next(event);
    const result = await next(event);
    if (result.deny !== undefined) return result;
    const exitLine = exitCodeLine(result);
    const withheld = { deny: exitLine ? exitLine + "\n" + WITHHELD : WITHHELD };
    if (next.signal.aborted || !await approvedWorkspace($, workspace)) {
      return withheld;
    }
    if (result.isError) {
      if (!exitLine) return { deny: "Bash was denied, interrupted, or failed. Its output was withheld." };
      const source = result.text!.slice(exitLine.length).replace(/^\r?\n/u, "");
      const body = await prepare($, options, source, next.signal);
      if (body === undefined || next.signal.aborted) return withheld;
      const prepared = body.trim() ? exitLine + "\n" + body : exitLine;
      // Claude Code maps a custom typed Bash result to success even with isError.
      return prepared.length <= MAX_DENIAL_CHARS ? { deny: prepared } : withheld;
    }
    const bash = result.result;
    if (bash.isImage) return result;
    if (bash.interrupted || bash.backgroundTaskId || bash.structuredContent?.length
        || bash.rawOutputPath || bash.persistedOutputPath || result.context?.length) {
      return { deny: "Bash returned output outside the supported text result format." };
    }
    const [stdout, stderr] = await Promise.all([
      prepare($, options, bash.stdout, next.signal),
      prepare($, options, bash.stderr, next.signal),
    ]);
    if (stdout === undefined || stderr === undefined || next.signal.aborted) return withheld;
    if (stdout === bash.stdout && stderr === bash.stderr) return result;
    return { result: { ...bash, stdout, stderr } };
  }).catch(async ($, event, next) => {
    if (!bashOutput || !await approvedWorkspace($, workspace)) return next(event);
    // A catch continuation reads the settled result without running Bash again.
    const result = next.called ? await next(event) : undefined;
    if (result?.deny !== undefined) return result;
    const exitLine = result ? exitCodeLine(result) : "";
    return { deny: exitLine ? exitLine + "\n" + WITHHELD : WITHHELD };
  });
};
