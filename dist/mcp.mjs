#!/usr/bin/env node

// src/hosts/mcp-cli.ts
import { AsyncLocalStorage } from "node:async_hooks";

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
var LIMIT = 2e6;
var MAX_ROWS = 24;
var FRAME = 2 * MAX_BYTES + 4096;
var supported = { codex: "codex-shell-result", copilot: "copilot-shell-result", vscode: "copilot-shell-result", "gemini-cli": "gemini-shell-result" };
var tag = (k, s) => createHmac("sha256", k).update(s).digest("hex");
var equal = (a, b) => hex(a) && hex(b) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
function transportSession(host2, metadata) {
  if (host2 !== "codex" || !metadata || typeof metadata !== "object" || Array.isArray(metadata) || !Object.hasOwn(metadata, "threadId")) return;
  const value = metadata.threadId;
  return sid(value) ? value : void 0;
}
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
  const key2 = createHmac("sha256", token).update(domain).digest(), port = 4e4 + key2.readUInt16BE(0) % 9e3;
  return { key: key2, port, domain, account: before.account };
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
function createShellRecoveryOwner(s) {
  const owners = /* @__PURE__ */ new Map();
  const active = /* @__PURE__ */ new Set(), starting = /* @__PURE__ */ new Map();
  let closed = false;
  const expire = (rows) => {
    for (const [k, r] of rows) if (r.expires <= Date.now()) rows.delete(k);
  };
  function store(row, rows) {
    if (!row || typeof row.ref !== "string" || !/^cmd:[a-f0-9]{48}$/.test(row.ref) || !hex(row.policy) || typeof row.text !== "string" || Buffer.byteLength(row.text) > MAX_BYTES || hash(row.text) !== row.source || row.cap !== supported[s.host] || !Number.isSafeInteger(row.expires) || row.expires <= Date.now() || row.expires > Date.now() + TTL) throw fail();
    expire(rows);
    let total = Buffer.byteLength(row.text);
    for (const r of rows.values()) total += Buffer.byteLength(r.text);
    while (rows.size >= MAX_ROWS || total > LIMIT) {
      const key2 = rows.keys().next().value;
      if (!key2) throw fail();
      total -= Buffer.byteLength(rows.get(key2).text);
      rows.delete(key2);
    }
    rows.set(row.ref, row);
    return row.ref;
  }
  const sweep = setInterval(() => {
    for (const [id, owner] of owners) {
      expire(owner.rows);
      if (!owner.rows.size && Date.now() - owner.usedAt > TTL) {
        owner.server?.close();
        owners.delete(id);
      }
    }
  }, 1e3);
  sweep.unref();
  async function arm(id) {
    if (closed || !sid(id)) return;
    const ctx = await context(s, id).catch(() => void 0);
    if (!ctx || closed) return;
    const existing = owners.get(id);
    if (existing?.ctx.key.equals(ctx.key)) {
      existing.usedAt = Date.now();
      return;
    }
    if (existing) {
      existing.rows.clear();
      existing.server?.close();
      owners.delete(id);
    }
    if (owners.size >= 8) return;
    const rows = /* @__PURE__ */ new Map();
    const server = createServer((sock) => {
      if (active.size >= 8) {
        sock.destroy();
        return;
      }
      active.add(sock);
      sock.once("close", () => active.delete(sock));
      const expiry = setTimeout(() => sock.destroy(), 500);
      sock.on("close", () => clearTimeout(expiry));
      sock.on("error", () => {
      });
      const n = randomBytes(32).toString("hex");
      line(sock, FRAME, (v) => {
        const row = JSON.parse(unseal(ctx.key, n, v));
        const current = owners.get(id);
        if (closed || current?.rows !== rows) throw fail();
        current.usedAt = Date.now();
        sock.end(tag(ctx.key, "accepted:" + n + ":" + store(row, rows)) + "\n");
      });
      sock.write(n + ":" + tag(ctx.key, "hello:" + n) + "\n");
    });
    server.unref();
    server.on("error", () => {
    });
    const listening = await new Promise((ok) => {
      server.once("error", () => ok(false));
      server.listen({ host: "127.0.0.1", port: ctx.port, exclusive: true }, () => ok(true));
    });
    if (!listening || closed) {
      if (listening) server.close();
      return;
    }
    owners.set(id, { ctx, server, rows, usedAt: Date.now() });
  }
  return {
    async arm(id) {
      let wait = starting.get(id);
      if (!wait) {
        if (starting.size >= 8) return;
        wait = arm(id).finally(() => starting.delete(id));
        starting.set(id, wait);
      }
      await wait;
    },
    receive(id, row, ctx) {
      if (closed || !isCliRecoveryHost(s.host)) throw fail();
      let existing = owners.get(id);
      if (existing && !existing.ctx.key.equals(ctx.key)) {
        existing.rows.clear();
        existing.server?.close();
        owners.delete(id);
        existing = void 0;
      }
      if (!existing) {
        if (owners.size >= 8) throw fail();
        existing = { ctx, rows: /* @__PURE__ */ new Map(), usedAt: Date.now() };
        owners.set(id, existing);
      }
      existing.usedAt = Date.now();
      return store(row, existing.rows);
    },
    async expand(id, a, signal) {
      const o = id && owners.get(id);
      if (!o || signal?.aborted) throw fail();
      expire(o.rows);
      const validContext = async () => {
        const now = await context(s, id);
        if (signal?.aborted || now.domain !== o.ctx.domain || !now.key.equals(o.ctx.key)) throw fail();
      };
      await validContext();
      const end = Date.now() + PREPARE_DEADLINE_MS, cap = supported[s.host];
      const api = await s.currentApi(end, cap), info = await api.access(end);
      if (info.account !== o.ctx.account || (info.paused.includes(cap) || info.paused.includes("*"))) throw fail();
      await validContext();
      if (a.handle === "cmd:list") {
        if (Object.keys(a).length !== 1) throw fail();
        return { sources: [...o.rows.values()].reverse().filter((r) => r.expires > Date.now() && r.policy === info.policyVersion).map((r) => ({ handle: r.ref, source_version: r.source, capability: r.cap, expires_at: new Date(r.expires).toISOString() })) };
      }
      const row = o.rows.get(String(a.handle));
      if (!row || row.policy !== info.policyVersion || a.source_version !== void 0 && a.source_version !== row.source) throw fail();
      const valid3 = async () => {
        if (row.expires <= Date.now() || o.rows.get(row.ref) !== row) throw fail();
        await validContext();
      };
      const parts = row.text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
      let first = a.start_line ?? 1, last = a.end_line ?? first;
      if (a.contains !== void 0) {
        if (typeof a.contains !== "string" || a.start_line !== void 0 || a.end_line !== void 0) throw fail();
        first = parts.findIndex((l) => l.includes(a.contains)) + 1;
        last = first;
      }
      if (typeof first !== "number" || typeof last !== "number" || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > parts.length || last - first >= 200) throw fail();
      let text2 = parts.slice(first - 1, last).join("");
      if (a.start_column !== void 0 || a.end_column !== void 0) {
        if (first !== last || typeof a.start_column !== "number" || typeof a.end_column !== "number" || !Number.isSafeInteger(a.start_column) || !Number.isSafeInteger(a.end_column) || a.start_column < 1 || a.end_column < a.start_column || a.end_column > Array.from(text2.replace(/[\r\n]+$/, "")).length) throw fail();
        text2 = Array.from(text2).slice(a.start_column - 1, a.end_column).join("");
      }
      if (Buffer.byteLength(text2) > 16384) throw fail();
      await valid3();
      return text2;
    },
    close() {
      closed = true;
      clearInterval(sweep);
      for (const { server, rows } of owners.values()) {
        rows.clear();
        server?.close();
      }
      for (const sock of active) sock.destroy();
      owners.clear();
    }
  };
}
var isCliRecoveryHost = (host2) => host2 === "copilot" || host2 === "gemini-cli";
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
var maxTickets = 32;
var ticketTtl = TTL;
function rangeDigest(a) {
  return hash(JSON.stringify(Object.entries(a).filter(([k]) => k !== "handle").sort(([a2], [b]) => a2 < b ? -1 : a2 > b ? 1 : 0)));
}
async function cliRequest(s, id, operation, deadline, signal, pinned) {
  if (!isCliRecoveryHost(s.host) || !hex(id) || signal?.aborted || Date.now() >= deadline) throw fail();
  const ctx = await context(s, id, pinned), key2 = await rendezvousKey(s, id);
  if (signal?.aborted || Date.now() >= deadline) throw fail();
  return new Promise((ok, no) => {
    const sock = createConnection({ host: "127.0.0.1", port: addr(s) });
    const timer = setTimeout(() => finish(), Math.min(PREPARE_DEADLINE_MS, Math.max(0, deadline - Date.now())));
    let settled = false;
    const abort = () => finish();
    function finish(result2) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      sock.destroy();
      if (result2 && !signal?.aborted) ok(result2.value);
      else no(fail());
    }
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) return finish();
    sock.on("error", () => finish());
    sock.on("close", () => finish());
    const nonce = randomBytes(32).toString("hex");
    line(sock, 132, (hello) => {
      const [peer, proof] = hello.split(":");
      if (!hex(peer) || hello.length !== 129 || !equal(proof, tag(key2, "cli-peer:" + nonce + ":" + peer))) return finish();
      const transcript = nonce + ":" + peer;
      line(sock, maxReply, (result2) => {
        const decoded = JSON.parse(unseal(key2, "cli-reply:" + transcript, result2));
        if (decoded.ok === true) finish(decoded);
        else finish();
      });
      void context(s, id, pinned, true).then((current) => {
        if (!current.key.equals(ctx.key) || signal?.aborted || sock.destroyed || Date.now() >= deadline) return finish();
        const request = { folder: resolve(s.openedFolder), domain: hash(ctx.domain), operation };
        sock.write(seal(key2, "cli-request:" + transcript, Buffer.from(JSON.stringify(request))) + "\n");
      }).catch(() => finish());
    });
    sock.once("connect", () => sock.write(id + ":" + nonce + "\n"));
  });
}
function createCliRecoveryBridge(s, owner, select) {
  const tickets = /* @__PURE__ */ new Map();
  const active = /* @__PURE__ */ new Set();
  const folders = /* @__PURE__ */ new Map();
  let closed = false, server, binding;
  const gc = () => {
    for (const [ticket, row] of tickets) if (row.expires <= Date.now()) tickets.delete(ticket);
  };
  async function perform(id, o, signal, scoped, current) {
    signal.throwIfAborted();
    let chosen = owner;
    const folder = resolve(scoped.openedFolder);
    if (s.host === "copilot" && folder !== resolve(s.openedFolder)) {
      let existing = folders.get(folder);
      if (!existing) {
        if (o.op !== "store" || folders.size >= 8) throw fail();
        existing = { owner: createShellRecoveryOwner(scoped), usedAt: Date.now() };
        folders.set(folder, existing);
      }
      existing.usedAt = Date.now();
      chosen = existing.owner;
    }
    if (o.op === "store" && id !== vaultId) return chosen.receive(id, o.row, current);
    if (o.op === "expand" && s.host === "copilot" && id !== vaultId) return chosen.expand(id, o.args, signal);
    if (s.host !== "gemini-cli" || !(o.op === "issue" || o.op === "redeem") || !o.args || typeof o.args !== "object" || Array.isArray(o.args)) throw fail();
    const ctx = await context(s, vaultId, void 0, true);
    signal.throwIfAborted();
    gc();
    const handle = o.args.handle;
    if (typeof handle !== "string") throw fail();
    if (o.op === "issue" && id !== vaultId && handlePattern.test(handle) && tickets.size < maxTickets) {
      const token = "cmd:proof:" + randomBytes(24).toString("hex");
      tickets.set(token, { id, handle, digest: rangeDigest(o.args), expires: Date.now() + ticketTtl, domain: ctx.domain, key: ctx.key });
      return token;
    }
    if (o.op === "redeem" && id === vaultId && ticketPattern.test(handle)) {
      const ticket = tickets.get(handle);
      if (!ticket || ticket.digest !== rangeDigest(o.args) || ticket.domain !== ctx.domain || !ticket.key.equals(ctx.key)) throw fail();
      tickets.delete(handle);
      return owner.expand(ticket.id, { ...o.args, handle: ticket.handle }, signal);
    }
    throw fail();
  }
  function accept(socket) {
    if (closed || active.size >= 16) {
      socket.destroy();
      return;
    }
    active.add(socket);
    const controller = new AbortController();
    const timer = setTimeout(() => socket.destroy(), PREPARE_DEADLINE_MS);
    socket.once("close", () => {
      active.delete(socket);
      clearTimeout(timer);
      controller.abort();
    });
    socket.on("error", () => {
    });
    line(socket, 132, (hello) => {
      const [id, nonce] = hello.split(":");
      if (!hex(id) || !hex(nonce) || hello.length !== 129) {
        socket.destroy();
        return;
      }
      void rendezvousKey(s, id).then((key2) => {
        if (socket.destroyed) return;
        const peer = randomBytes(32).toString("hex"), transcript = nonce + ":" + peer;
        line(socket, maxRequest, (frame) => {
          const request = JSON.parse(unseal(key2, "cli-request:" + transcript, frame));
          if (typeof request.folder !== "string" || request.folder.length > 1024 || !isAbsolute(request.folder) || request.folder.includes("\0") || !hex(request.domain) || !request.operation) throw fail();
          const folder = resolve(request.folder), scoped = folder === resolve(s.openedFolder) ? s : s.host === "copilot" ? select?.(folder) : void 0;
          if (!scoped) throw fail();
          void context(scoped, id, void 0, true).then(async (current) => {
            if (hash(current.domain) !== request.domain) throw fail();
            const value = await perform(id, request.operation, controller.signal, scoped, current);
            const latest = await context(scoped, id, void 0, true);
            if (!latest.key.equals(current.key) || socket.destroyed) throw fail();
            socket.end(seal(key2, "cli-reply:" + transcript, Buffer.from(JSON.stringify({ ok: true, value }))) + "\n");
          }).catch(() => socket.destroy());
        });
        socket.write(peer + ":" + tag(key2, "cli-peer:" + transcript) + "\n");
      }).catch(() => socket.destroy());
    });
  }
  async function start() {
    if (closed || server) return;
    if (!binding) binding = new Promise((done) => {
      const listener = createServer(accept);
      listener.unref();
      listener.once("error", () => done());
      listener.listen({ host: "127.0.0.1", port: addr(s), exclusive: true }, () => {
        if (closed) listener.close();
        else server = listener;
        done();
      });
    }).finally(() => {
      binding = void 0;
    });
    await binding;
  }
  const sweep = setInterval(() => {
    gc();
    for (const [folder, bucket] of folders) if (Date.now() - bucket.usedAt > 2 * TTL) {
      bucket.owner.close();
      folders.delete(folder);
    }
    if (!server) void start().catch(() => {
    });
  }, 1e3);
  sweep.unref();
  return {
    start,
    expand(id, args, signal, folder) {
      const end = Date.now() + PREPARE_DEADLINE_MS;
      if (s.host === "gemini-cli" && typeof args.handle === "string" && ticketPattern.test(args.handle)) return cliRequest(s, vaultId, { op: "redeem", args }, end, signal);
      if (s.host === "copilot" && sid(id) && folder && isAbsolute(folder)) {
        const scoped = resolve(folder) === resolve(s.openedFolder) ? s : select?.(folder);
        if (scoped) return cliRequest(scoped, cliId(scoped, id), { op: "expand", args }, end, signal);
      }
      throw fail();
    },
    close() {
      closed = true;
      clearInterval(sweep);
      tickets.clear();
      server?.close();
      for (const f of folders.values()) f.owner.close();
      folders.clear();
      for (const sock of active) sock.destroy();
    }
  };
}

