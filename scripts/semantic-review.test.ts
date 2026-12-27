import { expect, test } from "bun:test";
import { checkExplanation } from "./explanation-check";
import { join } from "node:path";
import { reviewSemantics, runLocalModel } from "./semantic-review";

const source = "## 隧道记录\n控制器采样，传感器只转发结果。\n## 备注\n总部负责签收。";
const draft = "传感器采样（见“隧道记录”）。";

test("local review sees the relevant passage without labels from another section", () => {
  const base = checkExplanation(draft, "source", source);
  const result = reviewSemantics(base, draft, source, pairs => {
    expect(pairs).toEqual([{source:"## 隧道记录\n控制器采样，传感器只转发结果。", claim:"传感器采样"}]);
    return ["冲突｜主体｜控制器采样"];
  });
  expect(result.semantic_review).toMatchObject([{status:"conflict", focus:"主体", quote:"控制器采样", paragraph:1}]);
  expect(result.notes.join()).toContain("主体");
  expect(result.review).toContain("控制器采样");
  expect(result.claim_support).toBe("not_assessed");
  expect(result.reader_understanding).toBe("not_tested");
  expect(result.verdict).toBe("PASS");
  expect(result.review).not.toContain("PASS");
  expect(base.notes).toEqual([]);
});

test("generated quotations, invented labels or extra verdicts are never presented as facts", () => {
  const base = checkExplanation(draft, "source", source);
  for (const raw of ["冲突｜主体｜自创证据", "缺证｜自创证据｜总部负责签收。", "已核实", "一致\n冲突｜主体｜控制器采样", ""]) {
    const r = reviewSemantics(base, draft, source, () => [raw]);
    expect(r.review).not.toMatch(/自创证据|已核实|总部负责签收/);
    expect(r.semantic_review[0]?.quote).toBeUndefined();
    expect(r.semantic_review[0]?.status).not.toBe("no_flag");
    expect(r.claim_support).toBe("not_assessed");
  }
  expect(() => reviewSemantics(base, draft, source, () => [])).toThrow();
});

test("do not pass ambiguous, missing, truncated or jointly attributed evidence to the model", () => {
  const cases = [
    [draft, ""], [draft, "另一段"], [draft, "## 隧道记录\n## 备注\n随附资料。"], [draft, source + "\n" + source], [draft, "## 隧道记录\n" + "长".repeat(240)],
    ["长".repeat(190) + draft, source], ["传感器采样（见“隧道记录”“备注”）。",source],
  ] as const;
  for (const [d, s] of cases) {
    const r = reviewSemantics(checkExplanation(d,"source",s),d,s,() => { throw new Error("unexpected inference"); });
    expect(r.semantic_review.every(x => x.status === "skipped")).toBe(true);
    expect(r.review).toContain("跳过");
  }
});

test("a quoted fragment cannot borrow text from the same line, and a model cannot clear a number warning", () => {
  const s = "年终盘点共 30 人。秋季盘点共 60 人。";
  const d = "年终盘点有 60 人（原句：“年终盘点共 30 人”）。";
  const base = checkExplanation(d,"source",s);
  const r = reviewSemantics(base,d,s,items => {
    expect(items[0]?.source).toBe("年终盘点共 30 人");
    return ["一致"];
  });
  expect(r.semantic_review[0]?.status).toBe("no_flag");
  expect(r.notes).toEqual(base.notes);
  expect(r.notes.length).toBeGreaterThan(0);
  expect(r.review).not.toContain("已核验");
});

test("a short draft without a marker gets a whole-text comparison but no fabricated citation", () => {
  const d = "系统会直接把钱打到卡里。";
  const s = "系统只发指令，到账时间未知。";
  const r = reviewSemantics(checkExplanation(d,"source",s), d, s, items => {
    expect(items).toEqual([{source:s, claim:d}]);
    return ["缺证｜证据｜系统只发指令"];
  });
  expect(r.semantic_review[0]).toMatchObject({status:"unsupported",scope:"whole_text"});
  expect(r.evidence).toHaveLength(0);
  expect(r.review).toContain("全文");
  expect(r.notes.join()).toContain("未识别到出处");
});

