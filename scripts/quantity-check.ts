const QUANTITY = /(?<![\d.A-Za-z])([+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[ \t]*((?:个百分点|毫秒|分钟|小时|万人|万元|人次|公里|千米|厘米|毫米|比特|字节|公斤|千克|毫升|人|名|家|次|元|秒|天|年|月|周|度|倍|分|米|克|升|个|台|笔|件|页|位|片|枚|张|袋|箱|盘|份|组|批|条|帧|部|圈|瓦时|瓦|路|%|％|‰|℃|[A-Za-z]+)(?:[ \t]*\/[ \t]*(?:分钟|小时|秒|分|天|年|月|周|人|次|[A-Za-z]+))?)?/gu;

export function quantities(text: string) {
  const withoutTimes = text.replace(/\b\d{1,2}:\d{2}\b|第\d+[周天月]/gu, t => " ".repeat(t.length));
  return Array.from(withoutTimes.matchAll(QUANTITY), m => ({
    raw: m[0].trim(), value: m[1]!.replaceAll(",", "").replace("−", "-"),
    per: /每(毫米|厘米|米|秒|分钟|小时)[\p{Script=Han}\s]{0,8}$/u.exec(text.slice(Math.max(0, m.index - 12), m.index))?.[1],
    unit: m[2]?.replace("％", "%").replace(/\s/gu, "") ?? "", index: m.index,
  }));
}

export type Amount = ReturnType<typeof quantities>[number];
type Observation = Amount & { phase: string };

export function sameAmount(a: Amount, b: Amount) {
  if (a.unit !== b.unit || a.per !== b.per) return false;
  if (a.value === b.value) return true;
  if (a.value.length > 16 || b.value.length > 16) return false;
  const [x, y] = decimals(a.value, b.value);
  return x === y;
}

// Use explicit labels only. Three or more values with no unique pair remain unassessed.
export function phaseOf(text: string) {
  return text.match(/第[一二三四五六七八九十\d]+[周天月]|(?:升级|发布|培训|上线|启用|改造|调班|处理|干预|实施|(?:调整|变更)[\p{Script=Han}]{0,6}?)[前后]|上周|本周|上月|本月|上期|本期|这期|[新旧](?:版本?|方案|流程)/gu)
    ?.at(-1)?.replace("这期", "本期").replace(/^.+([前后])$/u, "$1") ?? "";
}

export const units = new Map<string, [string, bigint]>([
  ["毫秒", ["time", 1n]], ["秒", ["time", 1000n]], ["分钟", ["time", 60000n]], ["小时", ["time", 3600000n]],
  ["毫米", ["length", 1n]], ["厘米", ["length", 10n]], ["米", ["length", 1000n]], ["公里", ["length", 1000000n]], ["千米", ["length", 1000000n]],
  ["克", ["mass", 1n]], ["千克", ["mass", 1000n]], ["公斤", ["mass", 1000n]],
  ["比特", ["data", 1n]], ["字节", ["data", 8n]],
]);

// Exact integer comparisons avoid rounding a near miss into a match.
export function decimals(...values: string[]) {
  const digits = Math.max(...values.map(v => v.split(".")[1]?.length ?? 0));
  return values.map(v => {
    const [whole, fraction = ""] = v.split(".");
    return BigInt(whole + fraction.padEnd(digits, "0"));
  });
}

export function comparison(left: string, right: string, agrees: boolean) {
  return { agrees, calculation: `${left} ${agrees ? "=" : "≠"} ${right}` };
}

// null requests manual review. undefined falls back to comparing the literal value.
export function calculationFor(q: Amount, part: string, source: Observation[], body: string, previous: string) {
  const prefix = part.slice(Math.max(0, q.index - 64), q.index);
  const suffix = part.slice(q.index + q.raw.length, q.index + q.raw.length + 18);
  const relative = /(?:相对(?:增[长幅]|下[降滑]|降幅|变化|提[高升])|增幅|降幅|涨幅|跌幅)(?:为|是|了|约)?\s*$/u.test(prefix);
  const difference = /(?:相差|差值|差额|平均差|差距|之差)(?:为|是|约)?\s*$/u.test(prefix) ||
    /^.{0,14}(?:平均差|客流差|之差|差值|差额)/u.test(suffix);
  const directional = /比.{1,24}(?:多|少|长|短|慢|快|节省|节约|高|低|减少|增加)(?:等|用)?了?\s*$/u.test(prefix);
  const per = q.per;
  const phase = phaseOf(prefix);
  let pair = source;
  let namedPair = false;
  if (directional && phase) {
    const vs = /^(.*?)(?:比|较)(.+)$/u.exec(prefix);
    const target = /相比/u.test(prefix) ? phaseOf(previous.split("比")[0]!) : phaseOf(vs?.[1] ?? "");
    if (target && target !== phase) {
      const base = source.filter(n => n.phase === phase);
      const other = source.filter(n => n.phase === target);
      if (base.length !== 1 || other.length !== 1) return null;
      pair = [...base, ...other];
      namedPair = true;
    }
  } else if (difference && phase && source.length > 2) {
    pair = source.filter(n => n.phase === phase);
  }
  if (relative && pair.length === 2) {
    const [first, second] = pair;
    // Reports often list the current value before the baseline.
    const order = ["上周:本周", "上月:本月", "上期:本期", "前:后", "旧版:新版", "旧版本:新版本", "旧方案:新方案", "旧流程:新流程"];
    if (order.includes(`${second!.phase}:${first!.phase}`)) pair = [second!, first!];
    namedPair = order.includes(`${pair[0]!.phase}:${pair[1]!.phase}`);
  }
  const [a, b] = pair;
  if (!a || [q, ...pair].some(n => n.value.length > 16)) return undefined;

  if (source.length === 1 && a.unit !== q.unit && phase && a.phase && phase !== a.phase) return null;
  if (/同比/u.test(part) && !/同比|(?:去年|上年)同期/u.test(body)) return null;
  if (source.length === 1 && (difference || relative || directional)) {
    return body.includes(part.trim()) ? undefined : null;
  }
  if (source.length === 1 && a.per !== per) {
    if (!a.per || !per || a.unit !== q.unit) return null;
    const from = units.get(a.per), to = units.get(per);
    if (!from || !to || from[0] !== to[0]) return null;
    const [x, y] = decimals(a.value, q.value);
    return comparison(`${a.raw}/${a.per}`, `${q.raw}/${per}`, x! * to[1] === y! * from[1]);
  }

  if (source.length === 1 && a.unit !== q.unit && !per) {
    const field = /以([^\s，。]{1,3})为单位/u.exec(body)?.[1];
    const implied = field && previous.endsWith(field) && /填|输入/u.test(prefix) ? field : "";
    const from = units.get(a.unit), to = units.get(q.unit || implied);
    if (!from || !to || from[0] !== to[0]) return undefined;
    const [x, y] = decimals(a.value, q.value);
    return comparison(a.raw, q.unit ? q.raw : q.raw + " " + implied, x! * from[1] === y! * to[1]);
  }

  if (per && b && pair.length === 2 && a.unit === per && /每\s*\d/u.test(body) && b.unit === q.unit) {
    const [interval, total, rate, one] = decimals(a.value, b.value, q.value, "1");
    if (interval! <= 0n) return null;
    return comparison(`${b.raw} ÷ ${a.raw}`, `${q.raw}/${per}`, interval! * rate! === total! * one!);
  }

  if (!difference && !relative && !directional) return undefined;
  if (pair.length !== 2 || !b || !a.unit || a.unit !== b.unit || a.unit === "倍") return null;
  const [x, y, result, hundred] = decimals(a.value, b.value, q.value, "100");
  const delta = y! - x!;
  const abs = delta < 0n ? -delta : delta;
  const decrease = /下降|降低|降幅|跌幅|节省|节约|(?:少|短|快|低|减少)(?:等|用)?了?\s*$/u.test(prefix);
  if (relative || directional) {
    // A signed comparison needs an identifiable baseline in the cited text.
    if (!namedPair && !/从|由|降至|降到|升至|升到|旧|原先|之前|上周|上月|前.+后/u.test(body)) return null;
    const inverse = !namedPair && /比(?:新|现在|本周|本月|调整后)/u.test(prefix);
    if (delta !== 0n && (delta < 0n) !== (decrease !== inverse)) return null;
  }
  const [high, low] = delta < 0n ? [a.value, b.value] : [b.value, a.value];
  const mark = a.unit === "%" ? "%" : "";
  const subtraction = `${high}${mark} − ${low}${mark}`;
  if (relative) {
    if (q.unit !== "%" || x! <= 0n) return null;
    return comparison(`(${subtraction}) ÷ ${a.value}${mark}`, `${q.value}%`, abs * hundred! === result! * x!);
  }
  if (q.unit !== (mark ? "个百分点" : a.unit)) return null;
  return comparison(subtraction, `${q.value} ${q.unit}`, abs === result);
}
