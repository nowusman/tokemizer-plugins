// src/hosts/hook-cli.ts
import { pathToFileURL } from "node:url";

// src/hosts/command-recovery.ts
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection, createServer } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

// src/contract.ts
var MIN_AUTO_REMOTE_CHARS = 2e3;
var MAX_BYTES = 2e5;
var PREPARE_DEADLINE_MS = 3e3;
var PASTE_DEADLINE_MS = 8e3;
var RECHECK_AFTER_MS = 3e5;
var LOCAL_LOG_MAX_BYTES = 8192;
var LOCAL_LOG_MIN_SAVING = 0.2;
var CHROME_DIAGNOSTIC_MIN_CHARS = 800;
var CHROME_DIAGNOSTIC_MIN_LINES = 12;
var DEFAULT_INPUTS = ["output", "read", "recovery"];
var REASON_CODES = ["signed_out", "quota", "timeout", "offline", "too_large", "no_reduction", "unsupported", "paused", "error"];
var contract = {
  version: "0.2.5",
  constants: {
    MIN_AUTO_REMOTE_CHARS,
    MAX_BYTES,
    PREPARE_DEADLINE_MS,
    PASTE_DEADLINE_MS,
    RECHECK_AFTER_MS,
    LOCAL_LOG_MAX_BYTES,
    LOCAL_LOG_MIN_SAVING,
    CHROME_DIAGNOSTIC_MIN_CHARS,
    CHROME_DIAGNOSTIC_MIN_LINES
  },
  defaultInputs: DEFAULT_INPUTS,
  reasonCodes: REASON_CODES,
  notices: {
    signed_out: "Tokemizer is signed out.",
    quota: "Tokemizer paused: usage limit reached. Your tools keep working.",
    node: "Tokemizer needs Node.js 20+ for this tool. Everything else works as usual.",
    git: "Install Git to use Tokemizer workspace features in this repository.",
    withheld: "Tokemizer withheld this item.",
    confirm: "Confirm in your browser"
  },
  tools: {
    expand_context: "Read exact lines or find text in a shared source.",
    tokemizer: "Manage Tokemizer sign-in and workspace approval or check status.",
    search_workspace: "Find a literal error, stack frame or identifier in approved files, with paths, source versions and lines.",
    read_workspace_context: "Read an approved file by path as a prepared view, or exact line ranges from up to eight selections.",
    diff_workspace_file: "Review what changed in an approved file using its exact Git patch instead of a full read."
  },
  actions: ["sign_in", "on", "off", "revoke", "status"],
  statusFields: ["signed_in", "workspace", "strict", "best_effort_hold", "today_saved_tokens", "last_success", "missing"]
};

