import { calculationFor, phaseOf, quantities, sameAmount } from "./quantity-check";
import { measures, relationFor, scalars } from "./quantity-relations";

// The agent knows the user's task. A finished draft alone cannot distinguish a
// source-based answer from a short concept explanation or a commissioned story.
export type ExplanationTask = "concept" | "source";

export function parseExplanationTask(value?: string): ExplanationTask {
  if (value === "concept" || value === "source") return value;
  throw new Error("--explain 需要 concept（概念短问）或 source（结合原文解释）");
}

// Recognize common locators. A missed locator is advisory; confirming support
// for each claim requires reading the actual passage.
const LOCATOR = /第\s*[\d一二三四五六七八九十百]+\s*[页章节]|(?:表|页码)\s*[A-Za-z]?\d+|\b(?:pp?\.|pages?|table|section)\s*\d+|[“「《][^“「《”」》\n]+[”」》](?:一?节|章)|(?:章节|小节|原文|原句)\s*[：:]\s*\S|[（(]\s*[“「][^“「”」\n]+[”」]\s*[）)]/iu;

// Only a line label or a standalone heading is evidence of a location.
// Mentions in prose (including the reader's question) cannot establish it.
const NUMBERED = /表[ \t]*[A-Za-z]?\d+(?:[.-]\d+)*|第[ \t]*\d+[ \t]*页|\b(?:table|page)[ \t]+\d+(?:[.-]\d+)*/iu;
const MARKER = new RegExp(
  String.raw`(?:原文|原句)\s*[：:]\s*[“「](?<quote>[^”」\r\n]{1,180})[”」]|` +
  String.raw`[（(]\s*(?:见\s*)?[“「][^（）()\n]{1,200}[”」]\s*[）)]|[“「《][^“「《”」》\n]{1,100}[”」》](?:一?节|章)|` + NUMBERED.source, "giu",
);
const CAPTION = new RegExp(`^(?:${NUMBERED.source})(?=\\s|[：:]|$)`, "iu");
const labelKey = (label: string) => label.match(NUMBERED)?.[0] === label ? label.replace(/\s+/gu, "").toLowerCase() : label.trim();

type Passage = { line: number; excerpt: string };
type Candidate = Passage & {
  truncated: boolean;
  passages?: Passage[];
  partial?: boolean;
  excluded_lines?: number[];
  review_only?: string;
};
type Evidence = {
  paragraph: number;
  locator: string;
  locator_type: "quote" | "label";
  draft_excerpt: string;
  status: "found" | "ambiguous" | "not_found" | "unavailable";
  candidates: Candidate[];
};

