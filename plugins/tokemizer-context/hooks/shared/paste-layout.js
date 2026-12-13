import h from "./paste-log-profile.js";
const g = new RegExp(h.stack_frame), x = "(?:" + h.timestamp + "|" + h.iso_timestamp + "|\\[" + h.iso_timestamp + "\\])", d = new RegExp("^(?:" + x + " )?(?:" + h.plain_severity + ")", "i"), b = /^((?:[A-Za-z]:)?[\w./\\+-]+\.[a-zA-Z0-9]+(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\)))(: | - )((?:error|warning)\b[^\[\]]+)$/, m = /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}T\S+ |(?:[\w.-]+=\S+ ){2}|(?:[A-Za-z]:)?[./\\][\w./\\-]+:\d+: )/, w = /^\[(?:Next \d+ lines repeat|Lines [\d,]+\]|Prefix\]|Paragraph repeated|same diagnostic|Directory \$D\])/m, $ = /^[\p{L}][\p{L}\p{M}\p{N} ,;.!?،。！？؟\r\n-]{38,}[.!?。！？؟]$/u, A = new RegExp([h.literal_task, h.literal_instruction, h.literal_log].join("|"), "i");
function v(e, i = 2) {
  for (const o of e.split(/\r?\n/))
    if ((d.test(o) || g.test(o) || m.test(o) || b.test(o)) && --i === 0)
      return !0;
  return !1;
}
function z(e) {
  try {
    JSON.parse(e);
  } catch {
    return;
  }
  return e.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, (i) => i[0] === '"' ? i : "");
}
function y(e, i) {
  const o = [];
  for (let t = 0; t < e.length; ) {
    let s = 0, r = 0;
    for (let n = 1; n <= 128 && t + n * 2 <= e.length && i[t + n - 1]; n++) {
      if (e[t] !== e[t + n]) continue;
      let c = n;
      for (; e[t + c] === e[t + c % n]; ) c++;
      const a = Math.floor(c / n);
      if ((a - 1) * n > (r - 1) * s && (s = n, r = a, t + c === e.length))
        break;
    }
    s ? (s === 1 ? o.push(e[t] + "  (x" + r + ")") : o.push("[Next " + s + " lines repeat " + r + " times]", ...e.slice(t, t + s)), t += s * r) : o.push(e[t++]);
  }
  return o;
}
function D(e, i) {
  const o = /* @__PURE__ */ new Map();
  return e.forEach((t, s) => {
    i[s] && (o.has(t) || o.set(t, []), o.get(t).push(s + 1));
  }), e.flatMap((t, s) => {
    const r = o.get(t);
    return !r || r.length < 2 || t.trimEnd() !== t || r[r.length - 1] - r[0] === r.length - 1 ? [t] : r[0] === s + 1 ? ["[Lines " + r.join(",") + "] " + t] : [];
  });
}
function N(e) {
  if (e.length < 3 || !/^(INFO|DEBUG) \w+=/.test(e[0])) return;
  const [i, ...o] = e[0].split(" "), t = o.map((r) => r.split("=", 1)[0]);
  if (t.length < 2 || t.includes("timestamp") || new Set(t).size !== t.length || t.some((r) => !/^[A-Za-z_][\w.-]*$/.test(r))) return;
  const s = [i, t.join("	")];
  for (const r of e) {
    const [n, ...c] = r.split(" ");
    if (n !== i || c.length !== t.length) return;
    const a = c.map((u, f) => u.slice(t[f].length + 1));
    if (!a.every((u, f) => /^[\w./:+%-]+$/.test(u) && c[f] === t[f] + "=" + u)) return;
    s.push(a.join("	"));
  }
  return s;
}
function j(e, i) {
  const o = [];
  for (let t = 0; t < e.length; ) {
    const s = e[t], r = e[t + 1];
    if (!i[t] || !i[t + 1] || s === r) {
      o.push(s), t++;
      continue;
    }
    let n = 0;
    for (; n < s.length && s[n] === r[n]; ) n++;
    for (; n && !/[\\/ ]/.test(s[n - 1]); ) n--;
    if (n < 16) {
      o.push(s), t++;
      continue;
    }
    const c = s.slice(0, n);
    let a = t + 2;
    for (; i[a] && e[a].startsWith(c); ) a++;
    e[a]?.startsWith("  ") ? o.push(...e.slice(t, a)) : o.push("[Prefix] " + c.trimEnd(), ...e.slice(t, a).map((u) => "  " + u.slice(c.trimEnd().length))), t = a;
  }
  return o;
}
function k(e, i, o, t) {
  if (e.some((f) => f.includes("$D"))) return;
  const s = /* @__PURE__ */ new Map(), r = e.map((f, p) => {
    if (!i[p]) return;
    const l = /(?:^|[(\s"])((?:[A-Za-z]:)?[./\\\w-]+[/\\])[\w.-]+:\d+/.exec(f)?.[1];
    return l && l.length >= 12 && s.set(l, (s.get(l) ?? 0) + 1), l;
  });
  let n = "", c = 0;
  for (const [f, p] of s)
    (p - 1) * f.length > c && (c = (p - 1) * f.length, n = f);
  if (!n) return;
  const a = n.slice(0, -1), u = e.map((f, p) => r[p] === n ? f.replace(n, "$D" + n.slice(-1)) : f);
  if (u.every((f, p) => f.replaceAll("$D", a) === e[p]))
    return ["[Directory $D] " + a, ...u].join(o) + t;
}
function E(e, i) {
  const o = Array(i.length);
  let t = 0;
  for (let s = 0; s < e.length; s++) {
    for (; o[t] !== void 0; ) t++;
    const r = e[s], n = /^\[Lines ([\d,]+)\] (.+)$/.exec(r), c = /^\[Next (\d+) lines repeat (\d+) times\]$/.exec(r), a = /^(.+)  \(x(\d+)\)$/.exec(r);
    if (n)
      for (const u of n[1].split(",")) o[Number(u) - 1] = n[2];
    else if (c) {
      const u = Number(c[1]);
      for (let f = 0; f < u * Number(c[2]); f++) o[t++] = e[s + 1 + f % u];
      s += u;
    } else if (a)
      for (let u = 0; u < Number(a[2]); u++) o[t++] = a[1];
    else if (r.startsWith("[Prefix] "))
      for (; e[s + 1]?.startsWith("  "); ) o[t++] = r.slice(9) + e[++s].slice(2);
    else o[t++] = r;
  }
  return o.length === i.length && i.every((s, r) => o[r] === s);
}
function L(e, i, o) {
  const t = [];
  if (e.some((r) => w.test(r) || r.includes("  (x"))) return t;
  const s = e.map((r) => d.test(r) || g.test(r) || m.test(r));
  if (s.some(Boolean)) {
    const r = N(e);
    r && t.push(r.join(i) + o);
    const n = k(e, s, i, o);
    n && t.push(n);
    for (const c of [y(e, s), D(e, s), j(e, s)])
      c.length <= e.length + 1 && E(c, e) && t.push(c.join(i) + o);
  }
  if (e.includes("")) {
    const r = i + i, n = e.join(i).split(r), c = [];
    for (let a = 0; a < n.length; ) {
      let u = a + 1;
      if ($.test(n[a])) for (; n[u] === n[a]; ) u++;
      const f = u - a;
      c.push((f > 1 ? "[Paragraph repeated " + f + " times]" + i : "") + n[a]), a = u;
    }
    c.length < n.length && t.push(c.join(r) + o);
  }
  return t;
}
export {
  z as compactJson,
  b as compilerDiagnostic,
  d as diagnostic,
  v as hasDiagnostics,
  L as layoutCandidates,
  A as literalTask,
  x as timestamp
};