// src/hosts/command-recovery.ts
var hash = (s) => createHash("sha256").update(s).digest("hex");
var fail = () => new Error("Exact shell output is unavailable for this session.");
var sid = (s) => typeof s === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(s);
var hex = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
var TTL = 12e4;
var FRAME = 2 * MAX_BYTES + 4096;
var supported = { codex: "codex-shell-result", copilot: "copilot-shell-result", vscode: "copilot-shell-result", "gemini-cli": "gemini-shell-result" };
var tag = (k, s) => createHmac("sha256", k).update(s).digest("hex");
var equal = (a, b) => hex(a) && hex(b) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
async function context(s, id, pinned, localOnly = false) {
  if (!sid(id) || !Object.hasOwn(supported, s.host)) throw fail();
  const rec = await s.approvals.status(s.openedFolder), before = await s.auth.localIdentity();
  if (!before || !rec || rec.account !== before.account || rec.paused || !rec.inputs.includes("output") || !rec.inputs.includes("recovery")) throw fail();
  if (pinned && (pinned.account !== before.account || pinned.installationId !== before.installationId || pinned.approval !== JSON.stringify(rec))) throw fail();
  const grant = await (localOnly ? s.auth.localCredentials() : s.auth.credentials());
  if (grant?.account !== before.account || grant.installationId !== before.installationId) throw fail();
  const after = await s.auth.localIdentity(), latest = await s.approvals.status(s.openedFolder);
  if (after?.account !== before.account || after.installationId !== before.installationId || JSON.stringify(latest) !== JSON.stringify(rec)) throw fail();
  const token = grant.headers.Authorization ?? grant.headers["X-API-Key"];
  if (!token) throw fail();
  const domain = JSON.stringify(["tokemizer:hook-ram:v1", s.origin, s.host, id, resolve(s.openedFolder), before.account, before.installationId, rec]);
  const key = createHmac("sha256", token).update(domain).digest(), port = 4e4 + key.readUInt16BE(0) % 9e3;
  return { key, port, domain, account: before.account };
}
function line(socket, max, read) {
  let size = 0;
  const parts = [];
  const chunk = (b) => {
    size += b.length;
    if (size > max) {
      socket.destroy();
      return;
    }
    const end = b.indexOf(10);
    if (end < 0) {
      parts.push(b);
      return;
    }
    socket.off("data", chunk);
    if (end !== b.length - 1) {
      socket.destroy();
      return;
    }
    parts.push(b.subarray(0, end));
    try {
      read(Buffer.concat(parts).toString("ascii"));
    } catch {
      socket.destroy();
    }
  };
  socket.on("data", chunk);
}
function seal(k, n, data) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", k, iv);
  c.setAAD(Buffer.from(n));
  return Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]).toString("base64");
}
function unseal(k, n, v) {
  const b = Buffer.from(v, "base64");
  if (b.length < 29) throw fail();
  const c = createDecipheriv("aes-256-gcm", k, b.subarray(0, 12));
  c.setAAD(Buffer.from(n));
  c.setAuthTag(b.subarray(-16));
  return Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString("utf8");
}
async function offerShellRecovery(s, id, item, deadline, pinned) {
  if (!sid(id) || !hex(item.policy) || hash(item.text) !== item.source || item.cap !== supported[s.host] || Buffer.byteLength(item.text) > MAX_BYTES) return;
  if (!pinned) return;
  const ctx = await context(s, id, pinned).catch(() => void 0);
  if (!ctx || Date.now() >= deadline) return;
  const budget = Math.min(250, deadline - Date.now()), ref = "cmd:" + randomBytes(24).toString("hex");
  return new Promise((ok) => {
    const sock = createConnection({ host: "127.0.0.1", port: ctx.port });
    const finish2 = (v) => {
      clearTimeout(timer);
      sock.destroy();
      ok(v);
    };
    const timer = setTimeout(() => finish2(), budget);
    sock.on("error", () => finish2());
    sock.on("close", () => finish2());
    line(sock, 180, (hello) => {
      const [n, proof] = hello.split(":");
      if (!hex(n) || !equal(proof, tag(ctx.key, "hello:" + n))) return finish2();
      const capsule = { ...item, ref, expires: Date.now() + TTL };
      line(sock, 96, (ack) => finish2(equal(ack, tag(ctx.key, "accepted:" + n + ":" + ref)) ? ref : void 0));
      void context(s, id, pinned).then((now) => {
        if (sock.destroyed || Date.now() >= deadline || !now.key.equals(ctx.key)) return finish2();
        sock.write(seal(ctx.key, n, Buffer.from(JSON.stringify(capsule))) + "\n");
      }).catch(() => finish2());
    });
  });
}
var isCliRecoveryHost = (host) => host === "copilot" || host === "gemini-cli";
var cliId = (s, id) => hash(JSON.stringify(["tokemizer:cli-session:v1", s.host, id]));
var vaultId = hash("tokemizer:cli-ticket:v1");
var addr = (s) => 4e4 + parseInt(hash(JSON.stringify([s.origin, s.host, resolve(s.host === "copilot" ? homedir() : s.openedFolder)])).slice(0, 8), 16) % 9e3;
async function rendezvousKey(s, id) {
  if (s.host !== "copilot") return (await context(s, id, void 0, true)).key;
  const grant = await s.auth.localCredentials();
  const token = grant?.headers.Authorization ?? grant?.headers["X-API-Key"];
  if (!token || !grant) throw fail();
  return createHmac("sha256", token).update(JSON.stringify(["tokemizer:copilot-rendezvous:v1", s.origin, grant.account, grant.installationId, id])).digest();
}
var ticketPattern = /^cmd:proof:[a-f0-9]{48}$/;
var handlePattern = /^cmd:(?:list|[a-f0-9]{48})$/;
var maxReply = 14e4;
var maxRequest = 8 * MAX_BYTES + 8192;
var offerBudget = 650;
async function cliRequest(s, id, operation, deadline, signal, pinned) {
  if (!isCliRecoveryHost(s.host) || !hex(id) || signal?.aborted || Date.now() >= deadline) throw fail();
  const ctx = await context(s, id, pinned), key = await rendezvousKey(s, id);
  if (signal?.aborted || Date.now() >= deadline) throw fail();
  return new Promise((ok, no) => {
    const sock = createConnection({ host: "127.0.0.1", port: addr(s) });
    const timer = setTimeout(() => finish2(), Math.min(PREPARE_DEADLINE_MS, Math.max(0, deadline - Date.now())));
    let settled = false;
    const abort = () => finish2();
    function finish2(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      sock.destroy();
      if (result && !signal?.aborted) ok(result.value);
      else no(fail());
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return finish2();
    sock.on("error", () => finish2());
    sock.on("close", () => finish2());
    const nonce = randomBytes(32).toString("hex");
    line(sock, 132, (hello) => {
      const [peer, proof] = hello.split(":");
      if (!hex(peer) || hello.length !== 129 || !equal(proof, tag(key, "cli-peer:" + nonce + ":" + peer))) return finish2();
      const transcript = nonce + ":" + peer;
      line(sock, maxReply, (result) => {
        const decoded = JSON.parse(unseal(key, "cli-reply:" + transcript, result));
        if (decoded.ok === true) finish2(decoded);
        else finish2();
      });
      void context(s, id, pinned, true).then((current) => {
        if (!current.key.equals(ctx.key) || signal?.aborted || sock.destroyed || Date.now() >= deadline) return finish2();
        const request = { folder: resolve(s.openedFolder), domain: hash(ctx.domain), operation };
        sock.write(seal(key, "cli-request:" + transcript, Buffer.from(JSON.stringify(request))) + "\n");
      }).catch(() => finish2());
    });
    sock.once("connect", () => sock.write(id + ":" + nonce + "\n"));
  });
}
async function offerCliShellRecovery(s, id, item, deadline, pinned) {
  if (!sid(id) || !isCliRecoveryHost(s.host) || !hex(item.policy) || item.cap !== supported[s.host] || Buffer.byteLength(item.text) > MAX_BYTES || hash(item.text) !== item.source) return;
  const row = { ...item, ref: "cmd:" + randomBytes(24).toString("hex"), expires: Date.now() + TTL };
  try {
    const accepted = await cliRequest(s, cliId(s, id), { op: "store", row }, Math.min(deadline, Date.now() + offerBudget), void 0, pinned);
    return accepted === row.ref ? row.ref : void 0;
  } catch {
    return;
  }
}
async function mintGeminiRecoveryTicket(s, id, args, deadline) {
  if (s.host !== "gemini-cli" || !sid(id) || typeof args.handle !== "string" || !handlePattern.test(args.handle)) return;
  try {
    const ticket = await cliRequest(s, cliId(s, id), { op: "issue", args }, deadline);
    return typeof ticket === "string" && ticketPattern.test(ticket) ? ticket : void 0;
  } catch {
    return;
  }
}

// src/hosts/gemini-recovery-hook.ts
import { isAbsolute as isAbsolute2 } from "node:path";
var object = (x) => !!x && typeof x === "object" && !Array.isArray(x);
var recoveryHandle = /^cmd:(?:list|[a-f0-9]{48})$/;
var ticketHandle = /^cmd:proof:[a-f0-9]{48}$/;
var argsKeys = /* @__PURE__ */ new Set(["handle", "contains", "start_line", "end_line", "start_column", "end_column", "source_version"]);
var unavailable = { decision: "deny", reason: "Exact shell output is unavailable for this session." };
async function geminiRecoveryHook(raw, issue) {
  let input;
  try {
    input = JSON.parse(raw.toString("utf8"));
  } catch {
    return;
  }
  if (!object(input) || input.hook_event_name !== "BeforeTool") return;
  if (input.tool_name !== "mcp_tokemizer_expand_context") return {};
  const context2 = input.mcp_context;
  if (!object(context2) || context2.server_name !== "tokemizer" || context2.tool_name !== "expand_context") return {};
  const args = input.tool_input;
  if (!object(args) || !Object.hasOwn(args, "handle") || typeof args.handle !== "string" || !args.handle.startsWith("cmd:")) return {};
  if (!recoveryHandle.test(args.handle) || Object.keys(args).some((key) => !argsKeys.has(key))) return unavailable;
  const cwd = input.cwd, id = input.session_id;
  if (typeof cwd !== "string" || !isAbsolute2(cwd) || cwd.includes("\0") || typeof id !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(id)) return unavailable;
  const ticket = await issue(cwd, id, args).catch(() => void 0);
  if (!ticket || !ticketHandle.test(ticket)) return unavailable;
  return { suppressOutput: true, hookSpecificOutput: { tool_input: { ...args, handle: ticket } } };
}

// src/hosts/hook-dispatch.ts
import { isAbsolute as isAbsolute3, relative, resolve as resolve2, sep } from "node:path";
import { createHash as createHash3 } from "node:crypto";

// src/api.ts
var hash2 = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
var integer = (x) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
var name = (s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
function object2(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
}
function cardProjection(d, h, released = false) {
  const receipt = object2(d.preparation_receipt);
  if (receipt.schema_version !== 1) return {};
  const proof = {};
  for (const k of ["schema_version", "input_tokens", "permitted_tokens", "delivered_tokens", "saved_tokens"])
    if (integer(receipt[k])) proof[k] = receipt[k];
  for (const k of ["draft_request_id", "operation_id", "source_version", "policy_version"])
    if (hash2(receipt[k])) proof[k] = receipt[k];
  for (const k of ["status", "reason", "tokenizer", "representation"])
    if (typeof receipt[k] === "string" && /^[A-Za-z0-9._:-]{1,96}$/.test(receipt[k])) proof[k] = receipt[k];
  if (typeof receipt.estimated === "boolean") proof.estimated = receipt.estimated;
  const cardResult = { status: released ? "optimized" : "no_reduction", preparation_receipt: proof };
  for (const k of ["original_tokens", "privacy_normalized_tokens", "optimized_tokens", "token_savings", "redaction_count"])
    if (integer(d[k])) cardResult[k] = d[k];
  for (const [k, header] of [["policy_version", "X-Tokemizer-Policy-Version"], ["copy_version", "X-Tokemizer-Draft-Copy-Version"]]) {
    const v = d[k] ?? h.get(header);
    if (hash2(v)) cardResult[k] = v;
  }
  if (released) cardResult.optimized_output = d.optimized_output;
  return { cardResult };
}
var AgentApiError = class extends Error {
  constructor(reason, denied = false) {
    super(reason);
    this.reason = reason;
    this.denied = denied;
  }
};
function saved(headers) {
  const h = headers.get("X-Tokemizer-Saved-Today");
  if (h === null || !/^\d+$/.test(h) || !integer(Number(h))) throw new AgentApiError("unsupported", true);
  return Number(h);
}
function paused(headers) {
  return (headers.get("X-Tokemizer-Paused") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}
function rejected(status, body) {
  const d = object2(body.detail ?? body);
  if (body.original_available === false || object2(body.preparation_receipt).representation === "redacted" || d.original_available === false || object2(d.preparation_receipt).representation === "redacted") return new AgentApiError("error", true);
  if (["privacy_conflict", "unsafe_input", "policy_changed", "operation_conflict", "local_reduction_rejected"].includes(String(d.reason))) {
    return new AgentApiError("error", true);
  }
  if (d.reason === "paused") return new AgentApiError("paused");
  if (d.reason === "expired") return new AgentApiError("timeout", true);
  if (status === 401 || status === 403) return new AgentApiError("signed_out");
  if (status === 402) return new AgentApiError("quota");
  if (status === 408 || status === 504) return new AgentApiError("timeout");
  return new AgentApiError("error", d.status === "blocked" || [404, 409, 422].includes(status));
}
function digestText(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then((buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join(""));
}
function createAgentTransport(io, options) {
  const origin = new URL(options.origin);
  if (origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash || !(origin.protocol === "https:" || origin.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname)) || !name(options.host) || !options.credential.value.trim()) throw new AgentApiError("unsupported");
  const oauth = options.credential.kind === "bearer";
  const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
  const headers = new Headers({ "X-Tokemizer-Client": options.host + "/" + contract.version });
  headers.set(oauth ? "Authorization" : "X-API-Key", (oauth ? "Bearer " : "") + options.credential.value);
  return (target2, init, signal) => {
    const u = new URL(target2, origin);
    if (u.origin !== origin.origin || u.username || u.password || u.hash || !(u.pathname === endpoint || u.pathname === endpoint + "/commit") || [...u.searchParams].some(([k, v]) => k === "site" ? !name(v) : !["commit", "remove_pii"].includes(k) || !["true", "false"].includes(v))) {
      throw new AgentApiError("unsupported", true);
    }
    const h = new Headers(headers);
    if (init.body !== void 0) h.set("Content-Type", "application/json");
    return io.fetch(u, {
      method: init.method,
      body: init.body,
      headers: h,
      signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit"
    });
  };
}
function createAgentApi(io, options) {
  const fetchDraft = createAgentTransport(io, options);
  const oauth = options.credential.kind === "bearer";
  const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
  async function request(path2, deadlineAt, body, capability, caller) {
    const cancelled = () => {
      if (caller?.aborted) throw new AgentApiError("timeout", true);
    };
    cancelled();
    const remaining = Math.floor(deadlineAt - io.now());
    if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 2147483647) throw new AgentApiError("timeout");
    const timeout = AbortSignal.timeout(remaining);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    let response, data = {};
    try {
      response = await fetchDraft(endpoint + path2, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : void 0 }, signal);
      if (response.status !== 204) {
        const raw = await response.text();
        try {
          data = object2(JSON.parse(raw));
        } catch {
        }
      }
    } catch {
      if (response?.ok) throw new AgentApiError(signal.aborted ? "timeout" : "unsupported", true);
      if (response) {
        const error2 = rejected(response.status, {});
        if (error2.denied) throw error2;
        cancelled();
        throw error2;
      }
      cancelled();
      throw new AgentApiError(signal.aborted ? "timeout" : "offline");
    }
    if (!response.ok) {
      const error2 = rejected(response.status, data);
      if (error2.denied) throw error2;
      cancelled();
      throw error2;
    }
    cancelled();
    if (capability && paused(response.headers).includes(capability)) {
      if (data.original_available === false || object2(data.preparation_receipt).representation === "redacted" || data.status === "blocked")
        throw new AgentApiError("paused", true);
      throw new AgentApiError("paused");
    }
    return { response, data };
  }
  return {
    async access(deadlineAt = io.now() + PREPARE_DEADLINE_MS, removePii, signal) {
      const { response } = await request("?commit=true" + (removePii === void 0 ? "" : "&remove_pii=" + String(removePii)), deadlineAt, void 0, void 0, signal);
      const h = response.headers, account = h.get("X-Tokemizer-Account"), policyVersion = h.get("X-Tokemizer-Policy-Version"), copyVersion = h.get("X-Tokemizer-Draft-Copy-Version"), localProfile = h.get("X-Tokemizer-Local-Log-Profile");
      if (response.status !== 204 || !hash2(account) || !hash2(policyVersion) || !hash2(copyVersion)) throw new AgentApiError("unsupported");
      return { account, policyVersion, copyVersion, savedToday: saved(h), paused: paused(h), ...localProfile && { localProfile } };
    },
    async prepare(input) {
      const { operationId, capability, deadlineAt, text } = input;
      if (input.policy !== void 0 && !["context", "strict_shrink"].includes(input.policy) || input.removePii !== void 0 && typeof input.removePii !== "boolean" || input.representation && input.policy === "strict_shrink" || !hash2(operationId) || !name(capability) || !text.trim() || text.includes("\0") || (input.representation === "outline" ? input.exact || !["python", "typescript", "tsx"].includes(input.language ?? "") : input.representation !== void 0 || input.language !== void 0))
        return { kind: "failed", reason: "unsupported" };
      if (new TextEncoder().encode(text).length > MAX_BYTES) return { kind: "failed", reason: "too_large" };
      if (input.budget !== void 0 && (!integer(input.budget) || input.budget < 1 || input.budget > 32768))
        return { kind: "failed", reason: "unsupported" };
      try {
        const { data, response } = await request("", deadlineAt, {
          prompt: text,
          deferred_delivery: true,
          draft_request_id: operationId,
          draft_policy: input.policy ?? "context",
          capability,
          ...input.removePii !== void 0 && { remove_pii: input.removePii },
          ...input.representation && { representation: input.representation, language: input.language },
          ...input.exact && { content_hint: "pure_code" },
          ...input.budget && { max_delivered_tokens: input.budget },
          ...!oauth && {
            pre_send: true,
            prompt_retention: false,
            optimization_mode: "conservative",
            compression_contract: "equivalent_compression",
            deadline_ms: Math.max(25, Math.floor(deadlineAt - io.now()))
          }
        }, capability, input.signal);
        const r = object2(data.preparation_receipt);
        const matches = r.draft_request_id === operationId && hash2(r.policy_version);
        if (data.status === "optimized" && !("optimized_output" in data) && data.operation_id === operationId && matches && hash2(r.operation_id) && hash2(r.source_version) && (r.representation !== "original" || r.source_version === await digestText(text)) && r.status === "optimized" && integer(r.saved_tokens) && r.saved_tokens > 0 && typeof data.release_token === "string" && data.release_token && typeof data.original_available === "boolean" && r.representation === (data.original_available ? "original" : "redacted")) {
          if (input.signal?.aborted) throw new AgentApiError("timeout", true);
          return {
            kind: "sealed",
            operationId,
            releaseToken: data.release_token,
            originalAvailable: data.original_available,
            savedTokens: r.saved_tokens,
            policyVersion: r.policy_version,
            sourceVersion: r.source_version,
            receiptOperation: r.operation_id
          };
        }
        if (data.status === "no_reduction" || data.status === "unchanged") {
          if (r.representation === "redacted" || data.original_available === false)
            return { kind: "blocked", reason: "no_reduction" };
          const permission = r.reason === "original_available" ? r.delivered_tokens === 0 : data.status === "unchanged" && ["kept_exact", "no_safe_reduction"].includes(String(r.reason)) && r.delivered_tokens === r.permitted_tokens;
          const originalPermitted = permission && matches && r.schema_version === 1 && r.status === "unchanged" && r.representation === "original" && r.saved_tokens === 0 && integer(r.input_tokens) && r.input_tokens > 0 && r.permitted_tokens === r.input_tokens && hash2(r.operation_id) && r.source_version === await digestText(text) && data.original_available !== false && (!("optimized_output" in data) || data.optimized_output === text);
          if (input.signal?.aborted) throw new AgentApiError("timeout", true);
          return { kind: "no_reduction", originalPermitted, ...originalPermitted && cardProjection(data, response.headers) };
        }
        return { kind: "blocked", reason: data.status === "blocked" ? "error" : "unsupported" };
      } catch (e) {
        const err = e instanceof AgentApiError ? e : new AgentApiError("error");
        return { kind: err.denied ? "blocked" : "failed", reason: err.reason };
      }
    },
    async commit(operationId, input) {
      const { sealed, local, capability, deadlineAt } = input;
      if (!hash2(operationId) || !name(capability) || !sealed && !local || sealed && sealed.operationId !== operationId) return { kind: "denied", reason: "unsupported" };
      try {
        let receipt;
        if (local) {
          const { profile, policy_version, input_tokens, delivered_tokens, input_bytes, input_sha256, output_sha256 } = local.receipt;
          if (!hash2(policy_version) || !hash2(input_sha256) || !hash2(output_sha256) || !integer(input_tokens) || !integer(delivered_tokens) || !integer(input_bytes) || !(delivered_tokens > 0 && delivered_tokens < input_tokens && input_tokens <= input_bytes) || await digestText(local.text) !== output_sha256) return { kind: "denied", reason: "unsupported" };
          receipt = { profile, policy_version, input_tokens, delivered_tokens, input_bytes, input_sha256, output_sha256 };
        }
        const { data, response } = await request("/commit", deadlineAt, {
          operation_id: operationId,
          capability,
          ...sealed && { release_token: sealed.releaseToken },
          ...receipt && { local: receipt }
        }, capability, input.signal);
        const r = object2(data.preparation_receipt), h = response.headers;
        if (sealed) {
          if (data.status !== "optimized" || r.status !== "optimized" || r.draft_request_id !== operationId || r.policy_version !== sealed.policyVersion || h.get("X-Tokemizer-Policy-Version") !== sealed.policyVersion || !hash2(sealed.sourceVersion) || r.source_version !== sealed.sourceVersion || !hash2(sealed.receiptOperation) || r.operation_id !== sealed.receiptOperation || r.representation !== (sealed.originalAvailable ? "original" : "redacted") || r.saved_tokens !== sealed.savedTokens || typeof data.optimized_output !== "string" || !data.optimized_output.trim())
            return { kind: "denied", reason: "unsupported" };
          return { kind: "released", text: data.optimized_output, savedToday: saved(h), ...cardProjection(data, h, true) };
        }
        if (!local || data.status !== "committed" || h.get("X-Tokemizer-Policy-Version") !== local.receipt.policy_version)
          return { kind: "denied", reason: "unsupported" };
        return { kind: "released", text: local.text, savedToday: saved(h) };
      } catch (e) {
        const err = e instanceof AgentApiError ? e : new AgentApiError("error");
        const transient = !err.denied && ["offline", "timeout", "error"].includes(err.reason);
        return { kind: transient ? "failed" : "denied", reason: err.reason };
      }
    }
  };
}

// src/auth.ts
var SCOPES = "context:read draft:prepare offline_access";
var DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
var RESOURCE = "/api/mcp/agent";
var ACCOUNT = /^[a-f0-9]{64}$/;
var GRACE_MS = 3e4;
var fail2 = (reason) => new Error("Tokemizer sign-in: " + reason);
var nonempty = (v) => typeof v === "string" && v.length > 0 && !/[\x00-\x20\x7f]/.test(v);
var positive = (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
function installId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
}
function baseOrigin(value) {
  const url = new URL(value);
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw fail2("invalid service origin");
  return url.origin;
}
function session(saved2) {
  return {
    account: saved2.account,
    installationId: saved2.installation_id,
    headers: "api_key" in saved2 ? { "X-API-Key": saved2.api_key } : { Authorization: "Bearer " + saved2.access_token }
  };
}
function rotated(data, common, now) {
  const scopes = typeof data.scope === "string" ? data.scope.split(" ") : [];
  if (!nonempty(data.access_token) || !nonempty(data.refresh_token) || !positive(data.expires_in) || String(data.token_type).toLowerCase() !== "bearer" || !["draft:prepare", "context:read"].every((s) => scopes.includes(s)) || !scopes.every((s) => SCOPES.split(" ").includes(s))) throw fail2("invalid token response");
  return {
    ...common,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: now + data.expires_in * 1e3
  };
}
function createHostAuth(options) {
  const { io, store, host } = options;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(host)) throw fail2("invalid host");
  const origin = baseOrigin(options.origin), resource = origin + RESOURCE, oauth = resource + "/oauth";
  const client = "tokemizer-" + host;
  const sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  async function request(url, init) {
    try {
      return await io.fetch(url, {
        ...init,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(8e3)
      });
    } catch {
      throw fail2("connection unavailable");
    }
  }
  const clientHeader = { "X-Tokemizer-Client": host + "/0.2.5" };
  const form = (path2, fields) => request(oauth + path2, {
    method: "POST",
    headers: { ...clientHeader, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, client_id: client, resource }).toString()
  });
  async function data(r) {
    try {
      const d = await r.json();
      if (d && typeof d === "object" && !Array.isArray(d)) return d;
    } catch {
    }
    throw fail2("invalid server response");
  }
  async function accountOf(headers, key) {
    const res = await request(
      key ? origin + "/api/v1/optimize" : resource + "/drafts",
      { method: "GET", headers: { ...clientHeader, ...headers } }
    );
    const account = res.headers.get("X-Tokemizer-Account");
    if (!res.ok || !account || !ACCOUNT.test(account)) throw fail2("could not verify account");
    return account;
  }
  async function read() {
    const raw = await store.read();
    if (raw === null) return null;
    let d;
    try {
      d = JSON.parse(raw);
    } catch {
      throw fail2("invalid local credential");
    }
    if (!d || d.origin !== origin || d.client_id !== client) throw fail2("credential belongs to another service or host");
    if (!/^[a-f0-9]{32}$/.test(d.installation_id) || !ACCOUNT.test(d.account) || !(nonempty(d.api_key) ? !("access_token" in d || "refresh_token" in d) : nonempty(d.access_token) && nonempty(d.refresh_token) && positive(d.expires_at))) throw fail2("invalid local credential");
    return d;
  }
  const fresh = (s) => "api_key" in s || s.expires_at > io.now() + GRACE_MS;
  async function refreshLocked(s) {
    const res = await form("/token", {
      grant_type: "refresh_token",
      refresh_token: s.refresh_token,
      installation_id: s.installation_id
    });
    const d = await data(res);
    if (!res.ok) {
      if (res.status === 400 && d.error === "invalid_grant") {
        await store.clear();
        return null;
      }
      throw fail2("could not refresh grant");
    }
    const next = rotated(d, s, io.now());
    await store.write(JSON.stringify(next));
    return next;
  }
  return {
    /** No refresh, request, token, or content leaves the host during local eligibility. */
    async localIdentity() {
      const s = await read();
      return s ? { account: s.account, installationId: s.installation_id } : null;
    },
    async signIn() {
      const previous = await store.read(), installation_id = installId();
      const res = await form("/device_authorization", { scope: SCOPES, installation_id });
      if (!res.ok) throw fail2("device authorization unavailable");
      const d = await data(res);
      if (!nonempty(d.device_code) || !nonempty(d.user_code) || !nonempty(d.verification_uri_complete) || !positive(d.expires_in) || d.interval !== void 0 && !positive(d.interval)) throw fail2("invalid device response");
      const url = new URL(d.verification_uri_complete);
      if (url.origin !== origin || url.username || url.password) throw fail2("unexpected verification site");
      const expires = io.now() + d.expires_in * 1e3;
      let interval = (typeof d.interval === "number" ? d.interval : 5) * 1e3;
      io.notify("Enter the Tokemizer sign-in code: " + d.user_code);
      await io.openUrl(url.href);
      while (io.now() + interval < expires) {
        await sleep(interval);
        if (io.now() >= expires) break;
        const r = await form("/token", { grant_type: DEVICE_GRANT, device_code: d.device_code, installation_id });
        const reply = await data(r);
        if (r.ok) {
          const grant = rotated(reply, { client_id: client, origin, installation_id, account: "" }, io.now());
          grant.account = await accountOf({ Authorization: "Bearer " + grant.access_token }, false);
          await store.locked(async () => {
            if (await store.read() !== previous) throw fail2("sign-in changed while approving; retry");
            await store.write(JSON.stringify(grant));
          });
          return;
        }
        if (r.status === 400 && reply.error === "authorization_pending") continue;
        if ((r.status === 400 || r.status === 429) && reply.error === "slow_down") {
          interval += 5e3;
          continue;
        }
        throw fail2(reply.error === "access_denied" ? "authorization declined" : reply.error === "expired_token" ? "authorization expired" : "device grant unsuccessful");
      }
      throw fail2("authorization expired");
    },
    /** User-entered, masked by the host UI; never a model-callable text parameter. */
    async saveApiKey(key) {
      if (!nonempty(key)) throw fail2("invalid API key");
      const account = await accountOf({ "X-API-Key": key }, true);
      const entry = { origin, client_id: client, installation_id: installId(), account, api_key: key };
      await store.locked(() => store.write(JSON.stringify(entry)));
    },
    /** Local handshakes can check a fresh grant without triggering a refresh. */
    async localCredentials() {
      const entry = await read();
      return entry && fresh(entry) ? session(entry) : null;
    },
    async credentials() {
      const entry = await read();
      if (!entry || fresh(entry)) return entry ? session(entry) : null;
      return store.locked(async () => {
        const current = await read();
        if (!current) return null;
        const active = "api_key" in current || fresh(current) ? current : await refreshLocked(current);
        return active ? session(active) : null;
      });
    },
    async signOut() {
      await store.locked(async () => {
        const s = await read();
        if (!s) return;
        try {
          if ("api_key" in s) return;
          const active = fresh(s) ? s : await refreshLocked(s);
          if (!active) return;
          const r = await request(oauth + "/disconnect", {
            method: "POST",
            headers: { ...clientHeader, Authorization: "Bearer " + active.access_token }
          });
          if (!r.ok && r.status !== 401) throw fail2("revocation unconfirmed");
        } catch {
          throw fail2("signed out locally; remote revocation unconfirmed");
        } finally {
          await store.clear();
        }
      });
    }
  };
}