test("model use must be explicit, local, and restricted to source checks", () => {
  for (const name of ["check-output", "pipeline"]) {
    const script = join(import.meta.dir, name + ".ts");
    const source = join(import.meta.dir, "../evals/fixtures/ok-three-col.md");
    for (const args of [["x","--semantic-model","m"],["x","--semantic-model"],["x","--explain","concept","--semantic-model","m"]]) {
      const child = Bun.spawnSync([process.execPath,script,...args]);
      expect(child.exitCode).not.toBe(0);
      expect(child.stderr.toString()).toContain("--semantic-model");
    }
    const pair = name === "check-output" ? [source,"--source",source] : ["-f",source,"--verify",source];
    const result = Bun.spawnSync([process.execPath,script,...pair,"--explain","source","--json"]);
    expect(result.exitCode).toBe(0);
    const doc = JSON.parse(result.stdout.toString());
    expect((doc.verification ?? doc).claim_support).toBe("not_assessed");
  }
  expect(() => runLocalModel("https://example.invalid/model", [{source,claim:draft}])).toThrow("本地");
});

function inspectSection(source: string, claim: string) {
  const draft = claim + "（见“交割”）。";
  const base = checkExplanation(draft, "source", source);
  let seen = "";
  const report = reviewSemantics(base, draft, source, items => {
    seen = items[0]!.source;
    return ["一致"];
  });
  return { seen, report };
}

test("capture a later restriction without crossing a section, table or page", () => {
  for (const boundary of ["### 外借", "表 3 余量", "第 7 页", "其他项目：新批次"]) {
    const {seen, report} = inspectSection("## 交割\n货物已搬入暂存区。\n\n质检通过后才能放行。\n" + boundary + "\n可立即放行。","货物可立即放行");
    expect(seen).toContain("搬入暂存区");
    expect(seen).toContain("质检通过后");
    expect(seen).not.toContain("可立即放行");
    expect(report.review).toContain("第 4 行");
  }
});

test("rank each claim separately and retain nonadjacent, verbatim passages", () => {
  const pad = "本周的栏目统一改用较宽的行距。".repeat(8);
  const s = ["## 交割", "寄件前先打印面单。", pad, "退回包裹需要验封。", pad, "验封后方可退押金。"].join("\n\n");
  const d = "寄件前先打印面单（见“交割”）。\n\n退回包裹验封后方可退押金（见“交割”）。";
  const b = checkExplanation(d,"source",s);
  const v = reviewSemantics(b,d,s,items => {
    expect(items[0]!.source).toContain("打印面单");
    expect(items[1]!.source).not.toContain("打印面单");
    expect(items[1]!.source).toContain("退回包裹需要验封。");
    expect(items[1]!.source).toContain("验封后方可退押金。");
    expect(items[1]!.source).not.toContain(pad);
    return ["一致","一致"];
  });
  expect(v.review).toContain("第 7 行");
  expect(v.review).toContain("第 11 行");
  expect(v.review).toContain("节选");
});

test("a long paragraph uses complete sentences, never an orphan number or the next section", () => {
  const {seen,report} = inspectSection("## 交割\n"+"该说明另附存档材料。".repeat(30)+"出库时须核对封签。发现破损则拒收。\n# 其他\n允许破损。","出库时须核对封签");
  expect(seen).toContain("出库时须核对封签。发现破损则拒收。");
  expect(seen).not.toContain("允许破损");
  expect(seen.length).toBeLessThanOrEqual(200);
  expect(report.review).toContain("节选");
});

test("unverified search snippets cannot supply a number or a model verdict", () => {
  const s = "## 交割\n待核草稿写着“满 30 天可退”，仅供检索。\n\n附件调整了版面。";
  const {seen, report} = inspectSection(s,"满 30 天可退");
  expect(seen).toBe("");
  expect(report.semantic_review[0]?.status).toBe("skipped");
  expect(report.notes.join()).toContain("待核");
  expect(report.number_checks).toHaveLength(0);
  const valid = inspectSection(s+"\n\n正式记录表明满 15 天可退。","满 30 天可退");
  expect(valid.seen).not.toContain("30 天");
  expect(valid.seen).toContain("15 天");
  expect(valid.report.number_checks[0]?.status).toBe("review");
});

test("a disputed status remains reportable, but independent passages never supply a joint calculation", () => {
  const result = inspectSection("## 交割\n检验员发现外箱变形，原因尚未核实。","外箱变形的原因还不清楚");
  expect(result.seen).toContain("原因尚未核实");
  const separate = inspectSection("## 交割\n东门入场 40 人。\n\n西楼会议室可容纳 30 人。","两处相差 10 人");
  expect(separate.report.number_checks[0]?.status).toBe("review");
});