// src/hosts/copilot-session.ts
import { isAbsolute as isAbsolute2, parse } from "node:path";
var COPILOT_SESSION_META = "tokemizer.com/copilot-session-id";
var COPILOT_WORKSPACE_META = "tokemizer.com/copilot-workspace";
var COPILOT_CALL_META = "com.github.copilot/toolCallId";
var asRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
var sessionId = (value) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
var callId = (value) => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,512}$/.test(value);
var workspace = (value) => typeof value === "string" && value.length <= 4096 && !value.includes("\0") && isAbsolute2(value) && // A Windows root-relative path can otherwise resolve against the plugin's drive.
(process.platform !== "win32" || parse(value).root.length > 1);
function copilotNativeMeta(metadata) {
  const meta = asRecord(metadata);
  if (!meta || !Object.hasOwn(meta, COPILOT_SESSION_META) || !Object.hasOwn(meta, COPILOT_WORKSPACE_META) || !Object.hasOwn(meta, COPILOT_CALL_META) || !callId(meta[COPILOT_CALL_META]) || !sessionId(meta[COPILOT_SESSION_META]) || !workspace(meta[COPILOT_WORKSPACE_META])) return;
  return meta;
}
function copilotTransportSession(metadata) {
  return copilotNativeMeta(metadata)?.[COPILOT_SESSION_META];
}
function copilotTransportWorkspace(metadata) {
  return copilotNativeMeta(metadata)?.[COPILOT_WORKSPACE_META];
}

// src/hosts/mcp-cli.ts
import { spawn as spawn2 } from "node:child_process";
import { homedir as homedir3 } from "node:os";
import { isAbsolute as isAbsolute3, resolve as resolve2 } from "node:path";