// src/approval.ts
var WORKSPACE_INPUTS = [...DEFAULT_INPUTS, "prompt", "skill", "mention"];
var error = () => new Error("Workspace approval could not be verified.");
var match = (a, b) => !!a && !!b && a.account === b.account && a.installationId === b.installationId;
var isInput = (v) => WORKSPACE_INPUTS.includes(v);
function choices(s) {
  const src = s.inputs ?? DEFAULT_INPUTS;
  if (!Array.isArray(src) || !src.length || !src.every(isInput) || s.strict !== void 0 && typeof s.strict !== "boolean") throw error();
  return { inputs: [...new Set(src)].sort(), strict: s.strict === true };
}
function records(raw) {
  if (raw === null) return [];
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    throw error();
  }
  if (!Array.isArray(value) || value.some((r) => !r || typeof r.root !== "string" || !r.root || typeof r.account !== "string" || !r.account || !Array.isArray(r.inputs) || !r.inputs.length || !r.inputs.every(isInput) || typeof r.strict !== "boolean" || typeof r.paused !== "boolean" || "revision" in r && (typeof r.revision !== "string" || !/^[0-9a-f]{32}$/.test(r.revision)))) throw error();
  const keys = value.map((r) => JSON.stringify([r.account, r.root]));
  if (new Set(keys).size !== keys.length) throw error();
  return value;
}
var digest = (s) => Array.from(new Uint8Array(s), (byte) => byte.toString(16).padStart(2, "0")).join("");
var newRevision = () => digest(crypto.getRandomValues(new Uint8Array(16)).buffer);
var basename = (root) => {
  const name2 = root.split(/[/\\]/).filter(Boolean).pop() ?? "Workspace";
  if (/[:\p{C}]/u.test(name2) || name2 === "." || name2 === ".." || name2.length > 255) return "Workspace";
  return name2;
};
function positive2(n) {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}
function createWorkspaceApprovals(c) {
  const url = new URL(c.origin), origin = url.origin;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw error();
  const endpoint = origin + "/api/mcp/agent/oauth/workspace_confirmation";
  const sleep = c.sleep ?? ((ms) => new Promise((ok) => setTimeout(ok, ms)));
  const reminders = /* @__PURE__ */ new Set();
  async function context2(folder) {
    const id = await c.identity();
    if (!id) return null;
    const root = await c.canonicalRoot(folder);
    if (!root || /[\r\n\x00]/.test(root)) throw error();
    const all = records(await c.store.read());
    const record = all.find((r) => r.root === root && r.account === id.account && r.revision !== void 0);
    return { root, id, record: record ?? null };
  }
  async function update(folder, expected, transform, compare = false) {
    return c.store.locked(async () => {
      const fresh = await context2(folder);
      if (!fresh || !match(fresh.id, expected.id) || fresh.root !== expected.root || compare && JSON.stringify(fresh.record) !== JSON.stringify(expected.record)) throw error();
      const all = records(await c.store.read()).filter((r) => r.root !== fresh.root || r.account !== fresh.id.account);
      const record = transform(fresh.record);
      if (record) all.push(record);
      await c.store.write(JSON.stringify(all));
    });
  }
  const grant = (s, sel) => ({ root: s.root, account: s.id.account, inputs: [...sel.inputs], strict: sel.strict, paused: false, revision: newRevision() });
  async function post(path2, payload, id) {
    const auth = await c.session();
    if (!match(auth, id) || !auth?.headers.Authorization?.startsWith("Bearer ")) throw error();
    return c.io.fetch(endpoint + path2, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: { Authorization: auth.headers.Authorization, "Content-Type": "application/json", "X-Tokemizer-Client": c.host + "/0.2.5" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8e3)
    });
  }
  async function change(folder, action) {
    const s = await context2(folder);
    if (!s) return false;
    if (!s.record) return false;
    await update(folder, s, (old) => {
      if (!old) throw error();
      if (action === "revoke") return null;
      const paused2 = action === "pause";
      return old.paused === paused2 ? old : { ...old, paused: paused2, revision: newRevision() };
    }, true);
    return true;
  }
  return {
    async status(folder) {
      return (await context2(folder))?.record ?? null;
    },
    async isAllowed(folder, input) {
      try {
        const s = await context2(folder);
        return !!s?.record && !s.record.paused && s.record.inputs.includes(input);
      } catch {
        return false;
      }
    },
    /** Only the trusted host's native user-interaction callback may approve. No model field for 'approved'. */
    async approveWithPrompt(folder, selection, prompt) {
      const s = await context2(folder);
      if (!s) return false;
      const sel = choices(selection);
      if (await prompt(grant(s, sel)) !== true) return false;
      await update(folder, s, () => grant(s, sel), true);
      return true;
    },
    async startBrowserApproval(folder, selection = {}) {
      const s = await context2(folder);
      if (!s) throw error();
      const sel = choices(selection), nonce = digest(crypto.getRandomValues(new Uint8Array(16)).buffer);
      const scope_hash = digest(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([nonce, s.root, sel.inputs, sel.strict]))));
      const response = await post("", { installation_id: s.id.installationId, scope_hash, workspace_name: basename(s.root), ...sel }, s.id);
      if (!response.ok) throw error();
      const d = await response.json(), verification = new URL(d.verification_uri_complete);
      if (verification.origin !== origin || verification.username || verification.password || typeof d.confirmation_code !== "string" || !d.confirmation_code || !positive2(d.expires_in) || !positive2(d.interval)) throw error();
      const expires = c.io.now() + Math.min(d.expires_in, 600) * 1e3, delay = d.interval * 1e3;
      await c.io.openUrl(verification.href);
      let started = false;
      return { message: contract.notices.confirm, async waitForDecision() {
        if (started) throw error();
        started = true;
        while (c.io.now() + delay < expires) {
          await sleep(delay);
          if (c.io.now() >= expires) return false;
          const r = await post("/poll", { confirmation_code: d.confirmation_code, installation_id: s.id.installationId }, s.id);
          const proof = await r.json();
          if (r.status === 400 && proof.error === "authorization_pending") continue;
          if (!r.ok || proof.approved !== true) return false;
          if (proof.account !== s.id.account || proof.installation_id !== s.id.installationId || proof.scope_hash !== scope_hash) throw error();
          await update(folder, s, () => grant(s, sel), true);
          return true;
        }
        return false;
      } };
    },
    pause: (folder) => change(folder, "pause"),
    resume: (folder) => change(folder, "resume"),
    revoke: (folder) => change(folder, "revoke"),
    /** Automatic hooks must never call this with a UI callback; use their session-start notice instead. */
    async shouldOfferApproval(folder) {
      const s = await context2(folder);
      if (!s || s.record) return false;
      const key = JSON.stringify([s.id.account, s.root]);
      if (reminders.has(key)) return false;
      reminders.add(key);
      return true;
    }
  };
}

