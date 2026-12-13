import P from "./paste-log-profile.js";
import { hasDiagnostics as x } from "./paste-layout.js";
const E = /* @__PURE__ */ new Set([
  "credential_assignment",
  "credential_token",
  "email_address",
  "phone_number",
  "credit_card_number",
  "id_number",
  "person_name",
  "street_address",
  "arabic_id_number",
  "arabic_person_name",
  "arabic_street_address",
  "organization",
  "ip_address"
]);
function $(e) {
  const r = e;
  if (!(!Array.isArray(r?.enabled) || !r.enabled.every((s) => E.has(s)) || !Array.isArray(r.custom) || r.custom.length > 32 || !r.custom.every((s) => Array.isArray(s) && s.length === 4 && typeof s[0] == "string" && /^[\p{L}\p{N}_ :#-]{1,80}$/u.test(s[0]) && Number.isInteger(s[1]) && s[1] >= 0 && s[1] <= 32 && (s[1] === 0 ? s[2] === "literal" : ["digit", "decimal", "upper"].includes(s[2])) && typeof s[3] == "string" && /^[\p{L}\p{N}_ *#:\[\]-]{1,64}$/u.test(s[3])) || !Array.isArray(r.canonical) || r.canonical.length > 128 || !r.canonical.every((s) => Array.isArray(s) && s.length === 2 && s.every((i) => typeof i == "string" && /^[\p{L}\p{N}][\p{L}\p{N} ]{0,95}$/u.test(i)))))
    return r;
}
const v = /\b((?:(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret)[ \t]*[:=][ \t]*|authorization[ \t]*[:=][ \t]*(?:basic|bearer)[ \t]+))([^\s"'<>[\]{},;\x60()]+)/gi, R = /(?<![\p{L}\p{N}_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})(?![\p{L}\p{N}_-])/gu, C = /(?:(?<![\p{L}\p{N}_])[a-z0-9_]|(?<=[\p{L}\p{N}_])[.%+-])[a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}(?![\p{L}\p{N}_])/giu, L = /(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret|authorization|address|عنوان)/i, h = /\p{Nd}(?:[\s().+-]*\p{Nd}){6}/u, D = new RegExp(P.log_date, "gm");
function I(e) {
  if (!h.test(e) || !h.test(e.replace(D, "#"))) return !1;
  if (!/^\s*[\[{]/.test(e)) return !0;
  try {
    JSON.parse(e);
  } catch {
    return !0;
  }
  const r = e.replace(
    /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (s) => s.startsWith('"') || !/[.eE]/.test(s) ? s : "#"
  );
  return h.test(r);
}
function S(e, r, s) {
  const i = (n) => r.enabled.includes(n), l = /["{}]/.test(e) || /^\s*\[/.test(e) && /\]\s*$/.test(e);
  if (/[İıſK\u001c-\u001f\u0085]/.test(e) || l && (/\\/.test(e) || L.test(e)) || /<\/|(?:token\b["']?\s*[:=]|secret(?:[ _-]?key)?["']?\s*[:=]|private[ _-]?key|connection[ _-]?string|(?:database|db|redis|private|internal)[ _-]?url|aws[ _-]?(?:access|secret)|account[ _-]?key|shared[ _-]?access|app[ _-]?key|client[ _-]?key|:\/\/|AKIA|ASIA|eyJ)/i.test(e) || i("organization") && /company|organi[sz]ation|employer|vendor/i.test(e) || i("ip_address") && /(?:\d+\.){3}\d+|::|(?:[\da-f]{1,4}:){7}/i.test(e) || i("credential_token") && /(?:server|data source|host)\s*=[^;\n]+;/i.test(e) || /cookie|sess(?:ion)?id|connect\.sid|_(?:password|passwd|pwd)|authorization\s*[:=]\s*(?:token|apikey)\s/i.test(e) || e.includes(`
`) && e.includes(",") && /name|password|passwd|pwd|key|token|secret|phone|mobile/i.test(e) || i("person_name") && /(?:contact|name|customer|client|user|operator|reported\s*by|assigned\s*to)["']?[ \t]*[:=#-]/i.test(e) || i("street_address") && /address/i.test(e) || r.enabled.some((n) => n.startsWith("arabic_")) && /(?:هوية|جواز|إقامة|المدني|اسم|العميل|المستخدم|الاتصال|أبلغ|المسند|عنوان)/.test(e)) return;
  let t = e, o = 0;
  const a = /* @__PURE__ */ new Map(), _ = /* @__PURE__ */ new Map(), N = new Set(e.match(/\b(?:E|TEL|ID)\d+\b/g)), m = (n, c) => {
    const p = n + ":" + c.toLowerCase();
    if (!a.has(p)) {
      let u = _.get(n) ?? 1;
      for (; N.has(n + u); ) u++;
      a.set(p, n + u), _.set(n, u + 1);
    }
    return a.get(p);
  };
  if (i("credential_assignment") && L.test(t)) {
    if (l || /['\x60]/.test(t) || /[^\x00-\x7f]/.test(t)) return;
    t = t.replace(v, (n, c, p) => p === "*" || !/^authorization/i.test(c) && /^(must|should|required|optional|none|null|true|false)$/i.test(p) ? n : (o++, c + "*"));
  }
  if (i("credential_token") && (t = t.replace(R, () => (o++, "*"))), i("phone_number") && !l && (t = t.replace(
    /^((?:(?:INFO|WARN|ERROR) )?(?:phone|mobile|tel|fax)[ \t]*[:=][ \t]*)(?:\+?[0-9]{9,12}|[0-9]{8})[ \t]*$/gim,
    (n, c) => (o++, c + m("TEL", n.replace(/\D/g, "")) + n.slice(n.trimEnd().length))
  )), !((i("credit_card_number") || i("phone_number")) && I(t)) && !(i("email_address") && t.includes("@") && (t = t.replace(C, (n) => (o++, m("E", n))), t.replace(/^  @[0-9]+ /gm, "").includes("@")))) {
    if (i("id_number")) {
      t = t.replace(
        /(?<![\p{L}\p{N}_])((?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)[ \t]*[:#=][ \t]*)([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*)/giu,
        (n, c, p) => {
          if (s.has(p)) return n;
          o++;
          const u = m("ID", p);
          return s.add(u), c + u;
        }
      );
      for (const n of t.matchAll(/(?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)(?:[ \t]*[:#=][ \t]*(ID\d+)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_]))?/giu))
        if (!s.has(n[1])) return;
    }
    for (const [n, c, p, u] of r.custom) {
      if (!t.includes(n)) continue;
      const A = p === "upper" ? /^[A-Z]+/ : p === "decimal" ? /^\p{Nd}+/u : /^[0-9]+/;
      let g = 0, y = "";
      for (let d = t.indexOf(n); d >= 0; ) {
        const f = d + n.length, z = c ? A.exec(t.slice(f, f + c * 2))?.[0] ?? "" : "", b = Array.from(z).slice(0, c);
        if (b.length < c) {
          d = t.indexOf(n, d + 1);
          continue;
        }
        const k = f + b.join("").length;
        t.slice(d, k) !== u && o++, y += t.slice(g, d) + u, g = k, d = t.indexOf(n, g);
      }
      if (t = y + t.slice(g), t.length > 32768) return;
    }
    if (!(o && (l || !t.trim() || t.includes(e) || o > Array.from(e).length)))
      return { text: t, count: o };
  }
}
function M(e, r) {
  if (!r.canonical.length) return e;
  const s = e.toLowerCase();
  if (!r.canonical.some(([a]) => s.includes(a.toLowerCase()))) return e;
  if (x(e, 1) || /[^\p{L}\p{N} .,!?;\r\n-]|[.-][\p{L}\p{N}]/u.test(e) || /\b(?:return|header|parameter|argument|property|attribute|key|field|identifier|define|meaning|spell|quote)\b/i.test(e) || r.custom.some(([, , , a]) => e.includes(a))) return;
  const i = new Map(r.canonical.map(([a, _]) => [a.toLowerCase(), _]));
  if (i.size !== r.canonical.length) return;
  const l = [...i.keys()].sort((a, _) => _.length - a.length), t = new RegExp("(?<![\\p{L}\\p{N}_])(?:" + l.join("|") + ")(?![\\p{L}\\p{N}_])", "giu");
  if (r.canonical.some(([, a]) => s.includes(a.toLowerCase()) && a.search(t) >= 0)) return;
  const o = e.replace(t, (a) => i.get(a.toLowerCase()) ?? a);
  if (!(o.search(t) >= 0))
    return o;
}
export {
  M as canonicalPaste,
  $ as pastePolicy,
  S as redactPaste
};