test("a subsequent heading mentioning a draft is still a hard boundary", () => {
  const {seen} = inspectSection("## 交割\n柜台统一收件。\n\n## 待核草稿\n柜台签发证明。","柜台签发证明");
  expect(seen).toContain("统一收件");
  expect(seen).not.toContain("签发证明");
});

test("an exact quotation from an unverified example cannot validate itself", () => {
  const source = "待核草稿写道“现场可退全款”，仅供检索。";
  for (const d of ["现场可退全款（原句：“现场可退全款”）。","现场可退全款。"]) {
    const r = reviewSemantics(checkExplanation(d,"source",source),d,source,()=>{throw new Error("unexpected inference")});
    expect(r.semantic_review[0]?.status).toBe("skipped");
    expect(r.review).toContain("待核");
  }
});

test("an unrelated section with several paragraphs still needs an evidence anchor", () => {
  const {seen,report} = inspectSection("## 交割\n封面使用蓝色。\n\n插图放到附录。","取消订单可退运费");
  expect(seen).toBe("");
  expect(report.review).toContain("人工");
});

test("an unmatched oversized passage must not reduce the evidence to a neighbouring introduction", () => {
  const {seen,report} = inspectSection("## 交割\n这是说明书。\n\n"+"长".repeat(205)+"满十天退款","满十天退款");
  expect(seen).toBe("");
  expect(report.review).toContain("跳过");
});

test("a later outcome can depend on the first and middle steps in the same section", () => {
  const order = "归档程序优先读取原件库，读完才切到交换库。两库原有的文件都不删除，所有操作只影响新生成的目录。";
  const rule = "合并中碰到两个相同编号，只记录先读取的文件和它的文件名。后来到达的记录不改目录里同一编号的内容。";
  const input = "原件库里编号 310 的文件名是春游，交换库里同一编号的文件名是植树。这两个文件都能正常读取，没有其他同号记录。";
  const pad = "办公区展板上的背景照片由设计组挑选，展板放在会客室供来访人员浏览，离场的时候可以向前台索取纪念明信片。";
  const {seen,report} = inspectSection(["## 交割",order,pad,rule,input,"## 历史","旧版优先读交换库。"].join("\n\n"),
    "合并目录里编号 310 的文件名是春游");
  expect(seen).toContain(order);
  expect(seen).toContain(rule);
  expect(seen).toContain(input);
  expect(seen).not.toContain("旧版");
  expect(report.evidence[0]?.candidates[0]?.passages?.map(p => p.line)).toEqual([3,7,9]);
});

test("a matching late exception and a heading do not admit the rejected version", () => {
  const src = "## 交割\n批次按到达时间办理。\n\n已作废的旧稿提出凭票免检。\n\n检验开始后到达的批次另行登记。\n\n另行登记的批次由专人检验。\n\n# 注释\n免检。";
  const {seen} = inspectSection(src,"迟到的批次仍需检验");
  expect(seen).not.toContain("免检");
  expect(seen).toContain("另行登记的批次由专人检验。");
});

test("related passages stay bounded and preserve exact lines in the original order", () => {
  const paras = Array.from({length:60}, (_,i) => "包装完成后由柜台登记货号，交付时核对第"+(i+1)+"批。");
  paras[20] = "包装完成时如果拿到绿色回执，还要保留电子存根。";
  paras[51] = "收到绿色回执且电子存根已经归档，再核销出库记录。";
  const src = "## 交割\n"+paras.join("\n\n");
  const {seen,report}=inspectSection(src,"绿色回执还需要电子存根才能核销出库记录");
  expect(seen.length).toBeLessThanOrEqual(600);
  expect(seen.indexOf(paras[20]!)).toBeGreaterThanOrEqual(0);
  expect(seen.indexOf(paras[51]!)).toBeGreaterThan(seen.indexOf(paras[20]!));
  const c = report.evidence[0]!.candidates[0]!;
  expect(c.partial).toBe(true);
  for (const p of c.passages!) expect(src.split("\n")[p.line-1]).toBe(p.excerpt);
});

test("keep separated prerequisites inside one long paragraph with multiple anchors", () => {
  const first="起算日按完成核销的日期算，提交记录的日期不算。";
  const last="这次核销在四月九日完成，提交记录是四月七日。";
  const pad="每年由办事大厅的值班人员汇总各个窗口的资料，存档后按照地区装订成册。".repeat(7);
  const {seen}=inspectSection("## 交割\n"+first+pad+last+"\n## 补充\n起算日另行通知。","这次起算日为四月九日");
  expect(seen).toContain(first);
  expect(seen).toContain(last);
  expect(seen).not.toContain("另行通知");
});
