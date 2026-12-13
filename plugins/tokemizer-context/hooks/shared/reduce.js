import h from "./paste-log-profile.js";
import { LOCAL_LOG_HARD_MAX_CHARS as y } from "./contract.js";
import { loadLogTokenizer as P } from "./log-tokenizer.js";
import { compactJson as R, compilerDiagnostic as E, diagnostic as k, hasDiagnostics as O, layoutCandidates as D, literalTask as z, timestamp as A } from "./paste-layout.js";
import { canonicalPaste as T, pastePolicy as N, redactPaste as L } from "./paste-policy.js";
async function U() {
  await P();
}
const Z = h.id, j = new RegExp("^" + A + "$"), $ = "(?:" + h.severity + ") \\S.*", H = new RegExp("^" + $ + "$"), W = new RegExp("^(" + A + ") (" + $ + ")$"), Y = new RegExp(`^(?:${h.timestamp}|${h.log_heading})? *$`, "i"), G = /^(.+)  \(x([1-9][0-9]{0,8})\)$/;
function I(t) {
  if (t.some((n) => /^(?:\[same diagnostic|  @\d+ )/.test(n))) return;
  const o = /* @__PURE__ */ new Map(), r = t.map((n) => E.exec(n));
  for (const [n, s] of r.entries()) {
    if (!s) continue;
    const l = s[2] + s[3], i = o.get(l);
    i ? i.push(n) : o.set(l, [n]);
  }
  if ([...o.values()].some((n) => n.length > 1))
    return r.flatMap((n, s) => {
      const l = n && o.get(n[2] + n[3]);
      return !n || !l || l.length < 2 ? [t[s]] : l[0] === s ? ["[same diagnostic" + n[2] + "]" + n[3], ...l.map((i) => "  @" + i + " " + r[i][1])] : [];
    });
}
function M(t, o) {
  const r = [];
  for (let n = 0; n < t.length; ) {
    const s = t[n];
    let l = n + 1;
    for (; t[l] === s; ) l++;
    l - n > 1 && o(s) ? r.push(`${s}  (x${l - n})`) : r.push(...t.slice(n, l)), n = l;
  }
  return r;
}
function C(t, o) {
  const r = [], n = o === 1 ? 2 : 1;
  for (let s = 0; s < t.length; ) {
    const l = t[s][o];
    let i = s + 1;
    for (; t[i]?.[o] === l; ) i++;
    if (i === s + 1)
      r.push(t[s][0]);
    else {
      r.push(l);
      for (let e = s; e < i; e++) r.push("  " + t[e][n]);
    }
    s = i;
  }
  return M(r, (s) => s.startsWith("  "));
}
function J(t, o, r) {
  let n = 0, s = "", l = !1;
  for (const i of t) {
    const e = r && H.test(i);
    if (e || r && j.test(i))
      s = i, l = e;
    else if (!r || s && i.startsWith("  ")) {
      const c = G.exec(i), u = c ? c[1] : i, g = r ? l ? u.slice(2) + " " + s : s + " " + u.slice(2) : u;
      for (let f = c ? Number(c[2]) : 1; f > 0; f--)
        if (g !== o[n++]) return !1;
    } else if (s = "", i !== o[n++]) return !1;
  }
  return n === o.length;
}
function X(t) {
  if (z.test(t)) return [];
  if (/^\s*(?:\{|\[\s*(?:["\[\{\d\]-]|true|false|null))/.test(t)) {
    const e = R(t);
    if (e !== void 0) return e.length < t.length ? [e] : [];
    if (!k.test(t)) return [];
  }
  const o = t.includes(`\r
`) ? `\r
` : `
`, r = t.endsWith(o) ? o : "", n = (r ? t.slice(0, -r.length) : t).split(o);
  if (n.length < 2 || /\S[ \t]{2,}[$(+-]?\p{Nd}/u.test(t) || n.some((e) => /[\r\n]/.test(e))) return [];
  const s = [], l = (e, c) => {
    const u = e.join(o) + r;
    u.length < t.length && J(e, n, c) && s.push(u);
  }, i = n.map((e) => e.includes("  ") ? null : W.exec(e));
  if (i.every((e) => e !== null) && (l(C(i, 1), !0), i.some((e, c) => c > 0 && e[2] === i[c - 1][2] && e[1] !== i[c - 1][1]) && l(C(i, 2), !0)), !t.includes("  (x") && n.every((e) => Y.test(e) || k.test(e)) && l(M(n, (e) => k.test(e)), !1), !t.includes("  (x") && /(?:: | - )(?:error|warning)\b/.test(t)) {
    const e = I(n);
    if (e) {
      const c = e.join(o) + r;
      c.length < t.length && s.push(c);
    }
  }
  for (const e of D(n, o, r))
    e.length < t.length && s.push(e);
  return s;
}
const S = (t, o) => Number.isInteger(o) && o >= 1 && o <= y && (t.length <= o || t.length <= 2 * o && Array.from(t).length <= o), V = (t) => S(t, y) && t.includes(`
`) && O(t);
async function w(t, o, r) {
  if (o.localProfile !== Z || !o.localMaxChars || !S(t, o.localMaxChars)) return null;
  const n = N(o.localPolicy);
  if (!n || r?.aborted || !t.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\u2028\u2029]|\||<\/?protect|<<tzm:ccr:|~~~|\x60|\{"tokemizer_columns":/iu.test(t) || t.includes("[[") && (!/^\s*[\[{]/.test(t) || R(t) === void 0) || /^(?:#!|---|\+\+\+ |diff --git |@@ |<\?xml|<!DOCTYPE|[ \t]*(?:import |from |def |class |\w+\s*=\s*["'[{]))/m.test(t) || /^[ \t]*(?:echo|printf|export|source|set|cd|[A-Z][a-z]+-[A-Z][A-Za-z]+)[ \t]+\S/m.test(t) || /^[ \t]*(?:select|insert|update|delete|create|alter|drop)[ \t]+.+;[ \t]*$/im.test(t) || /^\s*(?:%YAML[ \t]|[\w.-]+:[ \t]*\r?\n[ \t]+\S)/.test(t)) return null;
  const [s, l] = t.trimStart().split(/\r?\n/, 2);
  if (l && [",", "	", ";"].some((a) => s.includes(a) && l.includes(a) && s.split(a).every((m) => /^"?[A-Za-z_][\p{L}\p{N}_ .-]*"?$/u.test(m.trim())))) return null;
  const i = L(t, n);
  if (!i || i.text.length > y * 2) return null;
  const { text: e, count: c } = i;
  if (c && (z.test(t) || L(e, n)?.text !== e)) return null;
  const u = z.test(e) ? e : T(e, n);
  if (u === void 0) return null;
  const g = new Set(X(u));
  if (u !== e && g.add(u), !g.size && !c) return null;
  const { countTokens: f, setMergeCacheSize: v } = await P();
  if (r?.aborted) return null;
  v(256);
  let x = e, _, d, p;
  try {
    _ = f(t), d = c ? f(e) : _, p = d;
    for (const a of g) {
      if (a.includes(t) || L(a, n)?.text !== a) continue;
      const m = f(a);
      m > 0 && m < Math.min(p, _) && (x = a, p = m);
    }
  } finally {
    v(0);
  }
  if (r?.aborted || x === t || !p || d > 32768 || c > 8192) return null;
  const b = {
    status: "optimized",
    optimized_output: x,
    original_tokens: _,
    optimized_tokens: p,
    privacy_normalized_tokens: d,
    token_savings: d - p,
    tokenizer: "cl100k_base",
    local: !0,
    redaction_count: c,
    representation: c ? "redacted" : "original",
    canonical_applied: u !== e && x !== e,
    ...c && { permitted_text: e }
  };
  return !b.token_savings || b.token_savings * 100 >= d * h.min_saving_percent ? b : null;
}
export {
  Z as localLogProfile,
  V as localOutputCandidate,
  w as prepareLocalPaste,
  U as warmPasteTokenizer,
  S as withinPasteLimit
};