// src/workspace.ts
var FILE_CAP = 2e6;
var SCAN_CAP = 5e7;
var OMIT = /^(?:\.git|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.docker|\.env.*|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials.*|secrets\..*|.*\.tfstate.*|.*\.tfvars|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ovpn)|\.venv|build|dist|node_modules|vendor|__pycache__)$/i;
function relativeWorkspacePath(name2) {
  if (typeof name2 !== "string" || name2.includes("\\") || name2.split("/").some((part) => !part || part === "." || part === ".." || part !== part.replace(/[ .]+$/, "") || /[:\p{C}\p{Zl}\p{Zp}]/u.test(part) || OMIT.test(part))) {
    throw new Error("Choose a shared file relative to the workspace.");
  }
  return name2;
}
var WorkspaceSkip = class extends Error {
  code = "TOKEMIZER_WORKSPACE_SKIP";
};
var isSkip = (e) => e instanceof Error && e.code === "TOKEMIZER_WORKSPACE_SKIP";
var fail3 = (s) => {
  throw new Error(s);
};
function decode(raw) {
  if (raw.includes(0)) throw new WorkspaceSkip("Workspace inputs must be UTF-8 text.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    throw new WorkspaceSkip("Workspace inputs must be UTF-8 text.");
  }
}
async function version(raw) {
  const digest2 = await crypto.subtle.digest("SHA-256", new Uint8Array(raw));
  return Array.from(new Uint8Array(digest2), (b) => b.toString(16).padStart(2, "0")).join("");
}
function lines(text) {
  return text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
}
function clip(text, first, last, max) {
  const all = lines(text);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > all.length || last - first >= max) fail3("Choose a valid exact line range.");
  return { text: all.slice(first - 1, last).join(""), start_line: first, end_line: last, line_count: all.length };
}
function eligible(name2) {
  try {
    relativeWorkspacePath(name2);
    return true;
  } catch {
    return false;
  }
}
function createWorkspace(io, openedRoot, authorize) {
  async function check(scope, input) {
    if (scope.kind === "missing_git") fail3("Install Git to use Tokemizer workspace features in this repository.");
    const grant = await authorize(scope, input);
    const age = io.now() - grant.validatedAt;
    if (grant.allowed !== true || !Number.isFinite(age) || age < 0 || age >= RECHECK_AFTER_MS)
      fail3("Workspace access needs a current approval.");
  }
  async function begin(input) {
    const scope = await io.scope(openedRoot);
    await check(scope, input);
    return scope;
  }
  async function snapshot(scope, name2, patch = false, staged = false) {
    name2 = relativeWorkspacePath(name2);
    if (patch && scope.kind !== "git") fail3("Git history is unavailable.");
    const raw = patch ? await io.patch(scope, name2, staged, MAX_BYTES) : await io.read(scope, name2, MAX_BYTES);
    const text = decode(raw);
    return { path: name2, source_version: await version(raw), text };
  }
  async function finish2(scope, input, paths) {
    const fresh = await io.scope(openedRoot);
    if (fresh.kind !== scope.kind || fresh.root !== scope.root || fresh.approvalRoot !== scope.approvalRoot) fail3("Workspace scope changed.");
    await io.recheck?.(scope, [...new Set(paths)]);
    await check(fresh, input);
  }
  return {
    async capabilities() {
      const scope = await io.scope(openedRoot);
      if (scope.kind === "missing_git")
        return { read: false, search: false, diff: false, missing: "git" };
      await check(scope, "read");
      return { read: true, search: true, diff: scope.kind === "git" };
    },
    async read(name2) {
      const scope = await begin("read"), result = await snapshot(scope, name2);
      const lang = { py: "python", ts: "typescript", tsx: "tsx" }[name2.split(".").pop()?.toLowerCase()];
      if (lang && result.text.length >= MIN_AUTO_REMOTE_CHARS) {
        result.language = lang;
        result.representation = "outline";
      }
      await finish2(scope, "read", [name2]);
      return result;
    },
    async ranges(request) {
      if (!request.length || request.length > 8) fail3("Choose one to eight ranges.");
      const scope = await begin("read"), cache = /* @__PURE__ */ new Map();
      const result = [];
      let bytes = 0;
      for (const r of request) {
        let src = cache.get(r.path);
        if (!src) {
          src = await snapshot(scope, r.path);
          cache.set(r.path, src);
        }
        if (r.version !== void 0 && r.version !== src.source_version) fail3("Workspace source version changed.");
        const range = clip(src.text, r.first, r.last, 100);
        bytes += new TextEncoder().encode(range.text).length;
        if (bytes > MAX_BYTES) fail3("Workspace source ranges exceed the budget.");
        result.push({ path: r.path, source_version: src.source_version, ...range });
      }
      await finish2(scope, "read", [...cache.keys()]);
      return result;
    },
    async recover(name2, expected, first, last, patch = false, staged = false) {
      const scope = await begin("recovery"), src = await snapshot(scope, name2, patch, staged);
      if (src.source_version !== expected) fail3("Workspace source version changed.");
      const excerpt = clip(src.text, first, last, 40).text;
      if (new TextEncoder().encode(excerpt).length > 8e3) fail3("Choose a smaller exact line range.");
      await finish2(scope, "recovery", [name2]);
      return excerpt;
    },
    async diff(name2, staged = false) {
      const scope = await begin("read"), src = await snapshot(scope, name2, true, staged);
      await finish2(scope, "read", [name2]);
      return src;
    },
    async search(query, { limit = 25, cursor, within = "" } = {}) {
      if (!query.trim() || query.length > 128 || /[\r\n\0]/.test(query) || !Number.isSafeInteger(limit) || limit < 1 || limit > 25) fail3("Choose a short literal and a bounded page.");
      if (within) relativeWorkspacePath(within);
      if (cursor) {
        relativeWorkspacePath(cursor.path);
        if (!Number.isSafeInteger(cursor.line) || cursor.line < 1) fail3("Invalid cursor.");
      }
      const scope = await begin("read");
      const names = [...new Set(await io.list(scope, within))].filter((p) => eligible(p) && (!within || p === within || p.startsWith(within + "/")) && (!cursor || p >= cursor.path)).sort();
      const groups = [];
      let remaining = limit, scanned = 0, next = null;
      outer: for (let pos = 0; pos < names.length; ) {
        const slots = Math.min(16, Math.floor((SCAN_CAP - scanned) / FILE_CAP));
        if (!slots) {
          next = { path: names[pos], line: 1 };
          break;
        }
        const fast = !!io.screen && pos >= 16 && names.length - pos >= 1024;
        const batch = names.slice(pos, pos + (fast ? 2e4 : slots));
        const pre = fast ? await io.screen(scope, batch, query, FILE_CAP, SCAN_CAP - scanned) : void 0;
        const count = pre?.count ?? batch.length;
        if (pre) scanned += pre.bytes;
        const reads = pre ? void 0 : await Promise.all(batch.map(async (name2) => {
          try {
            return await io.read(scope, name2, FILE_CAP);
          } catch (e) {
            if (isSkip(e)) return null;
            throw e;
          }
        }));
        pos += count;
        for (let j = 0; j < count; j++) {
          const name2 = batch[j], raw = pre ? pre.hits.get(j) : reads[j];
          if (!raw) continue;
          if (!pre) scanned += raw.length;
          let text;
          try {
            text = decode(raw);
          } catch (e) {
            if (isSkip(e)) continue;
            throw e;
          }
          if (!text.includes(query)) continue;
          const all = lines(text), snippets = [];
          for (let i = cursor?.path === name2 ? cursor.line - 1 : 0; i < all.length; i++) {
            const line2 = all[i].replace(/[\r\n]+$/, ""), at = line2.indexOf(query);
            if (at < 0) continue;
            if (!remaining) {
              next = { path: name2, line: i + 1 };
              if (snippets.length) groups.push({ path: name2, source_version: await version(raw), snippets });
              break outer;
            }
            const start = Math.max(0, at - 96);
            snippets.push({ line: i + 1, text: line2.slice(start, start + 256) });
            remaining--;
          }
          if (snippets.length) groups.push({ path: name2, source_version: await version(raw), snippets });
        }
        if (count < batch.length) {
          next = { path: batch[count], line: 1 };
          break;
        }
      }
      await finish2(scope, "read", groups.map((g) => g.path));
      return { groups, next_cursor: next };
    }
  };
}

// src/hosts/node.ts
import { execFile } from "node:child_process";
import { lstat as lstat3, open as open3, readFile as readFile2, rename as rename2, writeFile } from "node:fs/promises";

// src/hosts/workspace-node.ts
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, realpath, open, readdir } from "node:fs/promises";
import path from "node:path";

