import x from "./paste-log-profile.js";
import { LOCAL_LOG_HARD_MAX_CHARS as k } from "./contract.js";
import { loadLogTokenizer as R } from "./log-tokenizer.js";
import { compactJson as A, compilerDiagnostic as D, diagnostic as z, hasDiagnostics as T, layoutCandidates as N, literalTask as L, timestamp as $ } from "./paste-layout.js";
import { canonicalPaste as M, pastePolicy as Z, redactPaste as v } from "./paste-policy.js";
async function V() {
  await R();
}
const j = x.id, H = new RegExp("^" + $ + "$"), C = "(?:" + x.severity + ") \\S.*", W = new RegExp("^" + C + "$"), I = new RegExp("^(" + $ + ") (" + C + ")$"), Y = new RegExp(`^(?:${x.timestamp}|${x.log_heading})? *$`, "i"), G = /^(.+)  \(x([1-9][0-9]{0,8})\)$/;
function J(t) {
  if (t.some((e) => /^(?:\[same diagnostic|  @\d+ )/.test(e))) return;
  const o = /* @__PURE__ */ new Map(), r = t.map((e) => D.exec(e));
  for (const [e, s] of r.entries()) {
    if (!s) continue;
    const l = s[2] + s[3], i = o.get(l);
    i ? i.push(e) : o.set(l, [e]);
  }
  if ([...o.values()].some((e) => e.length > 1))
    return r.flatMap((e, s) => {
      const l = e && o.get(e[2] + e[3]);
      return !e || !l || l.length < 2 ? [t[s]] : l[0] === s ? ["[same diagnostic" + e[2] + "]" + e[3], ...l.map((i) => "  @" + i + " " + r[i][1])] : [];
    });
}
function S(t, o) {
  const r = [];
  for (let e = 0; e < t.length; ) {
    const s = t[e];
    let l = e + 1;
    for (; t[l] === s; ) l++;
    l - e > 1 && o(s) ? r.push(`${s}  (x${l - e})`) : r.push(...t.slice(e, l)), e = l;
  }
  return r;
}
function E(t, o) {
  const r = [], e = o === 1 ? 2 : 1;
  for (let s = 0; s < t.length; ) {
    const l = t[s][o];
    let i = s + 1;
    for (; t[i]?.[o] === l; ) i++;
    if (i === s + 1)
      r.push(t[s][0]);
    else {
      r.push(l);
      for (let n = s; n < i; n++) r.push("  " + t[n][e]);
    }
    s = i;
  }
  return S(r, (s) => s.startsWith("  "));
}
function X(t, o, r) {
  let e = 0, s = "", l = !1;
  for (const i of t) {
    const n = r && W.test(i);
    if (n || r && H.test(i))
      s = i, l = n;
    else if (!r || s && i.startsWith("  ")) {
      const c = G.exec(i), u = c ? c[1] : i, f = r ? l ? u.slice(2) + " " + s : s + " " + u.slice(2) : u;
      for (let d = c ? Number(c[2]) : 1; d > 0; d--)
        if (f !== o[e++]) return !1;
    } else if (s = "", i !== o[e++]) return !1;
  }
  return e === o.length;
}
function q(t) {
  if (L.test(t)) return [];
  if (/^\s*(?:\{|\[\s*(?:["\[\{\d\]-]|true|false|null))/.test(t)) {
    const n = A(t);
    if (n !== void 0) return n.length < t.length ? [n] : [];
    if (!z.test(t)) return [];
  }
  const o = t.includes(`\r
`) ? `\r
` : `
`, r = t.endsWith(o) ? o : "", e = (r ? t.slice(0, -r.length) : t).split(o);
  if (e.length < 2 || /\S[ \t]{2,}[$(+-]?\p{Nd}/u.test(t) || e.some((n) => /[\r\n]/.test(n))) return [];
  const s = [], l = (n, c) => {
    const u = n.join(o) + r;
    u.length < t.length && X(n, e, c) && s.push(u);
  }, i = e.map((n) => n.includes("  ") ? null : I.exec(n));
  if (i.every((n) => n !== null) && (l(E(i, 1), !0), i.some((n, c) => c > 0 && n[2] === i[c - 1][2] && n[1] !== i[c - 1][1]) && l(E(i, 2), !0)), !t.includes("  (x") && e.every((n) => Y.test(n) || z.test(n)) && l(S(e, (n) => z.test(n)), !1), !t.includes("  (x") && /(?:: | - )(?:error|warning)\b/.test(t)) {
    const n = J(e);
    if (n) {
      const c = n.join(o) + r;
      c.length < t.length && s.push(c);
    }
  }
  for (const n of N(e, o, r))
    n.length < t.length && s.push(n);
  return s;
}
const O = (t, o) => Number.isInteger(o) && o >= 1 && o <= k && (t.length <= o || t.length <= 2 * o && Array.from(t).length <= o), w = (t) => O(t, k) && t.includes(`
`) && T(t);
async function tt(t, o, r) {
  if (o.localProfile !== j || !o.localMaxChars || !O(t, o.localMaxChars)) return null;
  const e = Z(o.localPolicy);
  if (!e || r?.aborted || !t.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\u2028\u2029]|\||<\/?protect|<<tzm:ccr:|~~~|\x60|\{"tokemizer_columns":/iu.test(t) || t.includes("[[") && (!/^\s*[\[{]/.test(t) || A(t) === void 0) || /^(?:#!|---|\+\+\+ |diff --git |@@ |<\?xml|<!DOCTYPE|[ \t]*(?:import |from |def |class |\w+\s*=\s*["'[{]))/m.test(t) || /^[ \t]*(?:echo|printf|export|source|set|cd|[A-Z][a-z]+-[A-Z][A-Za-z]+)[ \t]+\S/m.test(t) || /^[ \t]*(?:select|insert|update|delete|create|alter|drop)[ \t]+.+;[ \t]*$/im.test(t) || /^\s*(?:%YAML[ \t]|[\w.-]+:[ \t]*\r?\n[ \t]+\S)/.test(t)) return null;
  const [s, l] = t.trimStart().split(/\r?\n/, 2);
  if (l && [",", "	", ";"].some((a) => s.includes(a) && l.includes(a) && s.split(a).every((h) => /^"?[A-Za-z_][\p{L}\p{N}_ .-]*"?$/u.test(h.trim())))) return null;
  const i = /* @__PURE__ */ new Set(), n = v(t, e, i);
  if (!n || n.text.length > k * 2) return null;
  const { text: c, count: u } = n;
  if (u && (L.test(t) || v(c, e, i)?.text !== c)) return null;
  const f = M(c, e);
  if (f === void 0 || f !== c && L.test(c)) return null;
  const d = new Set(q(f));
  if (f !== c && d.add(f), !d.size && !u) return null;
  const { countTokens: b, setMergeCacheSize: P } = await R();
  if (r?.aborted) return null;
  P(256);
  let m = c, _, p, g;
  try {
    _ = b(t), p = u ? b(c) : _, g = p;
    for (const a of d) {
      if (a.includes(t) || v(a, e, i)?.text !== a || M(a, e) !== a) continue;
      const h = b(a);
      h > 0 && h < Math.min(g, _) && (m = a, g = h);
    }
  } finally {
    P(0);
  }
  if (r?.aborted || m === t || f !== c && m === c || !g || p > 32768 || u > 8192) return null;
  const y = {
    status: "optimized",
    optimized_output: m,
    original_tokens: _,
    optimized_tokens: g,
    privacy_normalized_tokens: p,
    token_savings: p - g,
    tokenizer: "cl100k_base",
    local: !0,
    redaction_count: u,
    representation: u ? "redacted" : "original",
    canonical_applied: f !== c && m !== c,
    ...u && { permitted_text: c }
  };
  return !y.token_savings || y.token_savings * 100 >= p * x.min_saving_percent ? y : null;
}
export {
  j as localLogProfile,
  w as localOutputCandidate,
  tt as prepareLocalPaste,
  V as warmPasteTokenizer,
  O as withinPasteLimit
};