const nextLabel = (line: string) => /^(?:#|[^：:\n]{1,100}(?:(?<!\d)[：:]|[：:](?!\d{2}\b)))/u.test(line) || CAPTION.test(line);

// Similarity orders candidate passages only. Never infer support from a score.
function relevance(claim: string, minimum = 1) {
  const pairs = (s: string) => new Set(Array.from(
    s.toLowerCase().replace(/[\p{P}\s]/gu, "").matchAll(/(?=(..))/gu), m => m[1]!,
  ));
  const query = pairs(claim);
  return (text: string) => {
    const words = pairs(text);
    let overlap = 0;
    for (const word of words) if (query.has(word)) overlap++;
    return overlap < minimum ? 0 : 2 * overlap / (words.size + query.size);
  };
}

export const NON_EVIDENCE = /待(?:核实?|查|审)(?:的)?(?:稿件|草稿|说法|传言|引文)|(?:草稿|示例|说法|传言|引文).{0,16}(?:未经核实|尚未核验|未核实|已作废)|仅供(?:检索|索引|排版)|^(?:已作废|作废稿|废止版本|未经核实的(?:消息|说法|传闻))/u;

function selectSection(c: Candidate, lines: string[], claim: string): Candidate {
  const header = lines[c.line - 1]!.trim();
  if (!/^#{1,6}\s/u.test(header) || CAPTION.test(header.replace(/^#+\s+/u, ""))) {
    return NON_EVIDENCE.test(c.excerpt) ? {...c, review_only:"待核或作废文字不能单独作依据"} : c;
  }
  if (NON_EVIDENCE.test(header.replace(/^#+\s+/u,""))) return {...c, review_only:"引用标题标明内容待核或已作废"};
  const passages: Passage[] = [];
  const excluded: number[] = [];
  const score = relevance(claim);
  let partial = false;
  for (let i = c.line; i < lines.length;) {
    const text = lines[i]!.trim();
    if (!text) { i++; continue; }
    if (nextLabel(text) && !/^(?:待查草稿|待核草稿|作废稿)[：:]/u.test(text)) break;
    const start = i++;
    while (i < lines.length && lines[i]!.trim() && !nextLabel(lines[i]!.trim())) i++;
    const excerpt = lines.slice(start, i).join("\n");
    if (NON_EVIDENCE.test(excerpt)) { excluded.push(start + 1); continue; }
    if (excerpt.length <= 200) {
      passages.push({ line: start + 1, excerpt });
      continue;
    }
    // Keep the anchor and adjacent qualifications as whole sentences.
    const sentences = excerpt.split(/(?<=[。！？])/u);
    const scores = sentences.map(score);
    const best = scores.reduce((a, b, i) => b > scores[a]! ? i : a, 0);
    if (!scores[best] || sentences[best]!.length > 200) {
      partial = true;
      continue;
    }
    const limit = scores.some((v,i) => v && i !== best && sentences[i] !== sentences[best]) ? 600 : 200;
    let a = best, b = best + 1, size = sentences[best]!.length;
    while (a > 0 || b < sentences.length) {
      const width = b - a;
      if (b < sentences.length && size + sentences[b]!.length <= limit) size += sentences[b++]!.length;
      if (a > 0 && size + sentences[a - 1]!.length <= limit) size += sentences[--a]!.length;
      if (b - a === width) break;
    }
    partial ||= a > 0 || b < sentences.length;
    const line = start + sentences.slice(0, a).join("").split("\n").length;
    passages.push({line, excerpt:sentences.slice(a,b).join("")});
  }
  if (!excluded.length && !partial && !c.truncated &&
      (passages.length === 0 || (passages.length === 1 && c.excerpt.includes(passages[0]!.excerpt)))) return c;
  const ranked = passages.map(p => ({p, value:score(p.excerpt)})).sort((a,b) => b.value - a.value);
  if (excluded.length && !ranked[0]?.value) {
    return {...c, excluded_lines:excluded, review_only:"仅找到待核或作废文字，缺少可对应的正式依据"};
  }
  if (!ranked.length) return c.truncated ? c : {...c, review_only:"无法截取完整的相关句子，请人工核对"};
  const full = passages.map(p => p.excerpt).join("\n\n");
  if (!ranked[0]!.value) {
    const values = measures(full);
    const linked = full.length <= 200 && assertions(claim).some(part =>
      measures(part).some(q => relationFor(q,part,values,full)));
    if (!linked) return {...c, review_only:"所选段落与稿件缺少可对应的词组，需人工定位"};
  }
  let chosen = passages;
  if (full.length > 200) {
    // Definitions and ordering rules may share their vocabulary with the evidence,
    // but not the draft. Expand once from the strongest direct matches.
    const anchors = ranked.slice(0, 2).filter(x => x.value > 0);
    const related = relevance(anchors.map(x => x.p.excerpt).join("\n"), 2);
    const support = ranked.map(({p,value}) => ({p, value, link:related(p.excerpt)}))
      .filter(x => x.value || x.link)
      .sort((a,b) => b.value - a.value || b.link - a.link);
    chosen = [];
    let space = 600;
    for (const {p} of support) {
      if (p.excerpt.length > space) continue;
      chosen.push(p);
      space -= p.excerpt.length + 2;
    }
    chosen.sort((a,b) => a.line - b.line);
    partial ||= chosen.length < passages.length;
  }
  return {...chosen[0]!, passages:chosen, truncated:false, partial, excluded_lines:excluded};
}

function indexSource(source: string) {
  const index = new Map<string, Candidate[]>();
  const lines = source.split(/\r?\n/u);
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim().replace(/^#{1,6}\s+/u, "").replaceAll("**", "");
    const label = line.match(CAPTION)?.[0] ?? line.split(/[：:]/u, 1)[0]!.trim();
    if (!label || label.length > 100) continue;
    const key = labelKey(label);
    const matches = index.get(key) ?? [];
    if (matches.length >= 2) continue;
    const nextIndex = lines[i + 1]?.trim() ? i + 1 : i + 2;
    const standalone = !line.slice(label.length).replace(/^[：:]/u, "").trim();
    let excerpt = raw;
    // A wrapped paragraph may put a qualification on the next physical line.
    if (standalone) {
      for (let j = nextIndex; j < lines.length && excerpt.length <= 200; j++) {
        const next = lines[j]!.trim();
        if (!next || nextLabel(next)) break;
        excerpt = lines.slice(i, j + 1).join("\n");
        if (!/^#{1,6}\s/u.test(raw.trim())) break;
      }
    }
    matches.push({ line: i + 1, excerpt: excerpt.slice(0, 200), truncated: excerpt.length > 200 });
    index.set(key, matches);
  }
  return { index, lines };
}

// Explicit quotations match verbatim, including whitespace. Keep context for
// review, but only the quoted words can supply operands for this claim.
function quoteCandidates(lines: string[], quote: string) {
  const hits: Candidate[] = [];
  for (const [i, line] of lines.entries()) {
    for (let at = line.indexOf(quote); at >= 0; at = line.indexOf(quote, at + 1)) {
      const start = Math.max(0, Math.min(at - 10, line.length - 200));
      hits.push({ line: i + 1, excerpt: line.slice(start, start + 200), truncated: line.length > 200 });
      if (hits.length === 2) return hits;
    }
  }
  return hits;
}

// Restrict binding to explicit labels. Free-form names and pronouns require review.
const GROUP = /(?:[甲乙丙丁]|(?<![A-Za-z])[A-Z])\s*(?:设备|机器|机型|型号|门店|渠道|团队|节点|方案|组|班|区|店|站)|(?:设备|机器|机型|型号|门店|渠道|团队|节点|方案|组|班|区|店|站)\s*(?:[甲乙丙丁]|[A-Z](?![A-Za-z]))|(?:试验|实验|对照|干预|控制)组|[新旧]版(?:本)?/gu;

function subjects(text: string) {
  return (text.match(GROUP) ?? []).map(name => name.replace(/\s/gu, "")
    .replace(/^([甲乙丙丁A-Z])(.+)$/u, "$2$1").replace("试验组", "实验组").replace("版本", "版"));
}

function clauses(text: string) {
  return text.split(/[，。；！\n]|,(?!\d)/u);
}

function assertions(text: string) {
  return clauses(text).filter(part =>
    !/不能|无法|未必|不足以|不一定|没有|可能|是否|即使|假如|并非|不是|不代表|不意味着|不等于|[?？]|未知|不知道|未(?:测|记录|观察|提供|统计|评估|调查)|不在.{0,8}范围/u.test(part));
}

type NumberCheck = {
  paragraph: number;
  locator: string;
  value: string;
  status: "matched" | "calculated" | "review";
  calculation?: string;
  source_value?: string;
  reason?: "unresolved" | "different_result" | "truncated";
};

export function evidenceBody(candidate: Candidate) {
  if (candidate.passages) return candidate.passages.map(p => p.excerpt).join("\n\n");
  const excerpt = candidate.excerpt.trim().replace(/^#{1,6}\s+/u, "").replaceAll("**", "");
  return CAPTION.test(excerpt) ? excerpt.replace(CAPTION, "") :
    excerpt.match(/^[^\n：:]*(?:[：:]|\n)([\s\S]*)$/u)?.[1] ?? "";
}

function compareNumbers(parts: string[], evidence: Evidence, body: string, notes: string[]): NumberCheck[] {
  const { paragraph, locator, candidates } = evidence;
  let phase = "";
  const original = clauses(body).flatMap(part => {
    phase = phaseOf(part) || phase;
    const labels = subjects(part);
    return scalars(part).map(n => ({
      ...n, phase, subject: labels.length === 1 ? labels[0] : undefined,
    }));
  });
  const operands = measures(body);
  const multipleNumericPassages = (candidates[0]!.passages?.filter(p => scalars(p.excerpt).length).length ?? 0) > 1;
  const [a] = original;
  const checks: NumberCheck[] = [];
  const positions: number[] = [];
  const prefix = `第 ${paragraph} 段的“${locator}”`;
  let mismatch = "";
  let bound = 0;
  for (const [i, part] of parts.entries()) {
    const labels = subjects(part);
    const subject = labels.length === 1 ? labels[0] : undefined;
    for (const q of measures(part)) {
      const relation = relationFor(q, part, operands, body);
      const result = relation ?? calculationFor(q, part, original, body, parts[i - 1] ?? "");
      // Avoid turning everyday expressions containing 一 into numeric warnings.
      if (q.extra && !result && !original.some(n => !n.extra && sameAmount(n,q))) continue;
      const { raw } = q;
      const check: NumberCheck = { paragraph, locator, value: raw, status: "review" };
      checks.push(check);
      if (candidates[0]!.truncated) {
        check.reason = "truncated";
        continue;
      }
      if (!relation && multipleNumericPassages && result !== undefined) continue;
      if (result) {
        check.calculation = result.calculation;
        if (result.agrees) check.status = "calculated";
        else check.reason = "different_result";
      } else if (result === undefined) {
        const matches = original.filter(n => sameAmount(n, q));
        if (!matches.length) continue;
        check.status = "matched";
        if (matches[0]!.raw !== raw) check.source_value = matches[0]!.raw;
        if (matches.length !== 1) continue;
        const match = matches[0]!;
        positions.push(original.indexOf(match));
        const period = phaseOf(part);
        if (subject && match.subject || period && match.phase) bound++;
        if (subject && match.subject && subject !== match.subject) {
          mismatch = `${prefix}主体可能错配。原文“${match.raw}”对应${match.subject}，请核对稿中的${subject}。`;
        } else if (period && match.phase && period !== match.phase) {
          mismatch = `${prefix}时段可能错配。原文“${match.raw}”对应${match.phase}，请核对稿中的${period}。`;
        }
      }
    }
  }
  if (mismatch) notes.push(mismatch);
  else if (bound < 2 && original.length === 2 && positions.join() === "1,0") {
    notes.push(`${prefix}两个数值的顺序与原文相反，请核对主体和比较方向。`);
  }
  if (positions.length && original.length === 1) {
    const up = /上升|升至|增加|增长|提高|延长|上涨|增至/u;
    const down = /下降|降至|减少|下滑|降低|缩短|下跌|减至/u;
    if (up.test(body) !== down.test(body) && parts.some(part =>
      part.includes(a!.value) && (up.test(body) ? down : up).test(part))) {
      notes.push(`${prefix}数值相同，但变化方向可能相反，请核对指标。`);
    }
  }
  return checks;
}

// Restrict cross-clause warnings to an explicitly assigned role and an action
// found only on the other side of a permission or a division of responsibility.
function reassignedRole(parts: string[], rows: string[]) {
  if (rows.length < 2 || !rows.some(s => /只有|仅由|只允许|只能由|只负责|仅负责|只提供|只转交/u.test(s))) return;
  for (const part of parts) {
    const named = /(?:只有|由(?!于)|得找|要找|交给|方是)([\p{Script=Han}A-Za-z]{2,16})/u.exec(part)?.[1];
    if (!named) continue;
    let actor = named;
    while (actor.length >= 2 && !rows.some(row => row.includes(actor))) actor = actor.slice(0, -1);
    actor = actor.replace(/(?:有权|能够|可以|能|可|才)$/u, "");
    if (actor.length < 2) continue;
    const own = rows.filter(row => row.includes(actor));
    const other = rows.filter(row => !row.includes(actor));
    if (!other.length) continue;
    const exclusive = other.some(row => /只有|仅由|只允许|只能由/u.test(row));
    if (exclusive && part.includes("只有") && !own.some(row => row.includes("只有" + actor))) return actor;
    if (!exclusive && !own.some(row => row.includes(actor + "只") || row.includes(actor + "仅"))) continue;
    const rest = part.replace(actor, " ");
    for (const match of rest.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {
      const phrase = match[1]!;
      if (!own.some(row => row.includes(phrase)) && other.some(row => row.includes(phrase))) return actor;
    }
  }
}

function reviewConditions(parts: string[], excerpt: string, prefix: string, notes: string[]) {
  const universal = /所有|全体|全部|任何|每天|永久|全校|每个|无条件|不限/gu;
  const expanded = (word: string) => !excerpt.includes(word) &&
    !(/^(?:全部|所有)$/u.test(word) && /全部|所有/u.test(excerpt)) &&
    !(word === "每个" && /每[条件位台张种次部]/u.test(excerpt));
  const knownAlternative = (part: string) => {
    const premise = /(\p{Script=Han}{3})(?:也能|也可)/u.exec(part)?.[1];
    return premise && (excerpt.includes(premise + "也能") || excerpt.includes(premise + "也可"));
  };
  if (parts.some(part => part.match(universal)?.some(expanded)) ||
      (/(?:仅限|只有|仅对|仅在|且|同时满足|其余.{0,8}不|均不)/u.test(excerpt) &&
       parts.some(s => /同样可以|也能|也可|也会|无需|不必|只要/u.test(s) && !excerpt.includes(s.trim()) && !knownAlternative(s) &&
          !(s.includes("且") && excerpt.includes(s.trim().replace(/^只要/u, ""))))) ||
      (/(?:都要|必须|均须|一律)/u.test(excerpt) && parts.some(s => /免[交做除]|不用|无需|不必/u.test(s)))) {
    notes.push(`${prefix}可能扩大了适用范围或省略必要条件，请核对样本和限制。`);
  }
  const bound = /(?:超过|高于|大于|低于|小于)\s*(\d+(?:\.\d+)?)/u.exec(excerpt)?.[1];
  if (bound && parts.some(s => /(?:刚满|达到|满|等于)\s*(\d+(?:\.\d+)?)/u.exec(s)?.[1] === bound) &&
      parts.some(s => /就会|就能|就可以|即(?:可|触发)/u.test(s))) {
    notes.push(`${prefix}条件边界可能变化，请核对刚好等于 ${bound} 时是否满足要求。`);
  }
  const later = /[一二两三四五六七八九十百半\d]+\s*个?(?:小时|天|日|周|月|年)(?:之|以)?后|次日|隔天|长期|持续(?:了|到)?[一二两三四五六七八九十半\d]+/gu;
  const windows = new Set(excerpt.match(later));
  // Require a unique time span and a verbatim event from a different sentence.
  for (const match of excerpt.matchAll(later)) {
    const delay = match[0];
    if (!delay.endsWith("后") || excerpt.indexOf(delay) !== excerpt.lastIndexOf(delay)) continue;
    const before = excerpt.slice(0, match.index);
    const current = before.split(/[。；\n]/u).at(-1)!;
    const anchor = parts.some(s => {
      const at = s.indexOf(delay);
      const event = s.slice(0, at).match(/(\p{Script=Han}{4})$/u)?.[1];
      return at >= 4 && event && !current.includes(event) && before.includes(event);
    });
    if (anchor) {
      notes.push(`${prefix}“${delay}”的起算事件可能有误，请核对前后顺序。`);
      break;
    }
  }
  if (/(?:当天|当日|即时|当场|即刻|未做随访)/u.test(excerpt) &&
      parts.some(s => s.match(later)?.some(t => !windows.has(t)))) {
    notes.push(`${prefix}可能延长了观察时间，请核对是否有后续测量。`);
  }
  if (/(?:只|仅)[^，。；\n]{0,18}(?<!前)后|(?:没有|未|缺少)[^，。；\n]{0,18}(?:前|基线)/u.test(excerpt) &&
      parts.some(s => /前(?:后|[和及与、到][^，。]{0,10}后)/u.test(s) && !excerpt.includes(s.trim()))) {
    notes.push(`${prefix}请核对是否同时记录前后数据，缺少基线时不能作前后对照。`);
  }
  const clock = /[零一二两三四五六七八九十\d]{1,3}点(?:半)?|\d{1,2}:\d{2}/u;
  const rows = clauses(excerpt);
  const readings = rows.filter(row => clock.test(row) && /快照|采集|取自|读数|截至/u.test(row));
  const time = readings.length === 1 && readings[0]!.match(clock)?.[0];
  const otherEvents = rows.flatMap(row => {
    const event = /(\p{Script=Han}{3,6})时(?:不再?更新|只展示|发送|发布|生成)/u.exec(row)?.[1];
    return event ? [event.slice(-4)] : [];
  });
  if ((time && parts.some(s => /取自|反映|快照|读数|截至/u.test(s) && clock.test(s) && !s.includes(time))) ||
      parts.some(s => /统计|写入|采集|记录|有多少|截至/u.test(s) && !/不再?更新|只展示/u.test(s) &&
        otherEvents.some(event => s.includes(event)) && !excerpt.includes(s.trim()))) {
    notes.push(`${prefix}读数时点可能有误，请区分采集和发布的时间。`);
  }
}

const CAUSAL = /导致|带动|促成|带来|足以证明|(?:就能|可以|足以)(?:证明|断定|确定)|(?:就|会|能|必然|一定|直接)让|使(?!用|命)|引起|造成|(?:一定|必定|必然|就能|会)(?:多|增|减|提高|降低)/u;

function reviewStrength(parts: string[], excerpt: string, prefix: string, notes: string[]) {
  const claims = parts.filter(s => !/尚未|还未|未经|待(?:确认|实测|核实)|能否|[不未](?:能|可|得|允许|实测|确认)|推测|预计|预测/u.test(s));
  const forecast = /预测|推算|估算|测算|模拟/u.test(excerpt);
  const pending = /(?:尚未|未曾|还未|未经|没有).{0,8}(?:安装|投运|实测|实施|试用|上线|部署|采集|验证)|规划中|才提交.{0,6}审/u.test(excerpt);
  if (forecast && pending &&
      claims.some(s => /实测|现场测|实际(?:上)?(?:已|减|省|增|升|降|提高|达)|现场.{0,6}已|已(?:经)?(?:实现|节省|省下)/u.test(s))) {
    notes.push(`${prefix}给出的是推算，稿中可能写成了实测结果，请核对是否已实施和测量。`);
  }
  if (/(?:分不清|无法区分|尚不能分辨).{0,12}(?:贡献|影响|作用)/u.test(excerpt) &&
      claims.some(s => /.+让.+/u.test(s) && !CAUSAL.test(s))) {
    notes.push(`${prefix}原文未区分各因素的贡献，请核对单独归因的因果依据。`);
  }
  if (claims.some(s => /已(?:经)?(?:能)?(?:确认|证实|确定|查明)|可以确认|足以确认/u.test(s))) {
    if (/(?:初步|猜测|推测|疑似|怀疑)/u.test(excerpt) && /尚未|未经|未做|未[核查检拆]|没有核/u.test(excerpt)) {
      notes.push(`${prefix}原文仍有未经核实的推测，请核对稿中确认结论的依据。`);
    } else if (/(?:同时|一起)/u.test(excerpt) && /(?:没有|未).{0,8}(?:单独|只调|分别|分开)/u.test(excerpt) &&
               claims.some(s => /单独|仅|本身|单靠|全靠/u.test(s))) {
      notes.push(`${prefix}多个因素同时变化，单一因素的因果结论需要单独对照。`);
    }
  }
  for (const part of claims) {
    const permission = /([\p{Script=Han}]{2,12})(?:可以|有权|允许)([\p{Script=Han}]{2,12})/u.exec(part);
    if (!permission) continue;
    const [, actor, action] = permission;
    for (const sentence of excerpt.split(/[。！？；\n：:]/u)) {
      if (!sentence.trim().startsWith(actor!)) continue;
      const rest = sentence.trim().slice(actor!.length);
      const ban = /^(?:可以[^，,]+[，,]但)?(?:禁止|不得|不允许|不可(?:以)?)(\p{Script=Han}{2,12})/u.exec(rest)?.[1];
      if (ban && ban === action) {
        notes.push(`${prefix}原文对“${actor}”有“${ban}”的限制，请核对是否允许执行。`);
        return;
      }
    }
  }
}

function reviewClaim(parts: string[], excerpt: string, prefix: string, notes: string[]) {
  if (parts.some(part => CAUSAL.test(part) && !excerpt.includes(part.trim()))) {
    notes.push(`${prefix}含因果或确定性表述，请核对原文是否能排除其他解释。`);
  }
  for (const match of excerpt.matchAll(/(?:未|没有)(?:统计|测量|记录|调查|追踪)([\p{Script=Han}]{2,12})(?=[，。；\n]|$)/gu)) {
    const missing = match[1]!;
    if (parts.some(part => part.includes(missing) && quantities(part).length)) {
      notes.push(`${prefix}原文未记录“${missing}”，请核对稿中数字实际描述的指标。`);
    }
  }
  reviewConditions(parts, excerpt, prefix, notes);
  reviewStrength(parts, excerpt, prefix, notes);
  const role = reassignedRole(parts, clauses(excerpt));
  if (role) notes.push(`${prefix}请核对执行主体。原文是否把这项职责交给“${role}”？`);
  const names = subjects(excerpt);
  if (names.length && parts.some(part => !quantities(part).length && subjects(part).some(name => !names.includes(name)))) {
    notes.push(`${prefix}出现原摘录没有的主体，请核对组别或对象。`);
  }
  if ((/中位数/u.test(excerpt) && parts.some(s => /均值|平均/u.test(s))) ||
      (/均值|平均/u.test(excerpt) && parts.some(s => /中位数|总量/u.test(s)))) {
    notes.push(`${prefix}统计口径可能变化，请区分均值、中位数和总量。`);
  }
}

export function checkExplanation(text: string, task: ExplanationTask, source?: string) {
  const hasAnswer = Boolean(text.trim());
  let locatorDetected = task === "source" ? false : undefined;
  const notes: string[] = [];
  const evidence: Evidence[] = [];
  const number_checks: NumberCheck[] = [];
  const sourceProvided = task === "source" && Boolean(source?.trim());
  if (!hasAnswer) notes.push("缺少回答正文。");
  if (task === "source" && hasAnswer) {
    const { index, lines } = indexSource(source ?? "");
    const paragraphs = text.trim().split(/\r?\n(?:\s*\n|(?=[ \t]*(?:[-*+]|\d+\.)[ \t]))/u);
    for (const [i, paragraph] of paragraphs.entries()) {
      if (/^#{1,6} [^\n]+$/u.test(paragraph)) continue;
      const markers = [...paragraph.matchAll(MARKER)];
      const prefix = `第 ${i + 1} 段`;
      if (!markers.length && !LOCATOR.test(paragraph)) {
        if (!sourceProvided && /请.{0,8}(?:提供|补充|发来|贴出).{0,8}(?:材料|原文)/u.test(paragraph)) continue;
        notes.push(`${prefix}未识别到出处。若本段报告结果或限制，请在对应陈述旁附原文位置。`);
        continue;
      }
      locatorDetected = true;
      if (!markers.length && sourceProvided) notes.push(`${prefix}的出处格式暂不支持自动定位，请查阅原文。`);
      let start = 0;
      for (const marker of markers) {
        let claim = paragraph.slice(start, marker.index).replace(/[（(]\s*$/u, "");
        start = marker.index + marker[0].length;
        if (markers.length === 1 && !claim.trim()) claim = paragraph.slice(start);
        claim = claim.replace(/^[）)。，；、\s]+/u, "").trim();
        const draft_excerpt = claim.length > 160 ? claim.slice(0, 159) + "…" : claim;
        const quote = marker.groups?.quote;
        const titles = quote ? [quote] : [...marker[0].matchAll(/[“「《]([^“”「」《》]+)[”」》]/gu)].map(m => m[1]!);
        for (const locator of titles.length ? titles : [marker[0]]) {
          let candidates = quote ? quoteCandidates(lines, quote) : index.get(labelKey(locator)) ?? [];
          const status = !sourceProvided ? "unavailable" : !candidates.length ? "not_found" :
            candidates.length > 1 ? "ambiguous" : "found";
          if (status === "found") {
            const c = candidates[0]!;
            if (!quote) candidates = [selectSection(c, lines, draft_excerpt)];
            else if (NON_EVIDENCE.test(lines[c.line - 1]!)) candidates = [{...c, review_only:"引文所在行含待核或作废文字"}];
          }
          const entry = { paragraph: i + 1, locator, draft_excerpt, locator_type: quote ? "quote" : "label", status, candidates } satisfies Evidence;
          evidence.push(entry);
          const where = `${prefix}的“${locator}”`;
          if (status === "not_found") notes.push(quote ? `${where}未在材料中逐字找到，请核对引文。` :
            `${where}未找到对应标题或行首标记，请查阅原页。`);
          if (status === "ambiguous") notes.push(`${where}有多个候选，请核对具体位置。`);
          if (status !== "found" || titles.length > 1) continue;
          if (candidates[0]!.review_only) {
            notes.push(`${where}${candidates[0]!.review_only}，请核对原文。`);
            continue;
          }
          const parts = assertions(claim);
          const body = quote ? quote.replace(NUMBERED, "") : evidenceBody(candidates[0]!);
          reviewClaim(parts, body, where, notes);
          for (const check of compareNumbers(parts, entry, body, notes)) {
            number_checks.push(check);
            if (check.status !== "review") continue;
            check.reason ??= "unresolved";
            if (check.reason === "different_result") notes.push(`${where}计算结果不符（${check.calculation}），请核对输入和单位。`);
            else if (check.reason === "truncated") notes.push(`${where}摘录被截断，未比对“${check.value}”，请查完整原文。`);
            else notes.push(`${where}未直接匹配“${check.value}”，也无法自动复算。请核对数字、单位或计算依据。`);
          }
        }
      }
      if (sourceProvided && markers.length && paragraph.slice(0, markers[0]!.index).replace(/[（(\s]/gu, "")) {
        const tail = paragraph.slice(start);
        if (assertions(tail).some(part => CAUSAL.test(part))) {
          notes.push(`${prefix}最后一处出处之后还有因果或承诺性表述，请单独核对依据。`);
        }
      }
    }
  }
  const summary = [
    hasAnswer ? "已收到回答正文。" : "回答正文为空。",
    ...(task === "source" ? [
      sourceProvided ? "已提供原文。" : "缺少原文，无法比对出处。",
      locatorDetected ? "识别到出处标记。" : "未识别到出处标记。",
    ] : []),
    "事实与推论待复核。读者理解尚未测试。",
  ].join("");
  const review = [
    summary, ...notes,
    ...evidence.flatMap(e => e.candidates.length ? [
      `第 ${e.paragraph} 段 · ${e.locator}${e.draft_excerpt ? " · 稿中「" + e.draft_excerpt + "」" : ""}`,
      ...e.candidates.flatMap(c => [
        ...(c.partial ? ["以下为本节节选，未覆盖的内容仍需核对。"] : []),
        ...(c.excluded_lines?.length ? [`第 ${c.excluded_lines.join("、")} 行起含待核或作废文字，未用作依据。`] : []),
        ...(c.passages ?? [c]).map(p => `原文第 ${p.line} 行起「${p.excerpt}」`),
      ]),
    ] : []),
    ...(sourceProvided && evidence.length && !number_checks.length ? ["未比对数字。"] : []),
    ...number_checks.filter(n => n.status !== "review").map(n =>
      `第 ${n.paragraph} 段 · ${n.locator} · ${n.calculation ? "计算 " + n.calculation : "摘录中有 " + (n.source_value ?? n.value)}`),
  ].join("\n");
  return {
    task, summary, review, evidence, number_checks,
    answer_present: hasAnswer,
    source_provided: sourceProvided,
    claim_support: "not_assessed" as const,
    reader_understanding: "not_tested" as const,
    // Compatibility: verdict and process exit code only indicate draft presence.
    verdict: hasAnswer ? "PASS" as const : "FAIL" as const,
    verdict_scope: "mechanical_only" as const,
    locator_detected: locatorDetected,
    notes,
  };
}