// src/hosts/workspace-scan.ts
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";
async function literalWorker() {
  const { parentPort, workerData } = await import("node:worker_threads");
  const fs = await import("node:fs"), path2 = await import("node:path");
  const arg = workerData, budget = new Int32Array(arg.budget);
  const needle = Buffer.from(arg.needle), hits = [];
  const same2 = (a, b) => path2.relative(a, b) === "";
  const missing = (e) => ["ENOENT", "ENOTDIR", "ELOOP"].includes(e.code ?? "");
  const canonical = fs.realpathSync.native;
  function guarded(p) {
    if (!same2(canonical(p), p)) return false;
    for (let d = path2.dirname(p); !same2(d, arg.root); d = path2.dirname(d)) {
      if (!same2(canonical(d), d) || fs.lstatSync(d).isSymbolicLink() || fs.lstatSync(path2.join(d, ".git"), { throwIfNoEntry: false })) return false;
      if (path2.dirname(d) === d) return false;
    }
    return true;
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const reserve = (n) => {
    let old = Atomics.load(budget, 0);
    while (old >= n) {
      const real = Atomics.compareExchange(budget, 0, old, old - n);
      if (real === old) return true;
      old = real;
    }
    return false;
  };
  const cutoff = (i) => {
    let old = Atomics.load(budget, 1);
    while (i < old) {
      const real = Atomics.compareExchange(budget, 1, old, i);
      if (real === old) break;
      old = real;
    }
  };
  for (let j = 0; j < arg.names.length; j++) {
    const index = arg.start + j;
    if (index >= Atomics.load(budget, 1)) break;
    const p = path2.join(arg.root, arg.names[j]);
    let fd;
    try {
      let stable2 = function() {
        if (!guarded(p)) return false;
        const current = fs.lstatSync(p, { bigint: true });
        return current.isFile() && current.dev === entry.dev && current.ino === entry.ino && current.size === entry.size && current.mtimeNs === entry.mtimeNs;
      };
      var stable = stable2;
      if (!guarded(p)) continue;
      const before = fs.lstatSync(p, { bigint: true });
      if (!before.isFile() || before.size > BigInt(arg.maxFile)) continue;
      fd = fs.openSync(p, flags);
      const entry = fs.fstatSync(fd, { bigint: true });
      if (!entry.isFile() || entry.dev !== before.dev || entry.ino !== before.ino || entry.size > BigInt(arg.maxFile)) continue;
      if (!stable2()) continue;
      const n = Number(entry.size);
      if (!reserve(n)) {
        cutoff(index);
        break;
      }
      const raw = Buffer.allocUnsafeSlow(n);
      let used = 0;
      while (used < raw.length) {
        const k = fs.readSync(fd, raw, used, raw.length - used, used);
        if (!k) break;
        used += k;
      }
      if (used !== n) continue;
      const bytes = raw.subarray(0, n);
      if (bytes.includes(needle) && !bytes.includes(0) && stable2()) hits.push({ index, bytes });
    } catch (e) {
      if (!missing(e)) throw e;
    } finally {
      if (fd !== void 0) fs.closeSync(fd);
    }
  }
  parentPort.postMessage(hits, hits.map((hit) => hit.bytes.buffer));
}
async function screenWorkspace(root, names, needle, maxFile, remaining) {
  const budget = new Int32Array(new SharedArrayBuffer(8));
  budget[0] = remaining;
  budget[1] = names.length;
  const n = Math.max(1, Math.min(8, availableParallelism(), Math.ceil(names.length / 512)));
  const span = Math.ceil(names.length / n), workers = [];
  try {
    const packets = await Promise.all(Array.from({ length: n }, (_, i) => new Promise((ok, no) => {
      const start = i * span, workerData = { root, names: names.slice(start, start + span), start, budget: budget.buffer, maxFile, needle };
      const worker = new Worker("(" + literalWorker.toString() + ")().catch(e=>{throw e;})", { eval: true, workerData, execArgv: [] });
      workers.push(worker);
      worker.on("error", no);
      worker.once("message", ok);
      worker.once("exit", (c) => {
        if (c !== 0) no(new Error("Workspace search worker stopped."));
      });
    })));
    const count = budget[1], hits = /* @__PURE__ */ new Map();
    for (const packet of packets) for (const h of packet) if (h.index < count) hits.set(h.index, h.bytes);
    return { count, bytes: remaining - budget[0], hits };
  } finally {
    await Promise.all(workers.map((w) => w.terminate().catch(() => {
    })));
  }
}

// src/hosts/workspace-node.ts
var LIST_BYTES = 12e6;
function code(e) {
  return e?.code;
}
var same = (a, b) => path.relative(a, b) === "";
function valid(n) {
  try {
    relativeWorkspacePath(n);
    return true;
  } catch {
    return false;
  }
}
async function git(root, args, max, input) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase().startsWith("GIT_") || k.toUpperCase() === "TOKEMIZER_API_KEY") delete env[k];
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  return new Promise((ok, no) => {
    const proc = spawn("git", ["-C", root, ...args], { env, cwd: root, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"] });
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => {
      proc.kill();
      no(new Error("Workspace Git operation exceeded the deadline."));
    }, 1e4);
    proc.on("error", (e) => {
      clearTimeout(timer);
      no(e);
    });
    proc.stdin.on("error", () => {
    });
    proc.stdin.end(input);
    proc.stdout.on("data", (b) => {
      size += b.length;
      if (size > max) {
        proc.kill();
        no(new Error("Workspace Git output exceeded its limit."));
      } else chunks.push(b);
    });
    proc.on("close", (n) => {
      clearTimeout(timer);
      ok({ code: n ?? -1, data: Buffer.concat(chunks) });
    });
  });
}
async function gitMarker(dir) {
  try {
    await lstat(path.join(dir, ".git"));
    return true;
  } catch (e) {
    if (code(e) === "ENOENT") return false;
    throw e;
  }
}
async function checkRoot(root) {
  const s = await lstat(root);
  if (!s.isDirectory() || s.isSymbolicLink() || !same(await realpath(root), root))
    throw new Error("The approved workspace directory changed.");
}
async function target(root, name2, missing = false) {
  relativeWorkspacePath(name2);
  await checkRoot(root);
  let p = root;
  const parts = name2.split("/");
  for (const [i, part] of parts.entries()) {
    if (i > 0 && await gitMarker(p)) throw new WorkspaceSkip("Nested repositories need their own workspace.");
    p = path.join(p, part);
    let s;
    try {
      s = await lstat(p);
    } catch (e) {
      if (missing && i === parts.length - 1 && code(e) === "ENOENT") return p;
      if (code(e) === "ENOENT" || code(e) === "ENOTDIR") throw new WorkspaceSkip("Workspace file is no longer available.");
      throw e;
    }
    if (s.isSymbolicLink() || process.platform === "win32" && !same(await realpath(p), p))
      throw new WorkspaceSkip("Workspace links and reparse points are excluded.");
    if (i < parts.length - 1 && !s.isDirectory()) throw new WorkspaceSkip("Not a workspace directory.");
  }
  return p;
}
function decode2(b) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
}
async function ignored(root, names) {
  if (!names.length) return /* @__PURE__ */ new Set();
  const r = await git(root, ["check-ignore", "--no-index", "--stdin", "-z"], LIST_BYTES, names.map((n) => "./" + n + "\0").join(""));
  if (r.code !== 0 && r.code !== 1) throw new Error("Workspace ignore rules could not be verified.");
  return new Set(decode2(r.data).split("\0").filter(Boolean).map((n) => n.replace(/^\.\//, "")));
}
function nodeWorkspaceIO() {
  const listed = /* @__PURE__ */ new WeakMap();
  async function assertIncluded(s, n) {
    if (s.kind === "missing_git") throw new Error("Install Git to use Tokemizer workspace features in this repository.");
    if (s.kind === "git" && !listed.get(s)?.has(n) && (await ignored(s.root, [n])).has(n))
      throw new WorkspaceSkip("Workspace ignored file is excluded.");
  }
  return {
    now: Date.now,
    async scope(opened) {
      if (!path.isAbsolute(opened)) throw new Error("Select an absolute workspace directory.");
      const root = path.resolve(opened);
      await checkRoot(root);
      let marker;
      for (let p = root; ; p = path.dirname(p)) {
        if (await gitMarker(p)) {
          marker = p;
          break;
        }
        if (path.dirname(p) === p) break;
      }
      if (!marker) return { root, approvalRoot: root, kind: "folder" };
      try {
        const r = await git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], 16384);
        if (r.code !== 0) throw new Error("Workspace Git metadata could not be verified.");
        const common = decode2(r.data).replace(/\r?\n$/, "");
        if (!path.isAbsolute(common)) throw new Error("Invalid main worktree.");
        const dot = path.join(marker, ".git"), metadata = await lstat(dot);
        if (metadata.isSymbolicLink() || !same(await realpath(dot), dot)) throw new Error("Select a workspace without linked Git metadata.");
        const approvalRoot = await realpath(path.basename(common) === ".git" ? path.dirname(common) : common);
        if (metadata.isFile()) {
          const wt = await git(root, ["worktree", "list", "--porcelain", "-z"], LIST_BYTES);
          if (wt.code !== 0 || !decode2(wt.data).split("\0").some((l) => l.startsWith("worktree ") && same(l.slice(9), marker)))
            throw new Error("This workspace is not a registered worktree.");
        }
        return { root, approvalRoot, kind: "git" };
      } catch (e) {
        if (code(e) === "ENOENT") return { root, approvalRoot: root, kind: "missing_git" };
        throw e;
      }
    },
    async preflight(s, n, max) {
      if (!Number.isSafeInteger(max) || max < 0) throw new WorkspaceSkip("Invalid workspace file budget.");
      const p = await target(s.root, n), info = await lstat(p, { bigint: true });
      if (!info.isFile() || info.size > BigInt(max)) throw new WorkspaceSkip("Not a regular file within budget.");
      await assertIncluded(s, n);
      return { size: Number(info.size), stamp: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") };
    },
    async read(s, n, max) {
      const p = await target(s.root, n);
      const before = await lstat(p, { bigint: true });
      if (!before.isFile() || before.size > BigInt(max)) throw new WorkspaceSkip("Not a regular file within budget.");
      await assertIncluded(s, n);
      const f = await open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const entry = await f.stat({ bigint: true });
        const stable = async () => {
          if (!entry.isFile() || entry.size > BigInt(max) || entry.dev !== before.dev || entry.ino !== before.ino) throw new WorkspaceSkip("Workspace file changed.");
          const cur = await lstat(await target(s.root, n), { bigint: true });
          if (!cur.isFile() || cur.dev !== entry.dev || cur.ino !== entry.ino || cur.size !== entry.size || cur.mtimeNs !== entry.mtimeNs)
            throw new WorkspaceSkip("Workspace file changed.");
        };
        await stable();
        const b = Buffer.alloc(Number(entry.size) + 1);
        let at = 0;
        do {
          const { bytesRead } = await f.read(b, at, b.length - at, at);
          if (!bytesRead) break;
          at += bytesRead;
        } while (at < b.length);
        if (at !== Number(entry.size)) throw new WorkspaceSkip("Workspace file changed.");
        await stable();
        return b.subarray(0, at);
      } finally {
        await f.close();
      }
    },
    async list(s, within) {
      if (within) relativeWorkspacePath(within);
      if (s.kind === "missing_git") throw new Error("Git is required for this repository.");
      await checkRoot(s.root);
      if (s.kind === "git") {
        const r = await git(s.root, ["--literal-pathspecs", "ls-files", "-t", "-co", "--exclude-standard", "-z", "--", ...within ? [within] : []], LIST_BYTES);
        if (r.code !== 0) throw new Error("Could not enumerate workspace files.");
        const tags = decode2(r.data).split("\0").filter((row) => row.length > 2 && row[1] === " ");
        const names = tags.map((t) => t.slice(2)).filter(valid);
        const tracked = tags.filter((t) => t[0] !== "?").map((t) => t.slice(2)).filter(valid);
        const excluded = await ignored(s.root, tracked), safe = new Set(names.filter((n) => !excluded.has(n)));
        listed.set(s, safe);
        return [...safe];
      }
      const out = [];
      let size = 0;
      const walk = async (dir) => {
        const p = dir ? await target(s.root, dir) : s.root;
        if (dir && await gitMarker(p)) return;
        for (const d of await readdir(p, { withFileTypes: true })) {
          const name2 = dir ? dir + "/" + d.name : d.name;
          if (!valid(name2) || d.isSymbolicLink()) continue;
          if (within && name2 !== within && !name2.startsWith(within + "/") && !within.startsWith(name2 + "/")) continue;
          if (d.isDirectory()) {
            await walk(name2);
            continue;
          }
          if (d.isFile()) {
            size += Buffer.byteLength(name2) + 1;
            if (size > LIST_BYTES) throw new Error("Workspace listing exceeds its limit.");
            out.push(name2);
          }
        }
      };
      await walk("");
      listed.set(s, new Set(out));
      return out;
    },
    ...!process.versions.bun ? { async screen(s, names, needle, maxFile, remaining) {
      const safe = listed.get(s);
      if (!Number.isSafeInteger(maxFile) || maxFile < 1 || maxFile > 2e6 || !Number.isSafeInteger(remaining) || remaining < 0 || remaining > 5e7 || !needle || names.length > 2e4) throw new Error("Invalid workspace scan budget.");
      if (!safe || s.kind === "missing_git" || names.some((n) => !safe.has(n) || !valid(n))) throw new Error("Workspace list changed.");
      await checkRoot(s.root);
      return screenWorkspace(s.root, names, needle, maxFile, remaining);
    } } : {},
    async recheck(s, names) {
      if (s.kind === "git" && (await ignored(s.root, names)).size) throw new WorkspaceSkip("Workspace ignore policy changed.");
    },
    async patch(s, n, staged, max) {
      if (s.kind !== "git") throw new Error("Git history is unavailable.");
      const p = await target(s.root, n, true);
      try {
        if (!(await lstat(p)).isFile()) throw new WorkspaceSkip("Select a regular workspace file.");
      } catch (e) {
        if (code(e) !== "ENOENT") throw e;
      }
      await assertIncluded(s, n);
      const r = await git(s.root, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", ...staged ? ["--cached"] : [], "--", n], max);
      if (r.code !== 0) throw new Error("Workspace diff was unavailable.");
      await target(s.root, n, true);
      await assertIncluded(s, n);
      return r.data;
    }
  };
}

// src/hosts/auth-node.ts
import { randomUUID } from "node:crypto";
import { constants as constants2 } from "node:fs";
import { lstat as lstat2, mkdir, open as open2, readFile, rename, stat, unlink } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { join } from "node:path";
var absent = (e) => e.code === "ENOENT";
var exists = (e) => e.code === "EEXIST";
var pause = () => new Promise((resolve3) => setTimeout(resolve3, 60));
var removed = async (p) => {
  try {
    await unlink(p);
  } catch (e) {
    if (!absent(e)) throw e;
  }
};
var STALE = 3e4;
function privateDirectory() {
  if (process.platform !== "win32") return join(homedir2(), ".tokemizer", "credentials");
  if (!process.env.LOCALAPPDATA) throw new Error("Tokemizer needs a private user profile.");
  return join(process.env.LOCALAPPDATA, "Tokemizer", "credentials");
}
function createNodeCredentialStore(host, privateDir = privateDirectory()) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(host) || host.length > 80) throw new Error("Invalid Tokemizer host.");
  const file = join(privateDir, host + ".json"), lock = join(privateDir, host + ".lock");
  async function checkDir() {
    await mkdir(privateDir, { recursive: true, mode: 448 });
    const s = await lstat2(privateDir);
    if (!s.isDirectory() || process.platform !== "win32" && (s.uid !== process.getuid() || s.mode & 63))
      throw new Error("Tokemizer credentials directory must be private.");
  }
  async function read() {
    try {
      const f = await open2(file, constants2.O_RDONLY | (constants2.O_NOFOLLOW ?? 0));
      try {
        const s = await f.stat();
        if (!s.isFile() || s.size > 65536 || process.platform !== "win32" && (s.mode & 63 || s.uid !== process.getuid()))
          throw new Error("Invalid private credential file.");
        return await f.readFile("utf8");
      } finally {
        await f.close();
      }
    } catch (e) {
      if (absent(e)) return null;
      throw e;
    }
  }
  async function reap() {
    let marker, mtime;
    try {
      marker = await readFile(lock, "utf8");
      mtime = (await stat(lock)).mtimeMs;
    } catch (e) {
      if (absent(e)) return;
      throw e;
    }
    if (Date.now() - mtime <= STALE) return;
    const pid = Number(marker.split(":")[0]);
    if (Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        return;
      } catch (e) {
        if (e.code !== "ESRCH") return;
      }
    }
    const reaper = lock + ".reap";
    let h;
    try {
      h = await open2(reaper, "wx", 384);
    } catch (e) {
      if (exists(e)) return;
      throw e;
    }
    try {
      if (await readFile(lock, "utf8") === marker && (await stat(lock)).mtimeMs === mtime) await removed(lock);
    } catch (e) {
      if (!absent(e)) throw e;
    } finally {
      await h.close();
      await removed(reaper);
    }
  }
  return {
    read: async () => {
      await checkDir();
      return read();
    },
    async write(value) {
      await checkDir();
      const temp = file + "." + randomUUID() + ".tmp", f = await open2(temp, "wx", 384);
      try {
        try {
          await f.writeFile(value, "utf8");
          await f.sync();
        } finally {
          await f.close();
        }
        await rename(temp, file);
      } finally {
        await removed(temp);
      }
    },
    clear: () => removed(file),
    async locked(operation) {
      await checkDir();
      const until = Date.now() + STALE + 5e3, marker = process.pid + ":" + randomUUID();
      for (; ; ) {
        let h;
        try {
          h = await open2(lock, "wx", 384);
        } catch (e) {
          if (!exists(e)) throw e;
        }
        if (h) {
          try {
            await h.writeFile(marker);
            return await operation();
          } finally {
            await h.close();
            await removed(lock);
          }
        }
        if (Date.now() >= until) throw new Error("Tokemizer credential store is busy.");
        await reap();
        await pause();
      }
    }
  };
}
function createNodeApprovalStore(stateDir = join(privateDirectory(), "..")) {
  return createNodeCredentialStore("workspaces", stateDir);
}

