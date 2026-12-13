import _ from "./paste-log-profile.js";
import { LOCAL_LOG_HARD_MAX_CHARS as L } from "./contract.js";
import { loadLogTokenizer as $ } from "./log-tokenizer.js";
import { compactJson as M, compilerDiagnostic as N, diagnostic as v, hasDiagnostics as Z, layoutCandidates as j, literalTask as P, timestamp as C } from "./paste-layout.js";
import { canonicalPaste as S, pastePolicy as H, redactPaste as R } from "./paste-policy.js";
async function tt() {
  await $();
}
const W = _.id, I = new RegExp("^" + C + "$"), E = "(?:" + _.severity + ") \\S.*", Y = new RegExp("^" + E + "$"), G = new RegExp("^(" + C + ") (" + E + ")$"), J = new RegExp(`^(?:${_.timestamp}|${_.log_heading})? *$`, "i"), X = /^(.+)  \(x([1-9][0-9]{0,8})\)$/;
function q(t) {
  if (t.some((e) => /^(?:\[same diagnostic|  @\d+ )/.test(e))) return;
  const o = /* @__PURE__ */ new Map(), l = t.map((e) => N.exec(e));
  for (const [e, n] of l.entries()) {
    if (!n) continue;
    const r = n[2] + n[3], i = o.get(r);
    i ? i.push(e) : o.set(r, [e]);
  }
  if ([...o.values()].some((e) => e.length > 1))
    return l.flatMap((e, n) => {
      const r = e && o.get(e[2] + e[3]);
      return !e || !r || r.length < 2 ? [t[n]] : r[0] === n ? ["[same diagnostic" + e[2] + "]" + e[3], ...r.map((i) => "  @" + i + " " + l[i][1])] : [];
    });
}
function O(t, o) {
  const l = [];
  for (let e = 0; e < t.length; ) {
    const n = t[e];
    let r = e + 1;
    for (; t[r] === n; ) r++;
    r - e > 1 && o(n) ? l.push(`${n}  (x${r - e})`) : l.push(...t.slice(e, r)), e = r;
  }
  return l;
}
function D(t, o) {
  const l = [], e = o === 1 ? 2 : 1;
  for (let n = 0; n < t.length; ) {
    const r = t[n][o];
    let i = n + 1;
    for (; t[i]?.[o] === r; ) i++;
    if (i === n + 1)
      l.push(t[n][0]);
    else {
      l.push(r);
      for (let s = n; s < i; s++) l.push("  " + t[s][e]);
    }
    n = i;
  }
  return O(l, (n) => n.startsWith("  "));
}
function B(t, o, l) {
  let e = 0, n = "", r = !1;
  for (const i of t) {
    const s = l && Y.test(i);
    if (s || l && I.test(i))
      n = i, r = s;
    else if (!l || n && i.startsWith("  ")) {
      const c = X.exec(i), f = c ? c[1] : i, u = l ? r ? f.slice(2) + " " + n : n + " " + f.slice(2) : f;
      for (let d = c ? Number(c[2]) : 1; d > 0; d--)
        if (u !== o[e++]) return !1;
    } else if (n = "", i !== o[e++]) return !1;
  }
  return e === o.length;
}
function F(t) {
  if (P.test(t)) return [];
  if (/^\s*(?:\{|\[\s*(?:["\[\{\d\]-]|true|false|null))/.test(t)) {
    const s = M(t);
    if (s !== void 0) return s.length < t.length ? [s] : [];
    if (!v.test(t)) return [];
  }
  const o = t.includes(`\r
`) ? `\r
` : `
`, l = t.endsWith(o) ? o : "", e = (l ? t.slice(0, -l.length) : t).split(o);
  if (e.length < 2 || /\S[ \t]{2,}[$(+-]?\p{Nd}/u.test(t) || e.some((s) => /[\r\n]/.test(s))) return [];
  const n = [], r = (s, c) => {
    const f = s.join(o) + l;
    f.length < t.length && B(s, e, c) && n.push(f);
  }, i = e.map((s) => s.includes("  ") ? null : G.exec(s));
  if (i.every((s) => s !== null) && (r(D(i, 1), !0), i.some((s, c) => c > 0 && s[2] === i[c - 1][2] && s[1] !== i[c - 1][1]) && r(D(i, 2), !0)), !t.includes("  (x") && e.every((s) => J.test(s) || v.test(s)) && r(O(e, (s) => v.test(s)), !1), !t.includes("  (x") && /(?:: | - )(?:error|warning)\b/.test(t)) {
    const s = q(e);
    if (s) {
      const c = s.join(o) + l;
      c.length < t.length && n.push(c);
    }
  }
  for (const s of j(e, o, l))
    s.length < t.length && n.push(s);
  return n;
}
const T = (t, o) => Number.isInteger(o) && o >= 1 && o <= L && (t.length <= o || t.length <= 2 * o && Array.from(t).length <= o), et = (t) => T(t, L) && t.includes(`
`) && Z(t);
async function nt(t, o, l, e = "context") {
  if (o.localProfile !== W || !o.localMaxChars || !T(t, o.localMaxChars)) return null;
  const n = H(o.localPolicy);
  if (!n || l?.aborted || !t.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\u2028\u2029]|\||<\/?protect|<<tzm:ccr:|~~~|\x60|\{"tokemizer_columns":/iu.test(t) || t.includes("[[") && (!/^\s*[\[{]/.test(t) || M(t) === void 0) || /^(?:#!|---|\+\+\+ |diff --git |@@ |<\?xml|<!DOCTYPE|[ \t]*(?:import |from |def |class |\w+\s*=\s*["'[{]))/m.test(t)) return null;
  const r = P.test(t) || /^[ \t]*(?:echo|printf|export|source|set|cd|[A-Z][a-z]+-[A-Z][A-Za-z]+)[ \t]+\S/m.test(t) || /^[ \t]*(?:select|insert|update|delete|create|alter|drop)[ \t]+.+;[ \t]*$/im.test(t) || /^\s*(?:%YAML[ \t]|[\w.-]+:[ \t]*\r?\n[ \t]+\S)/.test(t);
  if (r && e !== "strict_shrink") return null;
  const [i, s] = t.trimStart().split(/\r?\n/, 2);
  if (s && [",", "	", ";"].some((a) => i.includes(a) && s.includes(a) && i.split(a).every((x) => /^"?[A-Za-z_][\p{L}\p{N}_ .-]*"?$/u.test(x.trim())))) return null;
  const c = /* @__PURE__ */ new Set(), f = R(t, n, c);
  if (!f || f.text.length > L * 2) return null;
  const { text: u, count: d } = f;
  if (d && R(u, n, c)?.text !== u) return null;
  const p = r ? u : S(u, n);
  if (p === void 0 || p !== u && P.test(u)) return null;
  const k = new Set(r ? [] : F(p));
  if (p !== u && k.add(p), !k.size && !d) return null;
  const { countTokens: y, setMergeCacheSize: A } = await $();
  if (l?.aborted) return null;
  A(256);
  let h = u, b, g, m;
  try {
    b = y(t), g = d ? y(u) : b, m = g;
    for (const a of k) {
      if (a.includes(t) || R(a, n, c)?.text !== a || S(a, n) !== a) continue;
      const x = y(a);
      x > 0 && x < Math.min(m, b) && (h = a, m = x);
    }
  } finally {
    A(0);
  }
  if (l?.aborted || h === t || p !== u && h === u || !m || g > 32768 || d > 8192) return null;
  const z = {
    status: "optimized",
    optimized_output: h,
    original_tokens: b,
    optimized_tokens: m,
    privacy_normalized_tokens: g,
    token_savings: g - m,
    tokenizer: "cl100k_base",
    local: !0,
    redaction_count: d,
    representation: d ? "redacted" : "original",
    canonical_applied: p !== u && h !== u,
    ...d && { permitted_text: u }
  };
  return !z.token_savings || z.token_savings * 100 >= g * _.min_saving_percent ? z : null;
}
export {
  W as localLogProfile,
  et as localOutputCandidate,
  nt as prepareLocalPaste,
  tt as warmPasteTokenizer,
  T as withinPasteLimit
};
