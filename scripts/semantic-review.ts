import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { evidenceBody, NON_EVIDENCE, type checkExplanation } from "./explanation-check";

type Report = ReturnType<typeof checkExplanation>;
type Pair = { source: string; claim: string };
type Finding = {
  paragraph: number;
  scope: "citation" | "whole_text";
  locator?: string;
  status: "conflict" | "unsupported" | "no_flag" | "uncertain" | "skipped";
  focus?: string;
  quote?: string;
  reason?: string;
};

export function runLocalModel(model: string, pairs: Pair[]): string[] {
  const folder = resolve(model);
  if (!existsSync(join(folder, "config.json"))) throw new Error("--semantic-model 需要本地 MLX 模型目录。");
  const proc = spawnSync("python3", [join(import.meta.dir, "semantic_review.py"), folder], {
    input: JSON.stringify(pairs), encoding: "utf8", timeout: 300_000,
  });
  if (proc.status !== 0) {
    throw new Error("本地语义复核未完成。" + (proc.error?.message || proc.stderr.trim().split("\n").at(-1) || "请检查 Python 和 mlx-lm 环境。"));
  }
  return JSON.parse(proc.stdout);
}

// Only trusted labels and a verbatim substring of this item's evidence may enter the report.
function interpret(value: string, source: string): Pick<Finding, "status" | "focus" | "quote"> {
  const [label, topic, span] = value.trim().split(/\s*[|｜]\s*/u);
  if (label === "一致" && !topic) return { status: "no_flag" };
  if ((label !== "冲突" && label !== "缺证") || /[\r\n]/u.test(value.trim())) return { status: "uncertain" };
  const focus = topic && ["主体", "时间", "比较", "条件", "数字", "因果", "证据"].includes(topic) ? topic : undefined;
  const quote = span && span.length >= 2 && source.includes(span) ? span : undefined;
  return { status: label === "冲突" ? "conflict" : "unsupported", focus, quote };
}

export function reviewSemantics(base: Report, draft: string, source: string, infer: (items: Pair[]) => string[]) {
  const findings: Finding[] = [];
  const pending: { item: Finding; input: Pair }[] = [];
  for (const e of base.evidence) {
    const item: Finding = { paragraph: e.paragraph, scope: "citation", locator: e.locator, status: "skipped" };
    findings.push(item);
    const c = e.candidates[0];
    if (e.status !== "found" || !c) item.reason = "出处未唯一定位";
    else if (c.review_only) item.reason = c.review_only;
    else if (e.locator_type === "label" && !evidenceBody(c).replace(/^[：:\s]+/u,"")) item.reason = "只找到标题，没有正文";
    else if (!e.draft_excerpt || e.draft_excerpt.endsWith("…") || c.truncated) item.reason = "稿件或摘录不完整";
    else if (base.evidence.some(other => other !== e && other.paragraph === e.paragraph && other.draft_excerpt === e.draft_excerpt)) {
      item.reason = "合引多处，请分开核对";
    } else {
      pending.push({ item, input: { source: e.locator_type === "quote" ? e.locator : c.passages ? evidenceBody(c) : c.excerpt, claim: e.draft_excerpt } });
    }
  }
  if (!findings.length) {
    const item: Finding = { paragraph: 1, scope: "whole_text", status: "skipped" };
    findings.push(item);
    if (!base.source_provided || !base.answer_present || base.locator_detected) item.reason = "材料不全或无法解析出处";
    else if (source.length > 1000 || draft.length > 500) item.reason = "无出处的长稿请分段附上依据";
    else if (NON_EVIDENCE.test(source)) item.reason = "原文含待核或作废文字，请标出正式依据";
    else pending.push({ item, input: { source, claim: draft } });
  }
  if (pending.length) {
    const answers = infer(pending.map(p => p.input));
    if (!Array.isArray(answers) || answers.length !== pending.length || answers.some(s => typeof s !== "string")) {
      throw new Error("本地语义复核返回的条目不完整。");
    }
    pending.forEach(({item, input}, i) => Object.assign(item, interpret(answers[i]!, input.source)));
  }
  const notes = [...base.notes];
  const lines = [`本地语义复核检查了 ${pending.length} 项，未提示的内容仍需核实。`];
  for (const item of findings) {
    const where = item.scope === "whole_text" ? "全文" : `第 ${item.paragraph} 段“${item.locator}”`;
    if (item.status === "skipped") lines.push(`${where}跳过，${item.reason}。`);
    if (item.status === "uncertain") lines.push(`${where}模型判断不明确或多次核对有分歧，请人工复核。`);
    if (item.status === "conflict" || item.status === "unsupported") {
      const issue = item.status === "conflict" ? "可能与原文冲突" : "可能超出原文依据";
      const note = `${where}${issue}，请核对${item.focus ?? "原意"}${item.quote ? "。原文片段「" + item.quote + "」" : "。"}`;
      notes.push(note);
      lines.push(note);
    }
  }
  return { ...base, notes, semantic_review: findings, review: [base.review, ...lines].join("\n") };
}