// src/hosts/paste-card.ts
import { createHash as createHash2 } from "node:crypto";

// ../../backend/routers/paste_card.html
var paste_card_default = '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="color-scheme" content="light dark">\n  <title>Tokemizer Paste</title>\n  <style>\n    :root {\n      color-scheme: light dark;\n      --paste-border: var(--color-border-primary, light-dark(#c8c4bd, #55524d));\n      --paste-control-border: light-dark(#817d75, #827e76);\n      --paste-surface: var(--color-background-secondary, light-dark(#f7f6f3, #262521));\n    }\n    body {\n      margin: 0;\n      color: var(--color-text-primary, light-dark(#191916, #f5f3ef));\n      font: 14px/1.5 var(--font-sans, system-ui), sans-serif;\n    }\n    main { padding: 16px }\n    h1 { font-size: 18px; font-weight: 650; line-height: 1.3; margin: 0 0 16px }\n    label { display: block; font-weight: 600; margin-bottom: 6px }\n    .source-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 8px }\n    .source-heading kbd {\n      padding: 1px 6px; border: 1px solid var(--paste-border); border-radius: 4px;\n      font: 12px/1.4 var(--font-mono, ui-monospace), monospace;\n    }\n    .paste-option { display: flex; align-items: center; gap: 8px; width: fit-content; min-height: 44px; margin: 4px 0 0 }\n    .paste-option input { margin: 0; width: 16px; height: 16px }\n    textarea {\n      display: block; width: 100%; box-sizing: border-box; resize: vertical;\n      min-height: 108px; max-height: 280px; padding: 10px 12px;\n      border: 1px solid var(--paste-control-border);\n      border-radius: 8px; color: inherit;\n      background: var(--paste-surface);\n      font: 13px/1.5 var(--font-mono, ui-monospace), monospace;\n    }\n    textarea[readonly] { field-sizing: content; min-height: 72px }\n    #source-reference { min-height: 48px; resize: none }\n    button {\n      min-height: 44px; font: inherit; font-weight: 600; cursor: pointer; padding: 7px 12px;\n      border: 1px solid var(--paste-control-border);\n      border-radius: 7px; color: inherit; background: transparent;\n    }\n    #prepare, #add-to-draft, #add-to-draft[hidden] + #copy {\n      color: light-dark(white, #20201c); background: light-dark(#292824, #edece5);\n      border-color: transparent;\n    }\n    button:disabled { cursor: default; opacity: .6 }\n    :focus-visible { outline: 2px solid var(--color-ring-primary, #587a9d); outline-offset: 2px }\n    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px }\n    p { margin: 8px 0 0; color: var(--color-text-secondary, light-dark(#595651, #c0bdb4)) }\n    #prepared-paste, .status-card:has(#progress:not([hidden])) {\n      border: 1px solid var(--paste-border); border-radius: 10px; padding: 12px;\n      background: var(--paste-surface);\n    }\n    #receipt { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin: 0 0 8px }\n    #savings { color: var(--color-text-success, light-dark(#1c6745, #7ee2a9)); font-weight: 650 }\n    #result {\n      border: 0; border-top: 1px solid var(--paste-border); border-radius: 0;\n      padding: 8px 0 0; background: transparent;\n    }\n    #status { overflow-wrap: anywhere }\n    #status:empty { margin: 0 }\n    .status-card:has(#progress:not([hidden])) {\n      display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px 12px;\n    }\n    #review:not([hidden]) + .status-card:has(#progress:not([hidden])) { margin-top: 12px }\n    .status-card:has(#progress:not([hidden])) #status { margin: 0; color: inherit; font-weight: 600 }\n    progress { grid-column: 1 / -1; width: 100%; height: 6px; accent-color: currentColor }\n    [hidden] { display: none }\n  </style>\n  <script defer src="__TOKEMIZER_ORIGIN__/integrations/paste-card.js"></script>\n</head>\n<body>\n  <main data-add-to-draft="__PASTE_ADD_TO_DRAFT__" data-share-source="__PASTE_SHARE_SOURCE__">\n    <h1>Tokemizer Paste</h1>\n    <section id="prepare-panel" aria-label="Prepare pasted text">\n      <div class="source-heading">\n        <label for="source">Paste a log or diff</label>\n        <kbd id="paste-shortcut" aria-hidden="true"></kbd>\n      </div>\n      <textarea id="source" maxlength="200000" spellcheck="false" aria-describedby="paste-shortcut paste-disclosure"></textarea>\n      <p id="paste-disclosure">Preparing sends this text to Tokemizer and can use your balance.</p>\n      <label class="paste-option">\n        <input id="prepare-on-paste" type="checkbox" aria-describedby="paste-disclosure" disabled>\n        Prepare long pastes automatically\n      </label>\n      <div class="actions">\n        <button id="prepare" type="button" disabled>Prepare</button>\n        <button id="add-original" type="button" hidden>Add original to draft</button>\n        <button id="copy-original" type="button" hidden>Copy original</button>\n        <button id="choose-file" type="button" disabled>Choose text file</button>\n        <button id="load-sample" type="button" disabled>Load sample log</button>\n        <input id="source-file" type="file" hidden>\n        <button id="share-source" type="button" aria-describedby="share-note" hidden>Share as source</button>\n      </div>\n      <p id="share-note" hidden>Keeps the permitted copy on Tokemizer for up to one hour.</p>\n    </section>\n    <section id="review" aria-label="Result" hidden>\n      <div id="prepared-paste">\n        <label id="result-label" for="result">Optimized text</label>\n        <p id="receipt"><span id="counts"></span><span id="savings"></span></p>\n        <textarea id="result" readonly spellcheck="false"></textarea>\n      </div>\n      <div id="shared-file" hidden>\n        <label for="source-reference">Source reference</label>\n        <textarea id="source-reference" rows="2" readonly spellcheck="false"></textarea>\n        <p id="reference-note"></p>\n      </div>\n      <div class="actions">\n        <button id="add-to-draft" type="button" hidden>Add to draft</button>\n        <button id="copy" type="button">Copy</button>\n        <button id="again" type="button">Prepare another</button>\n      </div>\n    </section>\n    <div class="status-card">\n      <div role="status">\n        <p id="status">Connecting to Tokemizer\u2026</p>\n      </div>\n      <button id="cancel" type="button" hidden>Cancel</button>\n      <progress id="progress" aria-labelledby="status" hidden></progress>\n    </div>\n    <noscript>Tokemizer Paste requires JavaScript.</noscript>\n  </main>\n</body>\n</html>\n';

// src/delivery.ts
function classifyItem(item) {
  if (!item.inScope) return "out_of_scope";
  if (item.bytes > MAX_BYTES) return "too_large";
  if (!item.qualifiesBelowGate && item.chars < MIN_AUTO_REMOTE_CHARS) return "below_gate";
  return "eligible";
}
function decideDelivery(item, strict, outcome) {
  if (outcome.kind === "not_attempted" || outcome.kind === "prepare_failed") {
    switch (item) {
      case "out_of_scope":
      case "below_gate":
        return { kind: "pass" };
      case "eligible":
      case "too_large":
        return { kind: strict ? "hold" : "pass" };
      default:
        return { kind: "hold" };
    }
  }
  if (item !== "eligible") return { kind: "hold" };
  switch (outcome.kind) {
    case "released":
      return typeof outcome.text === "string" ? { kind: "deliver", text: outcome.text } : { kind: "hold" };
    case "no_reduction":
      return { kind: outcome.originalPermitted === true ? "pass" : "hold" };
    case "discarded":
      return { kind: !strict && outcome.originalAvailable === true ? "pass" : "hold" };
    case "commit_failed":
      return { kind: !strict && outcome.originalAvailable === true && outcome.failure === "transport" ? "pass" : "hold" };
    default:
      return { kind: "hold" };
  }
}
function commitFailure(result, originalAvailable) {
  const denied = result.kind === "denied" && !["quota", "signed_out", "paused", "timeout", "offline"].includes(result.reason);
  return { kind: "commit_failed", failure: denied ? "denied" : "transport", originalAvailable };
}

