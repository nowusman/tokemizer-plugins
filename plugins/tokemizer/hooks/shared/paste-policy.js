import N from "./paste-log-profile.js";
import { hasDiagnostics as L } from "./paste-layout.js";
const A = /* @__PURE__ */ new Set([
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
  "arabic_street_address"
]);
function I(n) {
  const r = n;
  if (!(!Array.isArray(r?.enabled) || !r.enabled.every((e) => A.has(e)) || !Array.isArray(r.custom) || r.custom.length > 32 || !r.custom.every((e) => Array.isArray(e) && e.length === 4 && typeof e[0] == "string" && /^[\p{L}\p{N}_ :#-]{1,80}$/u.test(e[0]) && Number.isInteger(e[1]) && e[1] >= 0 && e[1] <= 32 && (e[1] === 0 ? e[2] === "literal" : ["digit", "decimal", "upper"].includes(e[2])) && typeof e[3] == "string" && /^[\p{L}\p{N}_ *#:\[\]-]{1,64}$/u.test(e[3])) || !Array.isArray(r.canonical) || r.canonical.length > 128 || !r.canonical.every((e) => Array.isArray(e) && e.length === 2 && e.every((c) => typeof c == "string" && /^[\p{L}\p{N}][\p{L}\p{N} ]{0,95}$/u.test(c)))))
    return r;
}
const z = /\b((?:(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret)[ \t]*[:=][ \t]*|authorization[ \t]*[:=][ \t]*(?:basic|bearer)[ \t]+))([^\s"'<>[\]{},;\x60()]+)/gi, k = /(?<![\p{L}\p{N}_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})(?![\p{L}\p{N}_-])/gu, P = /(?:(?<![\p{L}\p{N}_])[a-z0-9_]|(?<=[\p{L}\p{N}_])[.%+-])[a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}(?![\p{L}\p{N}_])/giu, h = /(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret|authorization|address|عنوان)/i, d = /\p{Nd}(?:[\s().+-]*\p{Nd}){6}/u, x = new RegExp(N.log_date, "gm");
function E(n) {
  if (!d.test(n) || !d.test(n.replace(x, "#"))) return !1;
  if (!/^\s*[\[{]/.test(n)) return !0;
  try {
    JSON.parse(n);
  } catch {
    return !0;
  }
  const r = n.replace(
    /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (e) => e.startsWith('"') || !/[.eE]/.test(e) ? e : "#"
  );
  return d.test(r);
}
function Z(n, r) {
  const e = (i) => r.enabled.includes(i), c = /["{}]/.test(n) || /^\s*\[/.test(n) && /\]\s*$/.test(n);
  if (/[İıſK\u001c-\u001f\u0085]/.test(n) || c && (/\\/.test(n) || h.test(n)) || e("person_name") && /(?:contact|name|customer|client|user|operator|reported\s*by|assigned\s*to)[ \t]*[:#-]/i.test(n) || e("street_address") && /address/i.test(n) || r.enabled.some((i) => i.startsWith("arabic_")) && /(?:هوية|جواز|إقامة|المدني|اسم|العميل|المستخدم|الاتصال|أبلغ|المسند|عنوان)/.test(n)) return;
  let t = n, a = 0;
  if (e("credential_assignment") && h.test(t)) {
    if (c || /['\u0085]/.test(t) || /[^\x00-\x7f]/.test(t)) return;
    t = t.replace(z, (i, s, o) => o === "*" || !/^authorization/i.test(s) && /^(must|should|required|optional|none|null|true|false)$/i.test(o) ? i : (a++, s + "*"));
  }
  if (e("credential_token") && (t = t.replace(k, () => (a++, "*"))), e("phone_number") && !c && (t = t.replace(
    /^((?:(?:INFO|WARN|ERROR) )?(?:phone|mobile|tel|fax)[ \t]*[:=][ \t]*)(?:\+?[0-9]{9,12}|[0-9]{8})[ \t]*$/gim,
    (i, s) => (a++, s + "[PHONE]" + i.slice(i.trimEnd().length))
  )), !((e("credit_card_number") || e("phone_number")) && E(t)) && !(e("email_address") && t.includes("@") && (t = t.replace(P, () => (a++, "[EMAIL]")), t.replace(/^  @[0-9]+ /gm, "").includes("@"))) && !(e("id_number") && (t = t.replace(
    /(?<![\p{L}\p{N}_])((?:employee[ ]*id|passport|national[ ]*id|ssn)[ \t]*[:#][ \t]*)[a-z0-9-]{3,19}(?:[a-z0-9](?![\p{L}\p{N}_])|-(?=[\p{L}\p{N}_]))/giu,
    (i, s) => (a++, s + "[ID]")
  ), /(?:employee\s*id|passport|national\s*id|ssn|social\s*security\s*number)(?![ \t]*[:#][ \t]*\[ID\])/i.test(t)))) {
    for (const [i, s, o, f] of r.custom) {
      if (!t.includes(i)) continue;
      const b = o === "upper" ? /^[A-Z]+/ : o === "decimal" ? /^\p{Nd}+/u : /^[0-9]+/;
      let l = 0, g = "";
      for (let u = t.indexOf(i); u >= 0; ) {
        const p = u + i.length, y = s ? b.exec(t.slice(p, p + s * 2))?.[0] ?? "" : "", m = Array.from(y).slice(0, s);
        if (m.length < s) {
          u = t.indexOf(i, u + 1);
          continue;
        }
        const _ = p + m.join("").length;
        t.slice(u, _) !== f && a++, g += t.slice(l, u) + f, l = _, u = t.indexOf(i, l);
      }
      if (t = g + t.slice(l), t.length > 32768) return;
    }
    if (!(a && (c || !t.trim() || t.includes(n) || a > Array.from(n).length)))
      return { text: t, count: a };
  }
}
function $(n, r) {
  if (!r.canonical.length) return n;
  const e = n.toLowerCase();
  if (!r.canonical.some(([s]) => e.includes(s.toLowerCase()))) return n;
  if (L(n, 1) || /[^\p{L}\p{N} .,!?;\r\n-]|[.-][\p{L}\p{N}]/u.test(n) || /\b(?:return|header|parameter|argument|property|attribute|key|field|identifier|define|meaning|spell|quote)\b/i.test(n) || r.custom.some(([, , , s]) => n.includes(s))) return;
  const c = new Map(r.canonical.map(([s, o]) => [s.toLowerCase(), o]));
  if (c.size !== r.canonical.length) return;
  const t = [...c.keys()].sort((s, o) => o.length - s.length), a = new RegExp("(?<![\\p{L}\\p{N}_-])(?:" + t.join("|") + ")(?![\\p{L}\\p{N}_-])", "giu");
  if (r.canonical.some(([, s]) => e.includes(s.toLowerCase()) && s.search(a) >= 0)) return;
  const i = n.replace(a, (s) => c.get(s.toLowerCase()) ?? s);
  if (!(i.search(a) >= 0))
    return i;
}
export {
  $ as canonicalPaste,
  I as pastePolicy,
  Z as redactPaste
};