// src/api.ts
var hash2 = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
var integer = (x) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
var name = (s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
function object(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
}
function cardProjection(d, h, released = false) {
  const receipt = object(d.preparation_receipt);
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
  const d = object(body.detail ?? body);
  if (body.original_available === false || object(body.preparation_receipt).representation === "redacted" || d.original_available === false || object(d.preparation_receipt).representation === "redacted") return new AgentApiError("error", true);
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
function digestText(text2) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text2)).then((buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join(""));
}
function createAgentTransport(io2, options) {
  const origin2 = new URL(options.origin);
  if (origin2.pathname !== "/" || origin2.username || origin2.password || origin2.search || origin2.hash || !(origin2.protocol === "https:" || origin2.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(origin2.hostname)) || !name(options.host) || !options.credential.value.trim()) throw new AgentApiError("unsupported");
  const oauth = options.credential.kind === "bearer";
  const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
  const headers = new Headers({ "X-Tokemizer-Client": options.host + "/" + contract.version });
  headers.set(oauth ? "Authorization" : "X-API-Key", (oauth ? "Bearer " : "") + options.credential.value);
  return (target2, init, signal) => {
    const u = new URL(target2, origin2);
    if (u.origin !== origin2.origin || u.username || u.password || u.hash || !(u.pathname === endpoint || u.pathname === endpoint + "/commit") || [...u.searchParams].some(([k, v]) => k === "site" ? !name(v) : !["commit", "remove_pii"].includes(k) || !["true", "false"].includes(v))) {
      throw new AgentApiError("unsupported", true);
    }
    const h = new Headers(headers);
    if (init.body !== void 0) h.set("Content-Type", "application/json");
    return io2.fetch(u, {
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
function createAgentApi(io2, options) {
  const fetchDraft = createAgentTransport(io2, options);
  const oauth = options.credential.kind === "bearer";
  const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
  async function request(path3, deadlineAt, body, capability, caller) {
    const cancelled = () => {
      if (caller?.aborted) throw new AgentApiError("timeout", true);
    };
    cancelled();
    const remaining = Math.floor(deadlineAt - io2.now());
    if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 2147483647) throw new AgentApiError("timeout");
    const timeout = AbortSignal.timeout(remaining);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    let response, data = {};
    try {
      response = await fetchDraft(endpoint + path3, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : void 0 }, signal);
      if (response.status !== 204) {
        const raw = await response.text();
        try {
          data = object(JSON.parse(raw));
        } catch {
        }
      }
    } catch {
      if (response?.ok) throw new AgentApiError(signal.aborted ? "timeout" : "unsupported", true);
      if (response) {
        const error3 = rejected(response.status, {});
        if (error3.denied) throw error3;
        cancelled();
        throw error3;
      }
      cancelled();
      throw new AgentApiError(signal.aborted ? "timeout" : "offline");
    }
    if (!response.ok) {
      const error3 = rejected(response.status, data);
      if (error3.denied) throw error3;
      cancelled();
      throw error3;
    }
    cancelled();
    if (capability && paused(response.headers).includes(capability)) {
      if (data.original_available === false || object(data.preparation_receipt).representation === "redacted" || data.status === "blocked")
        throw new AgentApiError("paused", true);
      throw new AgentApiError("paused");
    }
    return { response, data };
  }
  return {
    async access(deadlineAt = io2.now() + PREPARE_DEADLINE_MS, removePii, signal) {
      const { response } = await request("?commit=true" + (removePii === void 0 ? "" : "&remove_pii=" + String(removePii)), deadlineAt, void 0, void 0, signal);
      const h = response.headers, account = h.get("X-Tokemizer-Account"), policyVersion = h.get("X-Tokemizer-Policy-Version"), copyVersion = h.get("X-Tokemizer-Draft-Copy-Version"), localProfile = h.get("X-Tokemizer-Local-Log-Profile");
      if (response.status !== 204 || !hash2(account) || !hash2(policyVersion) || !hash2(copyVersion)) throw new AgentApiError("unsupported");
      return { account, policyVersion, copyVersion, savedToday: saved(h), paused: paused(h), ...localProfile && { localProfile } };
    },
    async prepare(input) {
      const { operationId, capability, deadlineAt, text: text2 } = input;
      if (input.policy !== void 0 && !["context", "strict_shrink"].includes(input.policy) || input.removePii !== void 0 && typeof input.removePii !== "boolean" || input.representation && input.policy === "strict_shrink" || !hash2(operationId) || !name(capability) || !text2.trim() || text2.includes("\0") || (input.representation === "outline" ? input.exact || !["python", "typescript", "tsx"].includes(input.language ?? "") : input.representation !== void 0 || input.language !== void 0))
        return { kind: "failed", reason: "unsupported" };
      if (new TextEncoder().encode(text2).length > MAX_BYTES) return { kind: "failed", reason: "too_large" };
      if (input.budget !== void 0 && (!integer(input.budget) || input.budget < 1 || input.budget > 32768))
        return { kind: "failed", reason: "unsupported" };
      try {
        const { data, response } = await request("", deadlineAt, {
          prompt: text2,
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
            deadline_ms: Math.max(25, Math.floor(deadlineAt - io2.now()))
          }
        }, capability, input.signal);
        const r = object(data.preparation_receipt);
        const matches = r.draft_request_id === operationId && hash2(r.policy_version);
        if (data.status === "optimized" && !("optimized_output" in data) && data.operation_id === operationId && matches && hash2(r.operation_id) && hash2(r.source_version) && (r.representation !== "original" || r.source_version === await digestText(text2)) && r.status === "optimized" && integer(r.saved_tokens) && r.saved_tokens > 0 && typeof data.release_token === "string" && data.release_token && typeof data.original_available === "boolean" && r.representation === (data.original_available ? "original" : "redacted")) {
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
          const originalPermitted = permission && matches && r.schema_version === 1 && r.status === "unchanged" && r.representation === "original" && r.saved_tokens === 0 && integer(r.input_tokens) && r.input_tokens > 0 && r.permitted_tokens === r.input_tokens && hash2(r.operation_id) && r.source_version === await digestText(text2) && data.original_available !== false && (!("optimized_output" in data) || data.optimized_output === text2);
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
        const r = object(data.preparation_receipt), h = response.headers;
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
  const { io: io2, store, host: host2 } = options;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(host2)) throw fail2("invalid host");
  const origin2 = baseOrigin(options.origin), resource = origin2 + RESOURCE, oauth = resource + "/oauth";
  const client = "tokemizer-" + host2;
  const sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  async function request(url, init) {
    try {
      return await io2.fetch(url, {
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
  const clientHeader = { "X-Tokemizer-Client": host2 + "/0.2.5" };
  const form = (path3, fields) => request(oauth + path3, {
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
  async function accountOf(headers, key2) {
    const res = await request(
      key2 ? origin2 + "/api/v1/optimize" : resource + "/drafts",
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
    if (!d || d.origin !== origin2 || d.client_id !== client) throw fail2("credential belongs to another service or host");
    if (!/^[a-f0-9]{32}$/.test(d.installation_id) || !ACCOUNT.test(d.account) || !(nonempty(d.api_key) ? !("access_token" in d || "refresh_token" in d) : nonempty(d.access_token) && nonempty(d.refresh_token) && positive(d.expires_at))) throw fail2("invalid local credential");
    return d;
  }
  const fresh = (s) => "api_key" in s || s.expires_at > io2.now() + GRACE_MS;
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
    const next = rotated(d, s, io2.now());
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
      if (url.origin !== origin2 || url.username || url.password) throw fail2("unexpected verification site");
      const expires = io2.now() + d.expires_in * 1e3;
      let interval = (typeof d.interval === "number" ? d.interval : 5) * 1e3;
      io2.notify("Enter the Tokemizer sign-in code: " + d.user_code);
      await io2.openUrl(url.href);
      while (io2.now() + interval < expires) {
        await sleep(interval);
        if (io2.now() >= expires) break;
        const r = await form("/token", { grant_type: DEVICE_GRANT, device_code: d.device_code, installation_id });
        const reply = await data(r);
        if (r.ok) {
          const grant = rotated(reply, { client_id: client, origin: origin2, installation_id, account: "" }, io2.now());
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
    async saveApiKey(key2) {
      if (!nonempty(key2)) throw fail2("invalid API key");
      const account = await accountOf({ "X-API-Key": key2 }, true);
      const entry = { origin: origin2, client_id: client, installation_id: installId(), account, api_key: key2 };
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
  const url = new URL(c.origin), origin2 = url.origin;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password || !(url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw error();
  const endpoint = origin2 + "/api/mcp/agent/oauth/workspace_confirmation";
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
  async function post(path3, payload, id) {
    const auth = await c.session();
    if (!match(auth, id) || !auth?.headers.Authorization?.startsWith("Bearer ")) throw error();
    return c.io.fetch(endpoint + path3, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: { Authorization: auth.headers.Authorization, "Content-Type": "application/json", "X-Tokemizer-Client": c.host + "/0.2.5" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8e3)
    });
  }
  async function change(folder, action2) {
    const s = await context2(folder);
    if (!s) return false;
    if (!s.record) return false;
    await update(folder, s, (old) => {
      if (!old) throw error();
      if (action2 === "revoke") return null;
      const paused2 = action2 === "pause";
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
      if (verification.origin !== origin2 || verification.username || verification.password || typeof d.confirmation_code !== "string" || !d.confirmation_code || !positive2(d.expires_in) || !positive2(d.interval)) throw error();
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
      const key2 = JSON.stringify([s.id.account, s.root]);
      if (reminders.has(key2)) return false;
      reminders.add(key2);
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
  const digest3 = await crypto.subtle.digest("SHA-256", new Uint8Array(raw));
  return Array.from(new Uint8Array(digest3), (b) => b.toString(16).padStart(2, "0")).join("");
}
function lines(text2) {
  return text2.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
}
function clip(text2, first, last, max) {
  const all = lines(text2);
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
function createWorkspace(io2, openedRoot, authorize) {
  async function check(scope2, input) {
    if (scope2.kind === "missing_git") fail3("Install Git to use Tokemizer workspace features in this repository.");
    const grant = await authorize(scope2, input);
    const age = io2.now() - grant.validatedAt;
    if (grant.allowed !== true || !Number.isFinite(age) || age < 0 || age >= RECHECK_AFTER_MS)
      fail3("Workspace access needs a current approval.");
  }
  async function begin(input) {
    const scope2 = await io2.scope(openedRoot);
    await check(scope2, input);
    return scope2;
  }
  async function snapshot(scope2, name2, patch = false, staged = false) {
    name2 = relativeWorkspacePath(name2);
    if (patch && scope2.kind !== "git") fail3("Git history is unavailable.");
    const raw = patch ? await io2.patch(scope2, name2, staged, MAX_BYTES) : await io2.read(scope2, name2, MAX_BYTES);
    const text2 = decode(raw);
    return { path: name2, source_version: await version(raw), text: text2 };
  }
  async function finish(scope2, input, paths) {
    const fresh = await io2.scope(openedRoot);
    if (fresh.kind !== scope2.kind || fresh.root !== scope2.root || fresh.approvalRoot !== scope2.approvalRoot) fail3("Workspace scope changed.");
    await io2.recheck?.(scope2, [...new Set(paths)]);
    await check(fresh, input);
  }
  return {
    async capabilities() {
      const scope2 = await io2.scope(openedRoot);
      if (scope2.kind === "missing_git")
        return { read: false, search: false, diff: false, missing: "git" };
      await check(scope2, "read");
      return { read: true, search: true, diff: scope2.kind === "git" };
    },
    async read(name2) {
      const scope2 = await begin("read"), result2 = await snapshot(scope2, name2);
      const lang = { py: "python", ts: "typescript", tsx: "tsx" }[name2.split(".").pop()?.toLowerCase()];
      if (lang && result2.text.length >= MIN_AUTO_REMOTE_CHARS) {
        result2.language = lang;
        result2.representation = "outline";
      }
      await finish(scope2, "read", [name2]);
      return result2;
    },
    async ranges(request) {
      if (!request.length || request.length > 8) fail3("Choose one to eight ranges.");
      const scope2 = await begin("read"), cache = /* @__PURE__ */ new Map();
      const result2 = [];
      let bytes = 0;
      for (const r of request) {
        let src = cache.get(r.path);
        if (!src) {
          src = await snapshot(scope2, r.path);
          cache.set(r.path, src);
        }
        if (r.version !== void 0 && r.version !== src.source_version) fail3("Workspace source version changed.");
        const range = clip(src.text, r.first, r.last, 100);
        bytes += new TextEncoder().encode(range.text).length;
        if (bytes > MAX_BYTES) fail3("Workspace source ranges exceed the budget.");
        result2.push({ path: r.path, source_version: src.source_version, ...range });
      }
      await finish(scope2, "read", [...cache.keys()]);
      return result2;
    },
    async recover(name2, expected, first, last, patch = false, staged = false) {
      const scope2 = await begin("recovery"), src = await snapshot(scope2, name2, patch, staged);
      if (src.source_version !== expected) fail3("Workspace source version changed.");
      const excerpt = clip(src.text, first, last, 40).text;
      if (new TextEncoder().encode(excerpt).length > 8e3) fail3("Choose a smaller exact line range.");
      await finish(scope2, "recovery", [name2]);
      return excerpt;
    },
    async diff(name2, staged = false) {
      const scope2 = await begin("read"), src = await snapshot(scope2, name2, true, staged);
      await finish(scope2, "read", [name2]);
      return src;
    },
    async search(query, { limit = 25, cursor, within = "" } = {}) {
      if (!query.trim() || query.length > 128 || /[\r\n\0]/.test(query) || !Number.isSafeInteger(limit) || limit < 1 || limit > 25) fail3("Choose a short literal and a bounded page.");
      if (within) relativeWorkspacePath(within);
      if (cursor) {
        relativeWorkspacePath(cursor.path);
        if (!Number.isSafeInteger(cursor.line) || cursor.line < 1) fail3("Invalid cursor.");
      }
      const scope2 = await begin("read");
      const names = [...new Set(await io2.list(scope2, within))].filter((p) => eligible(p) && (!within || p === within || p.startsWith(within + "/")) && (!cursor || p >= cursor.path)).sort();
      const groups = [];
      let remaining = limit, scanned = 0, next = null;
      outer: for (let pos = 0; pos < names.length; ) {
        const slots = Math.min(16, Math.floor((SCAN_CAP - scanned) / FILE_CAP));
        if (!slots) {
          next = { path: names[pos], line: 1 };
          break;
        }
        const fast = !!io2.screen && pos >= 16 && names.length - pos >= 1024;
        const batch = names.slice(pos, pos + (fast ? 2e4 : slots));
        const pre = fast ? await io2.screen(scope2, batch, query, FILE_CAP, SCAN_CAP - scanned) : void 0;
        const count = pre?.count ?? batch.length;
        if (pre) scanned += pre.bytes;
        const reads = pre ? void 0 : await Promise.all(batch.map(async (name2) => {
          try {
            return await io2.read(scope2, name2, FILE_CAP);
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
          let text2;
          try {
            text2 = decode(raw);
          } catch (e) {
            if (isSkip(e)) continue;
            throw e;
          }
          if (!text2.includes(query)) continue;
          const all = lines(text2), snippets = [];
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
      await finish(scope2, "read", groups.map((g) => g.path));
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
  const fs = await import("node:fs"), path3 = await import("node:path");
  const arg = workerData, budget = new Int32Array(arg.budget);
  const needle = Buffer.from(arg.needle), hits = [];
  const same2 = (a, b) => path3.relative(a, b) === "";
  const missing = (e) => ["ENOENT", "ENOTDIR", "ELOOP"].includes(e.code ?? "");
  const canonical = fs.realpathSync.native;
  function guarded(p) {
    if (!same2(canonical(p), p)) return false;
    for (let d = path3.dirname(p); !same2(d, arg.root); d = path3.dirname(d)) {
      if (!same2(canonical(d), d) || fs.lstatSync(d).isSymbolicLink() || fs.lstatSync(path3.join(d, ".git"), { throwIfNoEntry: false })) return false;
      if (path3.dirname(d) === d) return false;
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
    const p = path3.join(arg.root, arg.names[j]);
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
function createNodeCredentialStore(host2, privateDir = privateDirectory()) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(host2) || host2.length > 80) throw new Error("Invalid Tokemizer host.");
  const file = join(privateDir, host2 + ".json"), lock = join(privateDir, host2 + ".lock");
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

// src/hosts/mcp-stdio.ts
async function serveMcpStdio(session3, input, output) {
  const jobs = /* @__PURE__ */ new Set();
  const cap = 15e5;
  let parts = [];
  let bytes = 0, oversized = false;
  const send = (o) => {
    if (o !== void 0 && !output.destroyed) output.write(JSON.stringify(o) + "\n");
  };
  const invalid = () => send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON frame" } });
  const frame = () => {
    if (oversized) {
      invalid();
      return;
    }
    let msg;
    try {
      msg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, bytes)));
    } catch {
      invalid();
      return;
    }
    const task = session3.handle(msg).then(send);
    jobs.add(task);
    void task.then(() => jobs.delete(task), () => jobs.delete(task));
  };
  try {
    for await (const chunk of input) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (let start = 0; start < b.length; ) {
        const eol = b.indexOf(10, start), end = eol < 0 ? b.length : eol;
        if (!oversized) {
          const n = end - start;
          if (bytes + n > cap) {
            oversized = true;
            parts = [];
            bytes = 0;
          } else if (n) {
            parts.push(b.subarray(start, end));
            bytes += n;
          }
        }
        if (eol < 0) break;
        frame();
        parts = [];
        bytes = 0;
        oversized = false;
        start = eol + 1;
      }
    }
  } finally {
    session3.close();
    await Promise.allSettled(jobs);
  }
}

// src/hosts/paste-card.ts
import { createHash as createHash2 } from "node:crypto";

// ../../backend/routers/paste_card.html
var paste_card_default = '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="color-scheme" content="light dark">\n  <title>Tokemizer Paste</title>\n  <style>\n    :root {\n      color-scheme: light dark;\n      --paste-border: var(--color-border-primary, light-dark(#c8c4bd, #55524d));\n      --paste-control-border: light-dark(#817d75, #827e76);\n      --paste-surface: var(--color-background-secondary, light-dark(#f7f6f3, #262521));\n    }\n    body {\n      margin: 0;\n      color: var(--color-text-primary, light-dark(#191916, #f5f3ef));\n      font: 14px/1.5 var(--font-sans, system-ui), sans-serif;\n    }\n    main { padding: 16px }\n    h1 { font-size: 18px; font-weight: 650; line-height: 1.3; margin: 0 0 16px }\n    label { display: block; font-weight: 600; margin-bottom: 6px }\n    .source-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 8px }\n    .source-heading kbd {\n      padding: 1px 6px; border: 1px solid var(--paste-border); border-radius: 4px;\n      font: 12px/1.4 var(--font-mono, ui-monospace), monospace;\n    }\n    .paste-option { display: flex; align-items: center; gap: 8px; width: fit-content; min-height: 44px; margin: 4px 0 0 }\n    .paste-option input { margin: 0; width: 16px; height: 16px }\n    textarea {\n      display: block; width: 100%; box-sizing: border-box; resize: vertical;\n      min-height: 108px; max-height: 280px; padding: 10px 12px;\n      border: 1px solid var(--paste-control-border);\n      border-radius: 8px; color: inherit;\n      background: var(--paste-surface);\n      font: 13px/1.5 var(--font-mono, ui-monospace), monospace;\n    }\n    textarea[readonly] { field-sizing: content; min-height: 72px }\n    #source-reference { min-height: 48px; resize: none }\n    button {\n      min-height: 44px; font: inherit; font-weight: 600; cursor: pointer; padding: 7px 12px;\n      border: 1px solid var(--paste-control-border);\n      border-radius: 7px; color: inherit; background: transparent;\n    }\n    #prepare, #add-to-draft, #add-to-draft[hidden] + #copy {\n      color: light-dark(white, #20201c); background: light-dark(#292824, #edece5);\n      border-color: transparent;\n    }\n    button:disabled { cursor: default; opacity: .6 }\n    :focus-visible { outline: 2px solid var(--color-ring-primary, #587a9d); outline-offset: 2px }\n    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px }\n    p { margin: 8px 0 0; color: var(--color-text-secondary, light-dark(#595651, #c0bdb4)) }\n    #prepared-paste, .status-card:has(#progress:not([hidden])) {\n      border: 1px solid var(--paste-border); border-radius: 10px; padding: 12px;\n      background: var(--paste-surface);\n    }\n    #receipt { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin: 0 0 8px }\n    #savings { color: var(--color-text-success, light-dark(#1c6745, #7ee2a9)); font-weight: 650 }\n    #result {\n      border: 0; border-top: 1px solid var(--paste-border); border-radius: 0;\n      padding: 8px 0 0; background: transparent;\n    }\n    #status { overflow-wrap: anywhere }\n    #status:empty { margin: 0 }\n    .status-card:has(#progress:not([hidden])) {\n      display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px 12px;\n    }\n    #review:not([hidden]) + .status-card:has(#progress:not([hidden])) { margin-top: 12px }\n    .status-card:has(#progress:not([hidden])) #status { margin: 0; color: inherit; font-weight: 600 }\n    progress { grid-column: 1 / -1; width: 100%; height: 6px; accent-color: currentColor }\n    [hidden] { display: none }\n  </style>\n  <script defer src="__TOKEMIZER_ORIGIN__/integrations/paste-card.js"></script>\n</head>\n<body>\n  <main data-add-to-draft="__PASTE_ADD_TO_DRAFT__" data-share-source="__PASTE_SHARE_SOURCE__">\n    <h1>Tokemizer Paste</h1>\n    <section id="prepare-panel" aria-label="Prepare pasted text">\n      <div class="source-heading">\n        <label for="source">Paste a log or diff</label>\n        <kbd id="paste-shortcut" aria-hidden="true"></kbd>\n      </div>\n      <textarea id="source" maxlength="200000" spellcheck="false" aria-describedby="paste-shortcut paste-disclosure"></textarea>\n      <p id="paste-disclosure">Preparing sends this text to Tokemizer and can use your balance.</p>\n      <label class="paste-option">\n        <input id="prepare-on-paste" type="checkbox" aria-describedby="paste-disclosure" disabled>\n        Prepare long pastes automatically\n      </label>\n      <div class="actions">\n        <button id="prepare" type="button" disabled>Prepare</button>\n        <button id="add-original" type="button" hidden>Add original to draft</button>\n        <button id="copy-original" type="button" hidden>Copy original</button>\n        <button id="choose-file" type="button" disabled>Choose text file</button>\n        <button id="load-sample" type="button" disabled>Load sample log</button>\n        <input id="source-file" type="file" hidden>\n        <button id="share-source" type="button" aria-describedby="share-note" hidden>Share as source</button>\n      </div>\n      <p id="share-note" hidden>Keeps the permitted copy on Tokemizer for up to one hour.</p>\n    </section>\n    <section id="review" aria-label="Result" hidden>\n      <div id="prepared-paste">\n        <label id="result-label" for="result">Optimized text</label>\n        <p id="receipt"><span id="counts"></span><span id="savings"></span></p>\n        <textarea id="result" readonly spellcheck="false"></textarea>\n      </div>\n      <div id="shared-file" hidden>\n        <label for="source-reference">Source reference</label>\n        <textarea id="source-reference" rows="2" readonly spellcheck="false"></textarea>\n        <p id="reference-note"></p>\n      </div>\n      <div class="actions">\n        <button id="add-to-draft" type="button" hidden>Add to draft</button>\n        <button id="copy" type="button">Copy</button>\n        <button id="again" type="button">Prepare another</button>\n      </div>\n    </section>\n    <div class="status-card">\n      <div role="status">\n        <p id="status">Connecting to Tokemizer\u2026</p>\n      </div>\n      <button id="cancel" type="button" hidden>Cancel</button>\n      <progress id="progress" aria-labelledby="status" hidden></progress>\n    </div>\n    <noscript>Tokemizer Paste requires JavaScript.</noscript>\n  </main>\n</body>\n</html>\n';

// src/delivery.ts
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
function commitFailure(result2, originalAvailable) {
  const denied = result2.kind === "denied" && !["quota", "signed_out", "paused", "timeout", "offline"].includes(result2.reason);
  return { kind: "commit_failed", failure: denied ? "denied" : "transport", originalAvailable };
}

// src/hosts/paste-card.ts
var obj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var digest2 = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
var idSchema = { type: "string", pattern: "^[a-f0-9]{64}$" };
var bool = { type: "boolean" };
var text = { type: "string", minLength: 1, maxLength: MAX_BYTES };
var schema = (properties, ...required) => ({ type: "object", properties, required, additionalProperties: false });
var result = (meta, message) => ({ content: message ? [{ type: "text", text: message }] : [], _meta: meta });
var blocked = () => result({ original_available: false, paste: { status: "blocked" } });
var unavailable = () => result({ paste: { status: "unavailable" } });
var html = paste_card_default.replace(/\r\n/g, "\n");
var uri = "ui://tokemizer/paste/" + contract.version + "-" + createHash2("sha256").update(html).digest("hex").slice(0, 16) + ".html";
var ended = (a) => a.throwIfAborted();
function createNodePasteCard(s, workspace3, prefs = createNodeCredentialStore(s.host + "-paste-preference")) {
  const cap = "editor-paste-card", pending = /* @__PURE__ */ new Map(), busy = /* @__PURE__ */ new Set();
  async function preference(enabled) {
    const identity = await s.auth.localIdentity();
    if (!identity) return false;
    if (enabled !== void 0) await prefs.locked(() => prefs.write(JSON.stringify({ ...identity, enabled })));
    let record;
    try {
      record = JSON.parse(await prefs.read() ?? "null");
    } catch {
      return false;
    }
    return obj(record) && record.account === identity.account && record.installationId === identity.installationId && record.enabled === true;
  }
  async function prepare(a, signal) {
    if (Object.keys(a).some((k) => !["prompt", "draft_request_id", "automatic_paste", "remove_pii"].includes(k)) || !digest2(a.draft_request_id) || typeof a.prompt !== "string" || !a.prompt.trim() || a.prompt.includes("\0") || Buffer.byteLength(a.prompt) > MAX_BYTES || a.remove_pii === false || "automatic_paste" in a && typeof a.automatic_paste !== "boolean") return blocked();
    const id = a.draft_request_id, prompt = a.prompt, from = await s.auth.localIdentity();
    if (!from) return blocked();
    const eligible2 = async () => a.automatic_paste !== true || workspace3 && prompt.length >= MIN_AUTO_REMOTE_CHARS && await preference() && await s.approvals.isAllowed(s.openedFolder, "prompt");
    if (!await eligible2()) return result({ paste: { status: "automatic_paste_disabled" } });
    const current = async () => {
      const now = await s.auth.localIdentity();
      return !signal.aborted && now?.account === from.account && now.installationId === from.installationId && await eligible2();
    };
    const deadlineAt = s.io.now() + PASTE_DEADLINE_MS, fingerprint = createHash2("sha256").update(prompt).digest("hex");
    const api = await s.currentApi(deadlineAt, cap);
    if (!await current()) return blocked();
    for (const [ref, entry] of pending) if (s.io.now() - entry.created >= 15 * 6e4) pending.delete(ref);
    const prior = pending.get(id);
    if (prior && (prior.account !== from.account || prior.install !== from.installationId || prior.digest !== fingerprint)) return blocked();
    const d = prior?.draft ?? await api.prepare({ operationId: id, text: prompt, policy: "strict_shrink", removePii: true, capability: cap, deadlineAt });
    if (!await current()) return blocked();
    if (d.kind === "no_reduction") return d.originalPermitted && d.cardResult ? result({ paste: d.cardResult }) : blocked();
    const fallback = async (permitted) => permitted && !(workspace3 && (await s.approvals.status(s.openedFolder))?.strict) ? unavailable() : blocked();
    if (d.kind !== "sealed") return d.kind === "failed" ? fallback(true) : blocked();
    if (!prior) {
      if (pending.size >= 32) pending.delete(pending.keys().next().value);
      pending.set(id, { account: from.account, install: from.installationId, digest: fingerprint, created: s.io.now(), draft: d });
    }
    if (s.io.now() >= deadlineAt || !await current()) return blocked();
    const r = await api.commit(id, { capability: cap, deadlineAt, sealed: d });
    if (!await current()) return blocked();
    if (r.kind === "released" && r.cardResult) return result({ paste: r.cardResult });
    if (r.kind !== "released" && commitFailure(r, true).failure === "transport") return fallback(d.originalAvailable);
    return blocked();
  }
  const version2 = async (a, signal) => {
    if (Object.keys(a).some((k) => k !== "copy_version" && k !== "remove_pii") || !digest2(a.copy_version) || a.remove_pii === false) return result({ delivery_allowed: false });
    const id = await s.auth.localIdentity();
    if (!id) return result({ delivery_allowed: false });
    const api = await s.currentApi(void 0, cap), info = await api.access(void 0, true);
    ended(signal);
    const now = await s.auth.localIdentity();
    return result({ delivery_allowed: id.account === now?.account && id.installationId === now.installationId && id.account === info.account && info.copyVersion === a.copy_version && !info.paused.includes(cap) });
  };
  return {
    uri,
    origin: s.origin,
    async readHtml(signal) {
      ended(signal);
      return html.replaceAll("__TOKEMIZER_ORIGIN__", new URL(s.origin).origin).replace("__PASTE_ADD_TO_DRAFT__", "false").replace("__PASTE_SHARE_SOURCE__", "true");
    },
    async open(signal) {
      ended(signal);
      return result({ automatic_paste: await preference() }, "Tokemizer Paste is open. Paste text or choose a text file.");
    },
    actions: [
      {
        name: "prepare_pasted_text",
        description: "Prepare a draft explicitly submitted in this card.",
        inputSchema: schema({ prompt: text, draft_request_id: idSchema, automatic_paste: bool, remove_pii: bool }, "prompt", "draft_request_id"),
        call: async (a, signal) => {
          const id = String(a.draft_request_id);
          if (busy.has(id) || busy.size >= 16) return blocked();
          busy.add(id);
          try {
            return await prepare(a, signal);
          } catch {
            return blocked();
          } finally {
            busy.delete(id);
          }
        }
      },
      { name: "paste_automation", description: "Read or change automatic Paste for this host.", inputSchema: schema({ enabled: bool }), call: async (a, signal) => {
        ended(signal);
        if (Object.keys(a).some((k) => k !== "enabled") || "enabled" in a && typeof a.enabled !== "boolean") throw Error("Invalid preference.");
        return result({ automatic_paste: await preference(a.enabled) });
      } },
      {
        name: "check_paste_delivery",
        description: "Recheck whether this prepared draft can be copied.",
        inputSchema: schema({ copy_version: idSchema, remove_pii: bool }, "copy_version"),
        call: async (a, signal) => {
          try {
            return await version2(a, signal);
          } catch {
            return result({ delivery_allowed: false });
          }
        }
      },
      { name: "save_selected_source", description: "Share a selected file for one hour of exact recovery.", inputSchema: schema({
        content: text,
        source_request_id: idSchema,
        source_type: { type: "string", enum: ["log", "diff", "text", "coding_context"] }
      }, "source_request_id", "source_type", "content"), call: async (a, signal) => {
        const { content: content2, source_type, source_request_id } = a;
        if (Object.keys(a).length !== 3 || typeof content2 !== "string" || !content2.trim() || Buffer.byteLength(content2) > MAX_BYTES || !digest2(source_request_id) || !["log", "diff", "text", "coding_context"].includes(String(source_type))) throw Error("Invalid source.");
        const grant = await s.auth.credentials();
        if (!grant) throw Error("Sign in first.");
        ended(signal);
        const r = await s.io.fetch(s.origin + "/api/mcp/agent/native-tools/save_selected_source", {
          method: "POST",
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
          headers: { ...grant.headers, "Content-Type": "application/json", "X-Tokemizer-Client": s.host + "/" + contract.version },
          body: JSON.stringify({ content: content2, source_type, source_request_id }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(PASTE_DEADLINE_MS)])
        });
        const now = await s.auth.localIdentity();
        if (!r.ok || now?.account !== grant.account || now.installationId !== grant.installationId) throw Error("Source unavailable.");
        const data = await r.json();
        if (!obj(data) || !obj(data._meta)) throw Error("Source unavailable.");
        return result(data._meta);
      } }
    ]
  };
}

// src/hosts/node.ts
var isErrno = (e, code2) => !!e && typeof e === "object" && "code" in e && e.code === code2;
function createNodeHost(ui) {
  return {
    ...ui,
    now: Date.now,
    fetch: (...args) => globalThis.fetch(...args),
    readFile: readFile2,
    rename: rename2,
    writeFile: (path3, data) => writeFile(path3, data, { mode: 384 }),
    async createExclusive(path3, data) {
      let file;
      try {
        file = await open3(path3, "wx", 384);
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
    async stat(path3) {
      try {
        const s = await lstat3(path3);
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
function createNodeSession(host2, openedFolder, options = {}) {
  const origin2 = options.origin ?? "https://www.tokemizer.com";
  const io2 = options.io ?? createNodeHost({ openUrl: async () => {
    throw Error("Open the sign-in URL from Tokemizer.");
  }, notify: () => {
  } });
  const auth = createHostAuth({ host: host2, origin: origin2, io: io2, store: createNodeCredentialStore(host2, options.credentialDir) });
  const workspaceIO = nodeWorkspaceIO();
  const approvals = createWorkspaceApprovals({
    host: host2,
    origin: origin2,
    io: io2,
    store: createNodeApprovalStore(options.stateDir),
    canonicalRoot: async (root) => {
      const scope2 = await workspaceIO.scope(root);
      if (scope2.kind === "missing_git") throw Error("Git is required to authorize this repository.");
      return scope2.approvalRoot;
    },
    identity: auth.localIdentity,
    session: auth.credentials
  });
  let cached;
  async function access(deadlineAt = io2.now() + PREPARE_DEADLINE_MS, capability, signal) {
    signal?.throwIfAborted();
    const first = await auth.localIdentity();
    if (!first || io2.now() >= deadlineAt) throw Error("Tokemizer access is unavailable.");
    const grant = await auth.credentials();
    if (!grant || first.account !== grant.account || first.installationId !== grant.installationId || io2.now() >= deadlineAt)
      throw Error("Tokemizer sign-in changed.");
    const api = createAgentApi(io2, { host: host2, origin: origin2, credential: credential(grant) });
    if (!cached || cached.account !== grant.account || cached.installationId !== grant.installationId || io2.now() < cached.validatedAt || io2.now() - cached.validatedAt >= RECHECK_AFTER_MS) {
      const fresh = await api.access(deadlineAt, void 0, signal);
      if (fresh.account !== grant.account) throw Error("Tokemizer sign-in changed.");
      cached = { account: grant.account, installationId: grant.installationId, validatedAt: io2.now(), paused: fresh.paused };
    }
    const last = await auth.localIdentity();
    if (!last || last.account !== grant.account || last.installationId !== grant.installationId || io2.now() >= deadlineAt)
      throw Error("Tokemizer access is unavailable.");
    signal?.throwIfAborted();
    if (capability && cached.paused.includes(capability)) throw new AgentApiError("paused");
    return { api, validatedAt: cached.validatedAt };
  }
  const workspace3 = createWorkspace(workspaceIO, openedFolder, async (_scope, input) => {
    const before = await auth.localIdentity();
    if (!before || !await approvals.isAllowed(openedFolder, input)) return { allowed: false, validatedAt: 0 };
    const { validatedAt } = await access();
    const after = await auth.localIdentity();
    return { allowed: !!after && after.account === before.account && after.installationId === before.installationId && await approvals.isAllowed(openedFolder, input), validatedAt };
  });
  return { host: host2, origin: origin2, openedFolder, io: io2, auth, approvals, workspaceIO, workspace: workspace3, currentApi: async (d, c, signal) => (await access(d, c, signal)).api };
}
function credential(grant) {
  if (grant.headers.Authorization?.startsWith("Bearer ")) return { kind: "bearer", value: grant.headers.Authorization.slice(7) };
  if (grant.headers["X-API-Key"]) return { kind: "api_key", value: grant.headers["X-API-Key"] };
  throw Error("Tokemizer credential is unavailable.");
}

// src/status.ts
function statusOf(input) {
  return {
    signed_in: input.signedIn,
    workspace: !input.approved ? "not_approved" : !input.enabled ? "off" : input.paused ? "paused" : "on",
    strict: input.strict && input.canHold,
    best_effort_hold: !input.canHold,
    today_saved_tokens: input.signedIn ? input.savedToday ?? null : null,
    last_success: input.signedIn ? input.lastSuccess ?? null : null,
    missing: input.nodeAvailable === false ? "node" : !input.signedIn ? "sign_in" : input.gitAvailable === false ? "git" : !input.approved ? "approval" : null
  };
}

// src/hosts/node-services.ts
var obj2 = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var withheld = () => {
  throw new Error(contract.notices.withheld);
};
var key = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, "0")).join("");
function createNodeToolServices(s, options) {
  const folder = s.openedFolder, handles = /* @__PURE__ */ new Map();
  let pendingApproval;
  let lastSuccess = null;
  const canHold = !["vscode", "codex", "copilot", "copilot-cli", "gemini", "gemini-cli", "junie", "antigravity"].includes(s.host);
  async function guard() {
    const identity = await s.auth.localIdentity(), before = await s.approvals.status(folder);
    if (!identity || !before || before.paused || !before.inputs.includes("read")) return withheld();
    return async () => {
      const after = await s.auth.localIdentity();
      return after?.account === identity.account && after.installationId === identity.installationId && JSON.stringify(await s.approvals.status(folder)) === JSON.stringify(before);
    };
  }
  async function present(tool, value, signal, stillCurrent, args = {}) {
    const valid3 = async () => !signal?.aborted && !!stillCurrent && await stillCurrent();
    if (!await valid3()) return withheld();
    const entries = Array.isArray(value) ? value : obj2(value) && Array.isArray(value.groups) ? value.groups : [value];
    const paths = [], metadata = [], fragments = [];
    for (const v of entries) {
      if (!obj2(v) || typeof v.path !== "string" || typeof v.source_version !== "string") return withheld();
      paths.push(v.path);
      const details = { path: v.path, source_version: v.source_version };
      if (typeof v.start_line === "number") details.start_line = v.start_line;
      if (typeof v.end_line === "number") details.end_line = v.end_line;
      if (Array.isArray(v.snippets)) {
        const snippets = v.snippets;
        details.lines = snippets.map((x) => x.line);
        fragments.push(snippets.map((x) => String(x.text)).join("\n"));
      } else if (typeof v.text === "string") fragments.push(v.text);
      else return withheld();
      metadata.push(details);
    }
    if (!metadata.length) return value;
    const diff = tool === "diff_workspace_file";
    const text2 = diff ? fragments.map((x) => x.replace(/^(?:diff --git |--- |\+\+\+ |rename (?:from|to) |copy (?:from|to) ).*\r?$/gm, "")).join("\n") : fragments.join("\n");
    const deadlineAt = s.io.now() + PREPARE_DEADLINE_MS, operationId = key(), capability = "core-workspace-tools";
    const api = await s.currentApi(deadlineAt, capability, signal);
    const settings = await s.approvals.status(folder);
    if (!settings || !await valid3()) return withheld();
    const outline = obj2(value) && value.representation === "outline" && ["python", "typescript", "tsx"].includes(String(value.language));
    const prepared = await api.prepare({
      operationId,
      text: text2,
      capability,
      deadlineAt,
      signal,
      ...outline ? { representation: "outline", language: value.language } : {},
      exact: !outline,
      budget: tool === "search_workspace" ? 1600 : 2400
    });
    let final, recoveryPolicy;
    if (!await valid3()) return withheld();
    if (prepared.kind === "sealed") {
      const r = await api.commit(operationId, { capability, deadlineAt, signal, sealed: prepared });
      const decision = decideDelivery("eligible", settings.strict, r.kind === "released" ? r : commitFailure(r, prepared.originalAvailable));
      if (decision.kind === "hold") return withheld();
      if (decision.kind === "deliver") {
        if (prepared.originalAvailable) recoveryPolicy = prepared.policyVersion;
        final = decision.text;
        lastSuccess = new Date(s.io.now()).toISOString();
      }
    } else {
      const outcome = prepared.kind === "failed" ? { kind: "prepare_failed" } : prepared.kind === "blocked" ? { kind: "blocked" } : prepared;
      if (decideDelivery("eligible", settings.strict, outcome).kind !== "pass") return withheld();
      if (prepared.kind === "no_reduction" && prepared.originalPermitted) recoveryPolicy = prepared.cardResult?.preparation_receipt.policy_version;
    }
    if (!await valid3()) return withheld();
    const id = await s.auth.localIdentity();
    if (!id) return withheld();
    if (typeof recoveryPolicy === "string" && /^[0-9a-f]{64}$/.test(recoveryPolicy) && settings.inputs.includes("recovery")) for (let i = 0; i < metadata.length; i++) {
      const handle = "ws:" + key();
      if (handles.size >= 512) handles.delete(handles.keys().next().value);
      handles.set(handle, { policy: recoveryPolicy, approval: JSON.stringify(settings), file: paths[i], version: String(metadata[i].source_version), patch: diff, staged: args.staged === true, ...id });
      metadata[i].handle = handle;
    }
    if (final === void 0) {
      if (obj2(value) && Array.isArray(value.groups)) return { ...value, groups: entries.map((v, i) => ({ ...v, ...metadata[i] })) };
      if (Array.isArray(value)) return entries.map((v, i) => ({ ...v, ...metadata[i] }));
      return { ...entries[0], ...metadata[0] };
    }
    return { text: final, sources: metadata, ...obj2(value) && "next_cursor" in value ? { next_cursor: value.next_cursor } : {} };
  }
  return {
    async status() {
      const id = await s.auth.localIdentity();
      const git2 = options.workspace && id ? await s.workspaceIO.scope(folder).then((v) => v.kind !== "missing_git").catch(() => void 0) : void 0;
      const record = git2 === true ? await s.approvals.status(folder).catch(() => null) : null;
      const info = id ? await s.currentApi().then((api) => api.access()).catch(() => null) : null;
      const status = statusOf({
        gitAvailable: git2,
        signedIn: !!id,
        approved: !!record,
        enabled: !!record,
        paused: !!record?.paused,
        strict: !!record?.strict,
        canHold,
        savedToday: info?.savedToday,
        lastSuccess
      });
      return s.host === "codex" ? { ...status, setup_hint: "In /hooks, trust the installed Tokemizer hooks, then confirm this workspace with Tokemizer on." } : status;
    },
    controlActions: options.workspace ? contract.actions : ["status", "sign_in"],
    controls: {
      async signIn() {
        await s.auth.signIn();
        return "Tokemizer is signed in.";
      },
      async requestApproval() {
        if (!options.workspace) throw new Error("Open a local workspace first.");
        if (!pendingApproval) {
          const c = await s.approvals.startBrowserApproval(folder);
          pendingApproval = c.waitForDecision().catch(() => false).finally(() => {
            pendingApproval = void 0;
          });
        }
        return contract.notices.confirm;
      },
      async pause() {
        if (!options.workspace || !await s.approvals.pause(folder)) throw Error("No active workspace.");
        return "Tokemizer is paused.";
      },
      async revoke() {
        if (!options.workspace || !await s.approvals.revoke(folder)) throw Error("No active workspace.");
        handles.clear();
        return "Workspace approval revoked.";
      }
    },
    ...s.host === "jetbrains" ? { async prepareSharedSource(input, signal) {
      const before = await s.auth.localIdentity(), grant = await s.auth.credentials();
      if (!before || !grant || before.account !== grant.account || before.installationId !== grant.installationId) return withheld();
      const live = async () => {
        const now = await s.auth.localIdentity();
        return !signal?.aborted && now?.account === grant.account && now.installationId === grant.installationId;
      };
      if (!await live()) return withheld();
      const timeout = AbortSignal.timeout(PREPARE_DEADLINE_MS);
      const response = await s.io.fetch(s.origin + "/api/mcp/agent/native-tools/prepare_context", {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        headers: {
          ...grant.headers,
          "Content-Type": "application/json",
          "X-Tokemizer-Client": s.host + "/" + contract.version
        },
        body: JSON.stringify({
          source_ref: input.source_ref,
          task: input.task,
          task_scoped: input.task_scoped ?? false,
          remove_pii: true,
          operation_id: crypto.randomUUID().replaceAll("-", "")
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      if (!response.ok || !await live()) return withheld();
      const value = await response.json();
      if (!await live() || !obj2(value) || value.isError === true || !Array.isArray(value.content) || value.content.length !== 1 || !obj2(value.content[0]) || value.content[0].type !== "text" || typeof value.content[0].text !== "string") return withheld();
      return { content: [{ type: "text", text: value.content[0].text }] };
    } } : {},
    async expand(a, signal) {
      const handle = String(a.handle);
      if (handle.startsWith("ws:")) {
        const ref = handles.get(handle), identity = await s.auth.localIdentity();
        if (!options.workspace || !ref || ref.account !== identity?.account || ref.installationId !== identity.installationId || a.contains !== void 0 || a.start_column !== void 0 || a.end_column !== void 0 || a.source_version !== void 0 && a.source_version !== ref.version) return withheld();
        const permitted = async () => {
          const now = await s.auth.localIdentity(), setting = await s.approvals.status(folder);
          return !signal?.aborted && now?.account === ref.account && now.installationId === ref.installationId && !!setting && !setting.paused && setting.inputs.includes("recovery") && JSON.stringify(setting) === ref.approval;
        };
        if (!await permitted()) return withheld();
        const deadlineAt = s.io.now() + PREPARE_DEADLINE_MS, cap = "core-workspace-tools";
        const api = await s.currentApi(deadlineAt, cap, signal);
        const access = await api.access(deadlineAt, void 0, signal);
        if (access.account !== ref.account || access.policyVersion !== ref.policy || access.paused.includes(cap) || !await permitted()) return withheld();
        const text2 = await s.workspace.recover(ref.file, ref.version, Number(a.start_line), Number(a.end_line), ref.patch, ref.staged);
        if (!await permitted()) return withheld();
        const evidence = await api.prepare({ operationId: key(), text: text2, deadlineAt, signal, capability: cap, exact: true });
        const policy = evidence.kind === "sealed" && evidence.originalAvailable ? evidence.policyVersion : evidence.kind === "no_reduction" && evidence.originalPermitted ? evidence.cardResult?.preparation_receipt.policy_version : null;
        if (policy !== ref.policy || s.io.now() >= deadlineAt || !await permitted()) return withheld();
        return text2;
      }
      const grant = await s.auth.credentials();
      if (!grant) return withheld();
      const response = await s.io.fetch(s.origin + "/api/mcp/agent/native-tools/expand_context", {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        headers: {
          ...grant.headers,
          "Content-Type": "application/json",
          "X-Tokemizer-Client": s.host + "/" + contract.version
        },
        body: JSON.stringify(a),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PREPARE_DEADLINE_MS)]) : AbortSignal.timeout(PREPARE_DEADLINE_MS)
      });
      if (!response.ok) return withheld();
      const result2 = await response.json();
      const id = await s.auth.localIdentity();
      if (!obj2(result2) || !Array.isArray(result2.content) || id?.account !== grant.account || id.installationId !== grant.installationId) return withheld();
      return result2;
    },
    ...options.workspace ? { workspace: { files: s.workspace, symbol: options.symbol, present, guard } } : {}
  };
}

// src/mcp.ts
var object2 = (v) => !!v && typeof v === "object" && !Array.isArray(v);
var idOf = (v) => typeof v === "string" || Number.isSafeInteger(v);
var error2 = (id, code2, message) => ({ jsonrpc: "2.0", id, error: { code: code2, message } });
var protocols = ["2025-11-25", "2025-06-18", "2025-03-26"];
var PASTE_APP_MIME = "text/html;profile=mcp-app";
var openName = "open_paste_card";
var content = (v) => {
  if (object2(v) && Array.isArray(v.content)) return v;
  return { content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) ?? "" }] };
};
var mimeOk = (c) => {
  if (!object2(c) || !object2(c.extensions)) return false;
  const ui = c.extensions["io.modelcontextprotocol/ui"];
  return object2(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(PASTE_APP_MIME);
};
function createMcpSession(registry2, card) {
  let state = "new", apps = false;
  const pending = /* @__PURE__ */ new Map();
  if (card && (!/^ui:\/\/tokemizer\/paste\/[A-Za-z0-9.-]+\.html$/.test(card.uri) || new URL(card.origin).origin !== card.origin)) {
    throw new Error("Invalid Paste resource configuration.");
  }
  const actions = new Map(card?.actions.map((a) => [a.name, a]));
  const complete = card && ["prepare_pasted_text", "paste_automation", "check_paste_delivery", "save_selected_source"].every((n) => actions.has(n));
  function descriptor() {
    return { uri: card.uri, name: "Tokemizer Paste", mimeType: PASTE_APP_MIME };
  }
  async function handle(msg) {
    if (!object2(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return error2(null, -32600, "Invalid Request");
    const { id, method } = msg;
    if ("id" in msg && !idOf(id)) return error2(null, -32600, "Invalid request ID");
    if (msg.params !== void 0 && !object2(msg.params)) return idOf(id) ? error2(id, -32602, "Invalid params") : void 0;
    const p = msg.params ?? {};
    if (!idOf(id)) {
      if (method === "notifications/initialized" && state === "negotiated") state = "ready";
      if (method === "notifications/cancelled" && idOf(p.requestId)) pending.get(p.requestId)?.abort();
      return;
    }
    const reply = (v) => ({ jsonrpc: "2.0", id, result: v });
    if (method === "ping") return reply({});
    if (method === "initialize") {
      if (state !== "new") return error2(id, -32600, "Already initialized");
      if (typeof p.protocolVersion !== "string" || !object2(p.capabilities) || !object2(p.clientInfo) || typeof p.clientInfo.name !== "string" || typeof p.clientInfo.version !== "string") return error2(id, -32602, "Invalid initialization");
      apps = !!complete && mimeOk(p.capabilities);
      state = "negotiated";
      return reply({
        protocolVersion: protocols.includes(p.protocolVersion) ? p.protocolVersion : protocols[0],
        capabilities: { tools: {}, ...apps ? { resources: {} } : {} },
        serverInfo: { name: "tokemizer", version: contract.version }
      });
    }
    if (state !== "ready") return error2(id, -32002, "Not initialized");
    if (pending.has(id)) return error2(id, -32600, "Duplicate request ID");
    if (pending.size >= 64) return error2(id, -32e3, "Too many concurrent requests");
    const controller = new AbortController();
    pending.set(id, controller);
    try {
      let result2;
      if (method === "tools/list") {
        const tools = [...await registry2.list()];
        if (apps && card) {
          tools.push({
            name: openName,
            description: "Open the Tokemizer Paste card.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: { ui: { resourceUri: card.uri, visibility: ["model", "app"] } }
          });
          for (const a of actions.values()) tools.push({ name: a.name, description: a.description, inputSchema: a.inputSchema, _meta: { ui: { visibility: ["app"] } } });
        }
        result2 = { tools };
      } else if (method === "tools/call") {
        if (typeof p.name !== "string" || p.arguments !== void 0 && !object2(p.arguments)) return error2(id, -32602, "Invalid tool call");
        const args = p.arguments ?? {}, a = actions.get(p.name);
        if (apps && card && p.name === openName && !Object.keys(args).length) result2 = await card.open(controller.signal);
        else if (apps && card && a) result2 = await a.call(args, controller.signal);
        else {
          if (!registry2.supports(p.name)) return error2(id, -32602, "Unknown tool");
          result2 = content(await registry2.call(p.name, args, controller.signal));
        }
      } else if (apps && card && method === "resources/list") result2 = { resources: [descriptor()] };
      else if (apps && card && method === "resources/read") {
        if (p.uri !== card.uri) return error2(id, -32002, "Resource not found");
        result2 = { contents: [{
          ...descriptor(),
          text: await card.readHtml(controller.signal),
          _meta: { ui: { csp: { resourceDomains: [card.origin] }, permissions: { clipboardWrite: {} }, prefersBorder: true } }
        }] };
      } else return error2(id, -32601, "Method not found");
      return controller.signal.aborted ? void 0 : reply(result2);
    } catch {
      if (controller.signal.aborted) return;
      return method === "tools/call" ? reply({ isError: true, content: [{ type: "text", text: "Tokemizer could not complete this action." }] }) : error2(id, -32603, "Tokemizer could not complete the request");
    } finally {
      pending.delete(id);
    }
  }
  return { handle, close() {
    for (const c of pending.values()) c.abort();
  } };
}

// src/tools.ts
var obj3 = (properties, ...required) => ({ type: "object", properties, required, additionalProperties: false });
var str = (maxLength) => ({ type: "string", minLength: 1, maxLength });
var integer2 = (maximum = Number.MAX_SAFE_INTEGER) => ({ type: "integer", minimum: 1, maximum });
var action = (commands) => obj3({ action: { type: "string", enum: commands } }, "action");
var path2 = str(4096);
var sharedSourceReference = "^tzs_[a-f0-9]{32}\\.[a-f0-9]{24}$";
var sharedTool = {
  name: "prepare_context",
  description: "Use an authorized Tokemizer source reference to triage a failing build, test log, stack trace, or large file before reading the whole source. Returns compact evidence. When preparation saves tokens, it uses the connected account's Tokemizer balance.",
  inputSchema: obj3({ source_ref: { ...str(110), pattern: sharedSourceReference }, task: str(2e3), task_scoped: { type: "boolean" }, remove_pii: { type: "boolean", const: true } }, "source_ref", "task")
};
var schemas = {
  expand_context: obj3({
    handle: str(110),
    contains: str(160),
    start_line: integer2(),
    end_line: integer2(),
    start_column: integer2(),
    end_column: integer2(),
    source_version: str(64)
  }, "handle"),
  tokemizer: action(contract.actions),
  search_workspace: obj3({
    query: str(128),
    limit: integer2(25),
    within: path2,
    cursor: obj3({ path: path2, line: integer2() }, "path", "line")
  }, "query"),
  read_workspace_context: obj3({ path: path2, ranges: {
    type: "array",
    minItems: 1,
    maxItems: 8,
    items: obj3({ path: path2, first: integer2(), last: integer2(), version: str(64) }, "path", "first", "last")
  }, symbol: str(128), within: path2 }),
  diff_workspace_file: obj3({ path: path2, staged: { type: "boolean" } }, "path")
};
function valid2(s, v) {
  switch (s.type) {
    case "boolean":
      return typeof v === "boolean" && (s.const === void 0 || v === s.const);
    case "integer":
      return typeof v === "number" && Number.isSafeInteger(v) && v >= s.minimum && v <= s.maximum;
    case "string":
      return typeof v === "string" && v.length >= (s.minLength ?? 0) && v.length <= (s.maxLength ?? Infinity) && (!s.pattern || new RegExp(s.pattern).test(v)) && (!s.enum || s.enum.includes(v));
    case "array":
      return Array.isArray(v) && v.length >= s.minItems && v.length <= s.maxItems && v.every((x) => valid2(s.items, x));
    case "object": {
      if (!v || typeof v !== "object" || Array.isArray(v)) return false;
      const a = v;
      return s.required.every((k) => Object.hasOwn(a, k)) && Object.keys(a).every((k) => Object.hasOwn(s.properties, k) && valid2(s.properties[k], a[k]));
    }
  }
}
function createToolRegistry(services, advertiseNativeWorkspace = false) {
  const actionSchema = action(services.controls ? services.controlActions ?? contract.actions : ["status"]);
  const readSchema = services.workspace?.symbol ? schemas.read_workspace_context : obj3({ path: path2, ranges: schemas.read_workspace_context.properties.ranges });
  async function list() {
    const names = ["expand_context", "tokemizer"];
    const ws = services.workspace;
    if (ws || advertiseNativeWorkspace) {
      const c = advertiseNativeWorkspace ? { read: true, search: true, diff: true } : await ws.files.capabilities().catch(() => ({ read: false, search: false, diff: false }));
      if (c.read) names.push("read_workspace_context");
      if (c.search) names.push("search_workspace");
      if (c.diff) names.push("diff_workspace_file");
    }
    const base = names.map((name2) => ({
      name: name2,
      description: contract.tools[name2],
      inputSchema: name2 === "tokemizer" ? advertiseNativeWorkspace ? action(contract.actions) : actionSchema : name2 === "read_workspace_context" ? readSchema : schemas[name2]
    }));
    return services.prepareSharedSource ? [...base, sharedTool] : base;
  }
  const supports = (name2) => Object.hasOwn(schemas, name2) || name2 === sharedTool.name && !!services.prepareSharedSource;
  async function call(name2, args, signal) {
    signal?.throwIfAborted();
    if (name2 === sharedTool.name && services.prepareSharedSource) {
      if (!valid2(sharedTool.inputSchema, args) || !args.task.trim()) throw new Error("Invalid shared source arguments.");
      return services.prepareSharedSource(args, signal);
    }
    if (!Object.hasOwn(schemas, name2)) throw new Error("Unknown Tokemizer tool.");
    const tool = name2;
    if (!valid2(tool === "tokemizer" ? actionSchema : tool === "read_workspace_context" ? readSchema : schemas[tool], args)) {
      throw new Error("Invalid Tokemizer tool arguments.");
    }
    const a = args;
    if (tool === "expand_context") return services.expand(a, signal);
    if (tool === "tokemizer") {
      switch (a.action) {
        case "status":
          return services.status(signal);
        case "sign_in":
          return services.controls.signIn(signal);
        case "on":
          return services.controls.requestApproval(signal);
        case "off":
          return services.controls.pause(signal);
        case "revoke":
          return services.controls.revoke(signal);
      }
    }
    const ws = services.workspace;
    if (!ws) throw new Error("Workspace tool unavailable.");
    const current = await ws.guard?.();
    const caps = await ws.files.capabilities();
    let result2;
    if (tool === "diff_workspace_file" && caps.diff) result2 = await ws.files.diff(a.path, a.staged);
    else if (tool === "search_workspace" && caps.search) {
      result2 = await ws.files.search(a.query, a);
    } else if (tool === "read_workspace_context" && caps.read) {
      if ([a.path, a.ranges, a.symbol].filter((x) => x !== void 0).length !== 1 || a.within && !a.symbol) throw new Error("Choose a file path, ranges, or one symbol.");
      if (a.path) result2 = await ws.files.read(a.path);
      else if (a.ranges) result2 = await ws.files.ranges(a.ranges);
      else result2 = await ws.symbol(a.symbol, a.within ?? "", signal);
    } else throw new Error("Workspace tool unavailable.");
    signal?.throwIfAborted();
    if (current && !await current()) throw new Error("Workspace access changed.");
    return ws.present(tool, result2, signal, current, a);
  }
  return { list, call, supports };
}

// src/hosts/mcp-cli.ts
var host = process.argv[2] ?? "";
if (!/^[a-z][a-z0-9-]{0,62}$/.test(host)) throw Error("Choose a Tokemizer host.");
var editor = ["vscode", "cursor", "antigravity", "jetbrains", "cline"].includes(host);
var selected = host === "copilot" ? "" : process.env.TOKEMIZER_WORKSPACE_ROOT || (!editor ? process.cwd() : "");
var workspace2 = process.env.TOKEMIZER_EDITOR_REMOTE !== "1" && isAbsolute3(selected) && resolve2(selected) !== resolve2(homedir3());
var origin = "https://www.tokemizer.com";
var io = createNodeHost({
  notify(message) {
    process.stderr.write(message + "\n");
  },
  async openUrl(raw) {
    const u = new URL(raw);
    if (u.origin !== origin || u.username || u.password) throw Error("Invalid sign-in address.");
    const win = process.platform === "win32";
    const app = win ? "rundll32.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    await new Promise((ok, no) => {
      const p = spawn2(app, win ? ["url.dll,FileProtocolHandler", u.href] : [u.href], { shell: false, windowsHide: true, stdio: "ignore" });
      p.once("error", no);
      p.once("spawn", () => {
        p.unref();
        ok();
      });
    });
  }
});
var session2 = createNodeSession(host, workspace2 ? selected : "", { io, origin });
var shell = createShellRecoveryOwner(session2);
var scope = new AsyncLocalStorage();
var nativeSession = (folder) => createNodeSession(host, folder, { io, origin });
var cli = workspace2 && isCliRecoveryHost(host) || host === "copilot" ? createCliRecoveryBridge(session2, shell, nativeSession) : void 0;
if (cli) await cli.start().catch(() => {
});
function toolsFor(s, access, advertise = false) {
  const base = createNodeToolServices(s, { workspace: access });
  return createToolRegistry({ ...base, expand: (args, signal) => {
    if (!String(args.handle).startsWith("cmd:")) return base.expand(args, signal);
    const live = scope.getStore();
    return cli ? cli.expand(live?.id, args, signal, live?.folder) : shell.expand(live?.id, args, signal);
  } }, advertise);
}
var defaultTools = toolsFor(session2, workspace2, host === "copilot");
var scopedTools = /* @__PURE__ */ new Map();
var registry = { ...defaultTools, call(name2, args, signal) {
  const live = scope.getStore();
  if (host !== "copilot" || !live?.folder || !live.id) return defaultTools.call(name2, args, signal);
  const key2 = JSON.stringify([live.folder, live.id]);
  let tools = scopedTools.get(key2);
  if (!tools) {
    if (scopedTools.size >= 24) scopedTools.delete(scopedTools.keys().next().value);
    tools = toolsFor(nativeSession(live.folder), true);
    scopedTools.set(key2, tools);
  }
  return tools.call(name2, args, signal);
} };
var mcp = createMcpSession(registry, createNodePasteCard(session2, workspace2));
try {
  await serveMcpStdio({ ...mcp, async handle(message) {
    const m = message;
    const meta = m?.params?._meta;
    const id = host === "copilot" ? copilotTransportSession(meta) : workspace2 ? transportSession(host, meta) : void 0;
    const cwd = host === "copilot" && id ? copilotTransportWorkspace(meta) : void 0;
    const folder = cwd && resolve2(cwd) !== resolve2(homedir3()) ? resolve2(cwd) : void 0;
    return scope.run({ id, folder }, async () => {
      if (id && !cli && (m?.method === "tools/list" || m?.method === "tools/call")) await shell.arm(id).catch(() => {
      });
      return mcp.handle(message);
    });
  } }, process.stdin, process.stdout);
} finally {
  cli?.close();
  shell.close();
}