// src/hosts/paste-card.ts
var html = paste_card_default.replace(/\r\n/g, "\n");
var uri = "ui://tokemizer/paste/" + contract.version + "-" + createHash2("sha256").update(html).digest("hex").slice(0, 16) + ".html";

// src/hosts/node.ts
var isErrno = (e, code2) => !!e && typeof e === "object" && "code" in e && e.code === code2;
function createNodeHost(ui) {
  return {
    ...ui,
    now: Date.now,
    fetch: (...args) => globalThis.fetch(...args),
    readFile: readFile2,
    rename: rename2,
    writeFile: (path2, data) => writeFile(path2, data, { mode: 384 }),
    async createExclusive(path2, data) {
      let file;
      try {
        file = await open3(path2, "wx", 384);
      } catch (e) {
        if (isErrno(e, "EEXIST")) return false;
        throw e;
      }
      try {
        await file.writeFile(data);
      } finally {
        await file.close();
      }
      return true;
    },
    async stat(path2) {
      try {
        const s = await lstat3(path2);
        const kind = s.isSymbolicLink() ? "symlink" : s.isFile() ? "file" : s.isDirectory() ? "directory" : "other";
        return { size: s.size, mtimeMs: s.mtimeMs, kind };
      } catch (e) {
        if (isErrno(e, "ENOENT")) return null;
        throw e;
      }
    },
    run(argv, cwd, signal) {
      if (argv[0] !== "git" || !["rev-parse", "ls-files", "check-ignore", "diff"].includes(argv[1])) {
        throw new Error("Expected a read-only workspace Git command.");
      }
      return new Promise((resolve3, reject) => {
        execFile(
          "git",
          ["--no-pager", ...argv.slice(1)],
          { cwd, signal, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err && (err.killed || err.signal || typeof err.code !== "number")) reject(err);
            else resolve3({ code: Number(err?.code ?? 0), stdout, stderr });
          }
        );
      });
    }
  };
}

// src/hosts/session.ts
function createNodeSession(host, openedFolder, options = {}) {
  const origin = options.origin ?? "https://www.tokemizer.com";
  const io = options.io ?? createNodeHost({ openUrl: async () => {
    throw Error("Open the sign-in URL from Tokemizer.");
  }, notify: () => {
  } });
  const auth = createHostAuth({ host, origin, io, store: createNodeCredentialStore(host, options.credentialDir) });
  const workspaceIO = nodeWorkspaceIO();
  const approvals = createWorkspaceApprovals({
    host,
    origin,
    io,
    store: createNodeApprovalStore(options.stateDir),
    canonicalRoot: async (root) => {
      const scope = await workspaceIO.scope(root);
      if (scope.kind === "missing_git") throw Error("Git is required to authorize this repository.");
      return scope.approvalRoot;
    },
    identity: auth.localIdentity,
    session: auth.credentials
  });
  let cached;
  async function access(deadlineAt = io.now() + PREPARE_DEADLINE_MS, capability, signal) {
    signal?.throwIfAborted();
    const first = await auth.localIdentity();
    if (!first || io.now() >= deadlineAt) throw Error("Tokemizer access is unavailable.");
    const grant = await auth.credentials();
    if (!grant || first.account !== grant.account || first.installationId !== grant.installationId || io.now() >= deadlineAt)
      throw Error("Tokemizer sign-in changed.");
    const api = createAgentApi(io, { host, origin, credential: credential(grant) });
    if (!cached || cached.account !== grant.account || cached.installationId !== grant.installationId || io.now() < cached.validatedAt || io.now() - cached.validatedAt >= RECHECK_AFTER_MS) {
      const fresh = await api.access(deadlineAt, void 0, signal);
      if (fresh.account !== grant.account) throw Error("Tokemizer sign-in changed.");
      cached = { account: grant.account, installationId: grant.installationId, validatedAt: io.now(), paused: fresh.paused };
    }
    const last = await auth.localIdentity();
    if (!last || last.account !== grant.account || last.installationId !== grant.installationId || io.now() >= deadlineAt)
      throw Error("Tokemizer access is unavailable.");
    signal?.throwIfAborted();
    if (capability && cached.paused.includes(capability)) throw new AgentApiError("paused");
    return { api, validatedAt: cached.validatedAt };
  }
  const workspace2 = createWorkspace(workspaceIO, openedFolder, async (_scope, input) => {
    const before = await auth.localIdentity();
    if (!before || !await approvals.isAllowed(openedFolder, input)) return { allowed: false, validatedAt: 0 };
    const { validatedAt } = await access();
    const after = await auth.localIdentity();
    return { allowed: !!after && after.account === before.account && after.installationId === before.installationId && await approvals.isAllowed(openedFolder, input), validatedAt };
  });
  return { host, origin, openedFolder, io, auth, approvals, workspaceIO, workspace: workspace2, currentApi: async (d, c, signal) => (await access(d, c, signal)).api };
}
function credential(grant) {
  if (grant.headers.Authorization?.startsWith("Bearer ")) return { kind: "bearer", value: grant.headers.Authorization.slice(7) };
  if (grant.headers["X-API-Key"]) return { kind: "api_key", value: grant.headers["X-API-Key"] };
  throw Error("Tokemizer credential is unavailable.");
}

// src/hooks.ts
var map = (x) => x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
var str = (x) => typeof x === "string" && x.length && !x.includes("\0") ? x : void 0;
var only = (x, keys) => Object.keys(x).every((k) => keys.includes(k));
var footer = /\r?\n<shellId: [0-9]{1,10} completed with exit code -?[0-9]{1,10}>(?:\r?\n)?$/u;
var redirectMessage = "Use read_workspace_context for this file. Request exact lines if needed.";
function normalizeHook(host, raw) {
  const max = 1024 * 1024;
  if (raw.length > max || typeof raw === "string" && new TextEncoder().encode(raw).length > max) return;
  let e;
  try {
    e = map(JSON.parse(typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  } catch {
    return;
  }
  const a = map(e.tool_input), response = map(e.tool_response);
  let cwd = str(e.cwd), tool = str(e.tool_name), text, path2;
  let prefix = "", suffix = "", redirect = false, kind = "output", capability;
  switch (host) {
    case "vscode":
    case "copilot": {
      const snake = e.hook_event_name === "PostToolUse";
      if (e.hookEventName !== void 0 && e.hookEventName !== "postToolUse" || e.hook_event_name !== void 0 && !snake && e.hook_event_name !== "postToolUse" || snake && ("toolName" in e || "toolResult" in e || "toolArgs" in e)) return;
      const result = map(snake ? e.tool_result : e.toolResult);
      tool = str(snake ? e.tool_name : e.toolName);
      text = str(snake ? result.text_result_for_llm : result.textResultForLlm);
      if (!text || (snake ? result.result_type : result.resultType) !== "success" || !only(result, snake ? ["result_type", "text_result_for_llm"] : ["resultType", "textResultForLlm"])) return;
      if (tool === "view") {
        const args = map(snake ? e.tool_input : e.toolArgs);
        path2 = str(args.path);
        kind = "read";
        capability = "copilot-approved-file";
        if (!path2 || !only(args, ["path", "forceReadLargeFiles"]) || "forceReadLargeFiles" in args && typeof args.forceReadLargeFiles !== "boolean") return;
      } else if (tool === "bash" || tool === "powershell") {
        const match2 = footer.exec(text);
        if (!match2) return;
        suffix = match2[0];
        text = text.slice(0, match2.index);
        capability = "copilot-shell-result";
      } else return;
      break;
    }
    case "codex":
      if (e.hook_event_name !== "PostToolUse" || tool !== "Bash") return;
      text = str(e.tool_response);
      capability = "codex-shell-result";
      break;
    case "gemini-cli": {
      if (e.hook_event_name !== "AfterTool" || response.error) return;
      text = str(response.llmContent);
      if (tool === "read_file") {
        kind = "read";
        path2 = str(a.file_path);
        if (!path2 || !only(a, ["file_path"])) return;
        capability = "gemini-approved-file";
      } else if (tool === "run_shell_command") capability = "gemini-shell-result";
      else return;
      break;
    }
    case "junie": {
      if (e.hook_event_name !== "PostToolUse" || !only(response, ["output"])) return;
      cwd = str(e.project_path);
      text = str(response.output);
      if (tool === "Read") {
        path2 = str(a.file_path);
        if (!path2 || !only(a, ["file_path"]) || !text) return;
        const end = text.indexOf("\n");
        if (end < 0) return;
        prefix = text.slice(0, end + 1);
        kind = "read";
        capability = "junie-approved-file";
      } else return;
      break;
    }
    case "antigravity": {
      const call = map(e.toolCall), args = map(call.args);
      tool = str(call.name);
      path2 = str(args.Path);
      if (e.hookEventName !== "PreToolUse" || tool !== "read_file" || !path2 || !only(args, ["Path"])) return;
      kind = "read";
      redirect = true;
      capability = "core-workspace-tools";
      break;
    }
    case "cursor":
      if (e.hook_event_name !== "beforeReadFile" || !Array.isArray(e.workspace_roots) || e.workspace_roots.length !== 1) return;
      cwd = str(e.workspace_roots[0]);
      path2 = str(e.file_path);
      if (!path2) return;
      tool = "beforeReadFile";
      kind = "read";
      redirect = true;
      capability = "core-workspace-tools";
      break;
    default:
      return;
  }
  if (!cwd || !tool || !redirect && !text) return;
  const sessionId2 = host === "gemini-cli" ? str(e.session_id) : host === "copilot" ? str(e.hook_event_name === "PostToolUse" ? e.session_id : e.sessionId) : str(e.session_id) ?? str(e.sessionId) ?? str(e.conversation_id);
  return {
    host,
    tool,
    kind,
    cwd,
    path: path2,
    redirect,
    text: text ?? "",
    prefix,
    suffix,
    capability,
    sessionId: sessionId2,
    callId: str(e.tool_use_id) ?? str(e.toolCallId)
  };
}
function renderHook(item, d) {
  if (d.kind === "pass") return {};
  if (item.redirect) return item.host === "cursor" ? { permission: "deny", agent_message: redirectMessage } : { decision: "deny", reason: redirectMessage };
  const text = d.kind === "deliver" ? d.text : contract.notices.withheld;
  switch (item.host) {
    case "copilot":
    case "vscode":
      return { modifiedResult: { resultType: "success", textResultForLlm: text + item.suffix } };
    case "codex":
      return { decision: "block", reason: text };
    case "gemini-cli":
      return { decision: "deny", reason: text };
    case "junie":
      return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: item.prefix + text } };
    default:
      return {};
  }
}
async function hookOperationId(item) {
  const bytes = item.sessionId && item.callId ? new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([item.host, item.sessionId, item.callId])))) : crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function runHook(item, io, deadlineAt = io.now() + PREPARE_DEADLINE_MS) {
  const eligible2 = (text) => text.length >= MIN_AUTO_REMOTE_CHARS && !!text.trim() && classifyItem({ inScope: true, chars: text.length, bytes: new TextEncoder().encode(text).length }) === "eligible";
  if (!item.redirect && item.host !== "junie" && !eligible2(item.text)) return {};
  let stopped = false, decision = { kind: "not_attempted" }, timer;
  const active = () => !stopped && io.now() < deadlineAt;
  const reply = (outcome) => renderHook(item, decideDelivery("eligible", false, outcome));
  const work = async () => {
    if (!active() || !await io.isCurrent(item) || !active()) return {};
    let text = item.text;
    let outline = {};
    if (item.kind === "read") {
      const source = await io.readApproved(item);
      const current = typeof source === "string" ? source : source?.text;
      if (!active() || current === void 0 || !current.trim() || current.includes("\0") || current.length > MAX_BYTES) return {};
      if (item.redirect) {
        if (current.length < MIN_AUTO_REMOTE_CHARS || new TextEncoder().encode(current).length > MAX_BYTES || !await io.canRedirect(item) || !active() || !await io.isCurrent(item) || !active()) return {};
        return renderHook(item, { kind: "deliver", text: redirectMessage });
      }
      if (item.host === "junie") {
        const lines2 = current.replaceAll("\r\n", "\n").split("\n");
        const header = "[File: " + item.path + " (" + lines2.length + " lines total)]\n";
        if (item.prefix !== header || item.text !== header + lines2.map((l, i) => i + 1 + ":" + l + "\n").join("")) return {};
      } else if (current !== text) return {};
      text = current;
      if (!eligible2(text)) return {};
      if (typeof source === "object" && source.representation === "outline" && source.language) outline = { representation: "outline", language: source.language };
    }
    const operationId = await hookOperationId(item);
    if (!active() || !await io.isCurrent(item) || !active()) return {};
    const preview = await io.prepare({ text, operationId, capability: item.capability, deadlineAt, ...outline });
    if (preview.kind !== "sealed") return reply(preview.kind === "failed" ? { kind: "prepare_failed" } : preview.kind === "blocked" ? { kind: "blocked" } : { kind: "no_reduction", originalPermitted: preview.kind === "no_reduction" && preview.originalPermitted });
    decision = { kind: "discarded", originalAvailable: preview.originalAvailable };
    if (!active() || !await io.isCurrent(item) || !active()) return reply(decision);
    const release = { capability: item.capability, deadlineAt, sealed: preview };
    let result = await io.commit(operationId, release);
    if (result.kind === "failed" && active() && await io.isCurrent(item) && active()) result = await io.commit(operationId, release);
    if (result.kind !== "released") {
      decision = commitFailure(result, preview.originalAvailable);
      return reply(decision);
    }
    if (!active() || !await io.isCurrent(item) || !active()) return reply(decision);
    if (item.suffix && footer.test(result.text)) return reply(decision);
    if (item.kind === "output" && item.sessionId && preview.originalAvailable && io.offerRecovery && deadlineAt - io.now() > 500) {
      await io.offerRecovery(item, text, preview.sourceVersion, preview.policyVersion, deadlineAt - 250).catch(() => void 0);
      if (!active() || !await io.isCurrent(item) || !active()) return reply(decision);
    }
    return reply({ kind: "released", text: result.text });
  };
  try {
    const timeout = new Promise((resolve3) => {
      timer = setTimeout(() => {
        stopped = true;
        resolve3(reply(decision));
      }, Math.max(0, deadlineAt - io.now()));
    });
    return await Promise.race([timeout, work().catch(() => reply(decision))]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}

// src/hosts/hook-dispatch.ts
async function dispatchNodeHook(host, raw, options = {}) {
  if (!Buffer.isBuffer(raw) || raw.byteLength > 1024 * 1024) return {};
  const deadlineAt = Math.min(Date.now() + PREPARE_DEADLINE_MS, options.deadlineAt ?? Infinity);
  if (Date.now() >= deadlineAt) return {};
  const editor = host === "vscode" || host === "cursor" || host === "antigravity";
  function editorMatches(cwd) {
    if (!editor) return true;
    const root = options.workspaceRoot;
    if (options.editorRemote || !root || !isAbsolute3(root)) return false;
    return relative(resolve2(root), resolve2(cwd)) === "";
  }
  const supported2 = /* @__PURE__ */ new Set(["codex", "copilot", "gemini-cli", "vscode", "junie", "cursor", "antigravity"]);
  function sessionInfo(raw2) {
    let e;
    try {
      e = JSON.parse(raw2.toString("utf8"));
    } catch {
      return;
    }
    if (!e || !["sessionStart", "SessionStart"].includes(e.hook_event_name ?? e.hookEventName ?? e.event_name ?? (options.sessionStart ? "SessionStart" : null))) return;
    return { folder: e.cwd ?? e.project_path, id: e.session_id ?? e.sessionId };
  }
  function noticeReply(message) {
    if (host === "copilot" || host === "vscode") return { additionalContext: message };
    return { systemMessage: message };
  }
  if (!supported2.has(host)) return {};
  if (host === "gemini-cli") {
    const reply = await geminiRecoveryHook(raw, (cwd, id, args) => mintGeminiRecoveryTicket(createNodeSession(host, cwd, { origin: options.origin }), id, args, deadlineAt));
    if (reply) return reply;
  }
  const info = sessionInfo(raw);
  if (info) {
    if (typeof info.folder !== "string" || !isAbsolute3(info.folder) || !editorMatches(info.folder) || typeof info.id !== "string" || !info.id) return {};
    const s = createNodeSession(host, info.folder, { origin: options.origin });
    let timer;
    const notice = async () => {
      const identity = await s.auth.localIdentity();
      const message = !identity ? contract.notices.signed_out : await s.approvals.isAllowed(info.folder, "output") ? null : "Confirm this workspace in Tokemizer to turn on automatic preparation.";
      if (!message) return {};
      const key2 = createHash3("sha256").update(JSON.stringify([host, info.id, message])).digest("hex");
      const store = createNodeCredentialStore(host + "-hook-notices");
      const first = await store.locked(async () => {
        const old = JSON.parse(await store.read() ?? "[]");
        if (!Array.isArray(old) || old.includes(key2)) return false;
        await store.write(JSON.stringify([...old.slice(-31), key2]));
        return true;
      });
      return first ? noticeReply(message) : {};
    };
    try {
      return await Promise.race([notice(), new Promise((ok) => {
        timer = setTimeout(() => ok({}), Math.max(0, deadlineAt - Date.now()));
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  const item = normalizeHook(host, raw);
  if (!item || !isAbsolute3(item.cwd) || !editorMatches(item.cwd)) return {};
  const session2 = createNodeSession(host, item.cwd, { origin: options.origin });
  let grant, api;
  let snapshot;
  const key = (s) => JSON.stringify([s.account, s.installationId]);
  let approvalAtStart;
  const allowed = async () => {
    if (Date.now() >= deadlineAt) return false;
    const approval = await session2.approvals.status(item.cwd);
    if (!approval || approval.paused || !approval.inputs.includes(item.kind)) return false;
    const revision = JSON.stringify(approval);
    approvalAtStart ??= revision;
    if (approvalAtStart !== revision) return false;
    const identity = await session2.auth.localIdentity();
    if (!identity) return false;
    grant ??= key(identity);
    return grant === key(identity) && Date.now() < deadlineAt;
  };
  const recovery = async (i) => {
    if (!i.path || await isBackedOff()) return;
    const scope = await session2.workspaceIO.scope(i.cwd), file = relative(scope.root, resolve2(i.cwd, i.path)).split(sep).join("/");
    const metadata = await session2.workspaceIO.preflight(scope, file, MAX_BYTES);
    if (metadata.size < MIN_AUTO_REMOTE_CHARS || !i.redirect && i.host !== "junie" && Buffer.byteLength(i.text, "utf8") !== metadata.size || !await allowed()) return;
    api = await checkedApi();
    const source = await session2.workspace.read(file);
    snapshot = { scope, file, stamp: metadata.stamp };
    if (!await recheck()) return;
    return source;
  };
  const recheck = async () => {
    if (!await allowed()) return false;
    if (!snapshot) return true;
    const fresh = await session2.workspaceIO.scope(item.cwd);
    if (fresh.kind !== snapshot.scope.kind || fresh.root !== snapshot.scope.root || fresh.approvalRoot !== snapshot.scope.approvalRoot) return false;
    return (await session2.workspaceIO.preflight(fresh, snapshot.file, MAX_BYTES)).stamp === snapshot.stamp && Date.now() < deadlineAt;
  };
  const backoff = createNodeCredentialStore(host + "-hook-recheck");
  const bucket = () => createHash3("sha256").update(JSON.stringify([grant, item.capability])).digest("hex");
  const isBackedOff = async () => {
    const record = JSON.parse(await backoff.read() ?? "{}")[bucket()];
    return record && record.until > Date.now() && record.until <= Date.now() + RECHECK_AFTER_MS;
  };
  const remember = async (r) => {
    if ((r.kind === "failed" || r.kind === "denied") && ["paused", "quota", "signed_out"].includes(r.reason)) {
      await backoff.locked(async () => {
        const all = JSON.parse(await backoff.read() ?? "{}");
        for (const k of Object.keys(all)) if (!all[k] || all[k].until <= Date.now()) delete all[k];
        all[bucket()] = { reason: r.reason, until: Date.now() + RECHECK_AFTER_MS };
        await backoff.write(JSON.stringify(all));
      }).catch(() => {
      });
    }
  };
  const checkedApi = async () => {
    try {
      return await session2.currentApi(deadlineAt, item.capability);
    } catch (e) {
      if (e instanceof AgentApiError) await remember({ kind: "failed", reason: e.reason });
      throw e;
    }
  };
  return runHook(item, {
    now: Date.now,
    isCurrent: recheck,
    readApproved: recovery,
    offerRecovery: async (i, text, source, policy, end) => {
      if (!i.sessionId || !grant || !approvalAtStart || !JSON.parse(approvalAtStart).inputs.includes("recovery") || !await recheck()) return;
      const [account, installationId] = JSON.parse(grant);
      const offer = isCliRecoveryHost(host) ? offerCliShellRecovery : offerShellRecovery;
      return offer(session2, i.sessionId, { text, source, policy, cap: i.capability }, end, { account, installationId, approval: approvalAtStart });
    },
    // runHook checks isCurrent before every prepare, commit, retry and delivery.
    // Keep the authenticated client only within this one bounded invocation.
    canRedirect: async () => !!api && !await isBackedOff(),
    prepare: async (input) => {
      if (!api) {
        if (await isBackedOff()) return { kind: "failed", reason: "paused" };
        api = await checkedApi();
        if (!await recheck()) return { kind: "failed", reason: "paused" };
      }
      const result = await api.prepare(input);
      if (result.kind === "failed") await remember(result);
      return result;
    },
    commit: async (id, release) => {
      if (!api) return { kind: "denied", reason: "paused" };
      const result = await api.commit(id, release);
      if (result.kind === "denied" || result.kind === "failed") await remember(result);
      return result;
    }
  }, deadlineAt);
}

// src/hosts/copilot-session.ts
import { isAbsolute as isAbsolute4, parse } from "node:path";
var COPILOT_SESSION_META = "tokemizer.com/copilot-session-id";
var COPILOT_WORKSPACE_META = "tokemizer.com/copilot-workspace";
var COPILOT_CALL_META = "com.github.copilot/toolCallId";
var asRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
var sessionId = (value) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
var callId = (value) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,512}$/.test(value);
var workspace = (value) => typeof value === "string" && value.length <= 4096 && !value.includes("\0") && isAbsolute4(value) && // A Windows root-relative path can otherwise resolve against the plugin's drive.
(process.platform !== "win32" || parse(value).root.length > 1);
function copilotMcpHook(raw) {
  if (!(raw instanceof Uint8Array) || raw.byteLength > 1024 * 1024) return {};
  let event;
  try {
    event = asRecord(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  } catch {
    return {};
  }
  if (!event || event.serverName !== "tokemizer" || typeof event.toolName !== "string" || !sessionId(event.sessionId) || !callId(event.toolCallId) || !workspace(event.cwd)) return {};
  const meta = asRecord(event._meta);
  if (!meta || !Object.hasOwn(meta, COPILOT_CALL_META) || meta[COPILOT_CALL_META] !== event.toolCallId) return {};
  return { metaToUse: { ...meta, [COPILOT_SESSION_META]: event.sessionId, [COPILOT_WORKSPACE_META]: event.cwd } };
}

// src/hosts/hook-cli.ts
async function main() {
  const deadlineAt = Date.now() + PREPARE_DEADLINE_MS, declared = process.env.TOKEMIZER_CLIENT?.split("/")[0];
  const arg = process.argv[2], host = arg === "copilot" && declared === "vscode" ? "vscode" : arg;
  const timer = setTimeout(() => finish({}), PREPARE_DEADLINE_MS);
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of process.stdin) {
      const b = Buffer.from(chunk);
      bytes += b.length;
      if (bytes > 1024 * 1024) return {};
      chunks.push(b);
    }
  } finally {
    clearTimeout(timer);
  }
  const raw = Buffer.concat(chunks);
  if (host === "copilot" && process.argv[3] === "pre-mcp") return copilotMcpHook(raw);
  return dispatchNodeHook(host, raw, {
    origin: process.env.TOKEMIZER_AGENT_ORIGIN,
    workspaceRoot: process.env.TOKEMIZER_WORKSPACE_ROOT,
    editorRemote: process.env.TOKEMIZER_EDITOR_REMOTE === "1",
    sessionStart: process.argv[3] === "session",
    deadlineAt
  });
}
var finished = false;
function finish(value = {}) {
  if (finished) return;
  finished = true;
  process.stdout.write(JSON.stringify(value) + "\n", () => process.exit(0));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().then(finish, () => finish());
export {
  dispatchNodeHook
};
