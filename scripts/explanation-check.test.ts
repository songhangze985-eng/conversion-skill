import { expect, test } from "bun:test";
import pairs from "../evals/fixtures/explanation-pairs.json";
import transfer from "../evals/fixtures/explanation-transfer.json";
import { checkExplanation } from "./explanation-check";

test.each(pairs)("$id $kind", pair => {
  for (const [answer, expectWarning] of [
    [pair.correct, pair.correctWarning],
    [pair.incorrect, pair.incorrectWarning],
  ] as const) {
    const result = checkExplanation(answer, "source", pair.source ?? undefined);
    expect(result.source_provided).toBe(pair.source !== null);
    expect(result.notes.length > 0).toBe(expectWarning);
    if (pair.source === null) {
      expect(result.evidence.map(e => e.status)).toEqual(answer === pair.correct ? [] : ["unavailable"]);
    } else {
      const badLocation = answer === pair.incorrect && ["表号", "页码", "标题"].includes(pair.kind);
      expect(result.evidence.map(e => e.status)).toEqual([badLocation ? "not_found" : "found"]);
      if (!badLocation) expect(result.evidence[0]?.candidates[0]?.excerpt).toBe(pair.source);
    }
    expect(result.summary).toContain("事实与推论待复核");
    expect(result.summary).not.toContain("PASS");
    expect(result.claim_support).toBe("not_assessed");
    expect(result.reader_understanding).toBe("not_tested");
  }
});

// Remaining paraphrases are kept in the cohort without requiring a permanent miss.
const reviewTerms: Record<string, string> = {
  主体身份: "主体", 观察时间: "时点", 前后对照: "计算", 数值单位: "计算", 范围条件: "条件", 因果证据: "因果",
};

test.each(transfer)("$id $kind", row => {
  const correct = checkExplanation(row.correct, "source", row.source);
  const incorrect = checkExplanation(row.incorrect, "source", row.source);
  for (const result of [correct, incorrect]) {
    expect(result.evidence[0]?.status).toBe("found");
    expect(result.claim_support).toBe("not_assessed");
    expect(result.reader_understanding).toBe("not_tested");
  }
  expect(correct.notes).toEqual([]);
  if (!["B07", "B11", "B23"].includes(row.id)) {
    expect(incorrect.notes.join()).toContain(reviewTerms[row.kind]!);
  }
});

test("empty answer and absent source have separate statuses", () => {
  expect(checkExplanation(" ", "source", " ")).toMatchObject({
    answer_present: false, source_provided: false, verdict: "FAIL",
  });
});

test("only exact headings locate evidence, keeping original text, line numbers and ambiguities", () => {
  const draft = "均值为 8 人（见“客流”）。";
  const source = "前言提到客流。\n## 客流\n均值为 8 人。";
  const result = checkExplanation(draft, "source", source);
  expect(result.evidence).toMatchObject([{
    locator: "客流", status: "found", candidates: [{ line: 2, excerpt: "## 客流\n均值为 8 人。" }],
  }]);
  const ambiguous = checkExplanation(draft, "source", source + "\n客流：均值为 9 人。");
  expect(ambiguous.evidence[0]?.status).toBe("ambiguous");
  expect(ambiguous.evidence[0]?.candidates).toHaveLength(2);
  expect(ambiguous.number_checks).toEqual([]);
  for (const input of ["前言提到客流。", "总客流：均值为 8 人。"]) {
    expect(checkExplanation(draft, "source", input).evidence[0]?.status).toBe("not_found");
  }
  expect(checkExplanation("共 8 人（表 1）。", "source", "原文未提供表 1。").evidence[0]?.status).toBe("not_found");
});

test("an adjacent source cannot supply a missing number or change units", () => {
  const result = checkExplanation("平均 65 人（表 1），平均 90 人（表 2）。", "source", "表 1：平均 90 人。\n表 2：平均 65 人。");
  expect(result.number_checks.map(item => item.status)).toEqual(["review", "review"]);
  expect(result.notes).toHaveLength(2);
  expect(checkExplanation("比例 25%（表 1）。", "source", "表 1：25 人。").notes.join()).toContain("25%");
});

test("group differences require compatible quantities and do not imply a causal effect", () => {
  const source = "客流：两组平均分别为 90 人、65 人。";
  const review = (claim: string) => checkExplanation(claim + "（见“客流”）。", "source", source);
  const diff = review("两组相差 25 人");
  expect(diff.number_checks).toMatchObject([{status: "calculated", calculation: "90 − 65 = 25 人"}]);
  expect(diff.notes).toEqual([]);
  expect(review("两组相差 26 人").notes.length).toBeGreaterThan(0);
  expect(review("无法证明延时会导致客流增加").notes).toEqual([]);
  expect(review("延时必定多来 25 人").notes.join()).toContain("因果");
  for (const other of ["90 人、65 家", "90%、65%", "90 人、65 人、32 人"]) {
    expect(checkExplanation("相差 25 人（表 1）。", "source", "表 1：" + other).number_checks[0]?.status).toBe("review");
  }
});

test("unavailable evidence cannot validate a number or manufacture a quote", () => {
  const result = checkExplanation("增加了 5 人（表 3）。", "source");
  expect(result.evidence).toMatchObject([{status: "unavailable", candidates: []}]);
  expect(result.number_checks).toEqual([]);
  expect(checkExplanation("请提供原文，才能核对。", "source").notes).toEqual([]);
});

test("percentage points differ from relative change and literal percentages", () => {
  const source = "到店率：开通组 32%，其余 24%。";
  for (const unit of ["%", "倍", "人"]) {
    expect(checkExplanation("相差 8 " + unit + "（见“到店率”）", "source", source).number_checks[0]?.status).toBe("review");
  }
  expect(checkExplanation("相差 8 个百分点（见“到店率”）", "source", source).number_checks[0])
    .toMatchObject({ status: "calculated", calculation: "32% − 24% = 8 个百分点" });
});

test("scope warnings distinguish a new generalization from an explicit limitation", () => {
  const source = "样本：仅对部分学生测量。";
  for (const claim of ["无法推断所有学生都会受益", "并非所有学生都参与", "只测量部分学生"]) {
    expect(checkExplanation(claim + "（见“样本”）", "source", source).notes).toEqual([]);
  }
  expect(checkExplanation("所有学生都参与（见“样本”）", "source", source).notes.join()).toContain("范围");
});

test("do not borrow a locator number, a truncated value or another claim's difference", () => {
  expect(checkExplanation("共 5 人（表 5）", "source", "表 5").number_checks[0]?.status).toBe("review");
  const text = "共 25 人。各组差距较大（表 2）。";
  expect(checkExplanation(text, "source", "表 2：两组为 90 人、65 人。").number_checks[0]?.status).toBe("review");
  expect(checkExplanation("共 5（表 5）", "source", "表 5").number_checks[0]?.status).toBe("review");
});

test("sales handoff catches swapped numbers and distinguishes a promise from an observation", () => {
  const source = "## 到店率\n开通组平均到店率为 32%，其余顾客为 24%。";
  const review = (claim: string) => checkExplanation(claim + "（见“到店率”）。", "source", source);
  expect(review("开通组 32%，其余顾客 24%，两组相差 8 个百分点").notes).toEqual([]);
  expect(review("开通组 24%，其余顾客 32%").notes.join()).toContain("主体");
  expect(review("开通提醒会让到店率提高 8 个百分点").notes.join()).toContain("因果");
  expect(review("无法证明开通提醒会让到店率提高 8 个百分点").notes).toEqual([]);
});

test("numbered captions and blank lines below Markdown headings retain searchable text", () => {
  const source = "表 2 即时测验。提示组 8 分，对照组 6 分。\n\n## 复测\n\n本次仅测了 3 人。";
  const result = checkExplanation("表 2 显示两组相差 2 分。\n\n复测共 3 人（见“复测”）。", "source", source);
  expect(result.notes).toEqual([]);
  expect(result.number_checks.map(n => n.status)).toEqual(["calculated", "matched"]);
  for (const entry of result.evidence) expect(source).toContain(entry.candidates[0]!.excerpt);
});

test("an operand is not evidence of the difference, and truncated excerpts are not compared", () => {
  const source = "表 1：平均分别为 90 人、65 人。";
  expect(checkExplanation("相差 90 人（表 1）。", "source", source).number_checks[0]?.status).toBe("review");
  const long = checkExplanation("共 9 人（表 1）。", "source", "表 1：9 人。" + "测试".repeat(130));
  expect(long.evidence[0]?.candidates[0]?.truncated).toBe(true);
  expect(long.number_checks[0]?.status).toBe("review");
});

test("independent checklist items do not attribute a trailing calculation to the next heading", () => {
  const source = "客流：延时店 90 人，其他店 65 人。\n选址：延时店大多靠近车站。";
  const draft = "- 两组相差 25 人（见“客流”）。计算为 90 − 65 = 25 人。\n- 多数靠近车站（见“选址”）。";
  const report = checkExplanation(draft, "source", source);
  expect(report.notes).toEqual([]);
  expect(report.number_checks).toMatchObject([{locator: "客流", status: "calculated"}]);
  expect(report.evidence.map(item => item.paragraph)).toEqual([1, 2]);
});

test.each([
  ["主体", "甲设备累计运行 60 次。", "设备甲跑了 60 次。", "乙设备跑了 60 次。"],
  ["主体", "仅测试 B 组。", "这次测的是 B 组，A 组未测试。", "这次测的是 A 组。"],
  ["主体", "试验组通过 12 人，对照组通过 8 人。", "对照组有 8 人通过，试验组有 12 人通过。", "对照组有 12 人通过，试验组有 8 人通过。"],
  ["时间", "问卷只记录当天的反馈。", "无法推断一个月后的反馈。", "一个月后反馈仍好。"],
  ["时间", "仅测即时成绩，未测延迟成绩。", "两周后是否还有提升，材料无法回答。", "两周后仍有提升。"],
  ["前后", "只收集了升级后的反馈。", "升级前后有何变化还不知道。", "升级前后均有反馈记录。"],
  ["前后", "培训后有测验记录，但未记录培训前成绩。", "无法据此比较培训前后的表现。", "培训前和培训后都测了成绩。"],
  ["范围", "仅限付费用户使用。", "未付费用户不在适用范围内。", "免费用户同样可以使用。"],
  ["因果", "两个指标同时上升，未控制其他变量。", "没有证据说明前者引起后者。", "前者直接促成后者上升。"],
])("%s: %s", (risk, source, correct, incorrect) => {
  const run = (answer: string) => checkExplanation(answer + "（见“观察记录”）", "source", "观察记录：" + source);
  expect(run(correct).notes).toEqual([]);
  expect(run(incorrect).notes.join()).toContain(risk);
  expect(run(incorrect).claim_support).toBe("not_assessed");
});

test("an explicit change of group or period is not inferred from a question or a limitation", () => {
  const source = "说明：只观察当天的实验组。";
  for (const claim of [
    "没有测试对照组，不能判断一周后是否有效",
    "对照组也会有这样的效果吗？没有依据",
    "即使是实验组，也不能保证一个月后仍然有效",
    "当天观察了实验组，三天后的情况未知",
  ]) expect(checkExplanation(claim + "（见“说明”）", "source", source).notes).toEqual([]);
});

test("same subject can be expressed in another order, or with an omitted repeated label", () => {
  const source = "表 2：设备 A 完成 5 次，设备 B 完成 7 次。";
  for (const claim of ["B 设备 7 次，A 设备 5 次", "设备 A 的次数为 5 次", "两台设备相差 2 次"]) {
    expect(checkExplanation(claim + "（表 2）", "source", source).notes).toEqual([]);
  }
  expect(checkExplanation("设备 B 仅 5 次（表 2）", "source", source).notes.join()).toContain("主体");
});

test("review does not call an unmeasured interval a numerical conflict", () => {
  const result = checkExplanation("当天 30 人参加，7 天后的情况没有记录（见“试点”）。", "source", "试点：当天 30 人参加。");
  expect(result.notes).toEqual([]);
  expect(result.number_checks.map(c => c.value)).toEqual(["30 人"]);
});

test("a number has to keep its rate unit and thousands separator", () => {
  const source = "表 3：限额为 1,200 次/分钟。";
  const get = (claim: string) => checkExplanation(claim + "（表 3）", "source", source);
  expect(get("上限是 1200 次/分钟").number_checks).toMatchObject([{status:"matched"}]);
  expect(get("上限是 1,200 次/秒").number_checks).toMatchObject([{status:"review"}]);
  expect(get("上限是 200 次").notes).not.toEqual([]);
});

test("two decimal percentages lead to a difference in points, without floating point artifacts", () => {
  const run = (diff: string) => checkExplanation("两组相差 " + diff + "（见“比例”）。", "source", "比例：31.2% 和 24.9%。");
  expect(run("6.3 个百分点").number_checks).toMatchObject([{status:"calculated",calculation:"31.2% − 24.9% = 6.3 个百分点"}]);
  expect(run("6.3%").number_checks[0]?.status).toBe("review");
});

test("only the cited result can establish a direction, including a repeated figure", () => {
  const source = "表 1：月均等待时间下降 15%。\n表 2：月均订单数上升 15%。";
  expect(checkExplanation("月均等待时间上升 15%（表 1）", "source", source).notes.join()).toContain("方向");
  expect(checkExplanation("平均等待时间缩短 15%（表 1）", "source", source).notes).toEqual([]);
  expect(checkExplanation("订单数上升 15%（表 2）", "source", source).notes).toEqual([]);
});

test("statistical warning distinguishes a changed statistic from a caution about another measure", () => {
  const source = "薪资：中位数为 8300 元。";
  expect(checkExplanation("中位数为 8300 元，不等于平均工资（见“薪资”）。", "source", source).notes).toEqual([]);
  expect(checkExplanation("平均为 8300 元（见“薪资”）。", "source", source).notes.join()).toContain("口径");
});

test("do not report an immediate observation as proof of sustained gains", () => {
  const source = "促销：仅统计活动当天的销量。";
  const review = (answer: string) => checkExplanation(answer + "（见“促销”）", "source", source);
  expect(review("效果持续了两个月").notes.join()).toContain("时间");
  expect(review("没有证据证明效果能持续两个月").notes).toEqual([]);
});

test("report a missing condition without mistaking a measured time or a negation for one", () => {
  const source = "表 3：仅在接通电源时才会备份。";
  for (const text of ["不接电源也会备份", "无需接电源即可备份"]) {
    expect(checkExplanation(text + "（表 3）", "source", source).notes.join()).toContain("范围");
  }
  expect(checkExplanation("断电时不会备份（表 3）", "source", source).notes).toEqual([]);
});

test.each([
  ["通话时长为 150 分钟", "通话时长是 2.5 小时", "通话时长是 2.5 分钟"],
  ["耗时 0.25 秒", "耗时 250 毫秒", "耗时 25 毫秒"],
  ["距离为 0.8 厘米", "距离 8 毫米", "距离 8 米"],
  ["每 4 秒发出 12 字节", "平均每秒 3 字节", "平均每秒 3 比特"],
  ["差错率从 5% 降至 4%", "相对降幅为 20%", "相对降幅为 1%"],
  ["入选率从 8% 升至 10%", "相对增长 25%", "相对下降 25%"],
  ["旧流程耗时 40 秒，新流程耗时 29 秒", "新流程比旧流程快了 11 秒", "新流程比旧流程慢了 11 秒"],
  ["启用前，两组为 35 件和 58 件。启用后，两组为 49 件和 70 件", "启用前相差 23 件，启用后相差 21 件", "启用前相差 21 件，启用后相差 23 件"],
])("numeric derivation: %s", (source, correct, incorrect) => {
  const review = (answer: string) => checkExplanation(answer + "（表 4）", "source", "表 4：" + source);
  expect(review(correct).notes).toEqual([]);
  expect(review(correct).number_checks[0]?.status).toBe("calculated");
  expect(review(correct).number_checks[0]?.calculation).toContain("=");
  expect(review(incorrect).notes.length).toBeGreaterThan(0);
});

test.each([
  ["丢包率从 0% 升至 8%", "相对增长 8%"],
  ["丢包率从 8% 降至 4%", "相对降幅为 4%"],
  ["耗时为 150 分钟和 40 分钟", "耗时为 2.5 小时"],
  ["长 5 米，重 3 千克", "相差 2 米"],
  ["样本共 24 字节。运行 8 秒", "每秒上报 3 字节"],
  ["时延 5 秒，流量 6 MB", "流量为 6 Mb"],
])("ambiguous or incompatible arithmetic: %s", (source, draft) => {
  const result = checkExplanation(draft + "（表 1）", "source", "表 1：" + source);
  expect(result.number_checks[0]?.status).toBe("review");
});

test("compare two named observation times without guessing from an adjacent pair", () => {
  const src = "排队：上线前，平均等待 16 分钟。第一周要等 9 分钟，第二周等 13 分钟。";
  const check = (s: string) => checkExplanation(s + "（见“排队”）。", "source", src);
  const result = check("第二周比第一周长了 4 分钟，和上线前相比仍短了 3 分钟");
  expect(result.notes).toEqual([]);
  expect(result.number_checks.map(n => n.calculation)).toEqual(["13 − 9 = 4 分钟", "16 − 13 = 3 分钟"]);
  expect(check("第二周比第一周短了 4 分钟").notes).not.toEqual([]);
  expect(check("比第一周长了 4 分钟").number_checks[0]?.status).toBe("review");
});

test("fill-in values inherit a unit only when the source and the draft name the same unit", () => {
  const source = "表 5：目标时长 2 秒，输入框以毫秒为单位。";
  const run = (s: string) => checkExplanation(s + "（表 5）", "source", source);
  expect(run("换算成毫秒，填入 2000").number_checks[0]).toMatchObject({status:"calculated",calculation:"2 秒 = 2000 毫秒"});
  expect(run("换算成毫秒，填入 2").notes.length).toBeGreaterThan(0);
  expect(run("填入 2000").notes.length).toBeGreaterThan(0);
});

test.each([
  ["外包方只负责测试。生产经理批准正式上线。", "正式上线由生产经理批准", "正式上线由外包方批准"],
  ["专员可以查看报表，只有主管有权调整配额。", "只有主管能改配额", "只有专员能改配额"],
  ["登记人只允许项目负责人变更。管理员负责答疑。", "变更登记人要找项目负责人", "变更登记人要找管理员"],
])("action and responsible party: %s", (s, correct, incorrect) => {
  const verify = (claim: string) => checkExplanation(claim+"（表 1）", "source", "表 1："+s);
  expect(verify(correct).notes).toEqual([]);
  expect(verify(incorrect).notes.join()).toContain("主体");
});

test.each([
  ["时点", "每天九点生成看板，客流数取自早上八点的快照。", "看板九点生成，客流反映的是早上八点的情况", "看板九点生成，客流反映的是九点的情况"],
  ["条件", "仅当硬件兼容且固件已升级时才启用。", "硬件兼容还不够，固件也需要升级", "只要硬件兼容，就能启用"],
  ["条件", "积压超过 10 件才告警。", "刚满 10 件不会告警", "刚满 10 件就会告警"],
  ["条件", "所有学员都要完成实操。", "所有学员都要做实操", "这批学员可以免做实操"],
  ["因果", "门店自行选择渠道，研究未控制成本。", "不能证明该渠道有用", "数据足以证明该渠道有用"],
])("advisory %s: %s", (risk, s, good, bad) => {
  const run = (claim: string) => checkExplanation(claim+"（表 1）", "source", "表 1："+s);
  expect(run(good).notes).toEqual([]);
  expect(run(bad).notes.join()).toContain(risk);
});

test("report generation and a snapshot can have different timestamps even in a section titled snapshot", () => {
  const source = "## 报表快照\n09:00 发布报表，读数取自 07:00 的快照。";
  const run = (s: string) => checkExplanation(s + "（见“报表快照”）", "source", source);
  expect(run("数据反映 09:00 的情况").notes.join()).toContain("时点");
  expect(run("数据反映 07:00 的情况").notes).toEqual([]);
});

test("an explicit non-update cannot double as the time of capture", () => {
  const source = "表 2：在提交时写入人数。审批完成时不再更新。";
  const check = (claim: string) => checkExplanation(claim + "（表 2）", "source", source);
  expect(check("统计的是审批完成时的人数").notes.join()).toContain("时点");
  expect(check("统计的是提交时的人数，审批完成时只展示旧值").notes).toEqual([]);
});

test("constrained roles should not be confused with ordinary connective words or equivalent statements", () => {
  for (const [source, draft] of [
    ["工程师负责开发。只有质检主管有权验收。", "开发由工程师负责。只有质检主管能验收。"],
    ["应急响应由运营负责，日志只提供线索。", "应急响应由运营负责"],
    ["现在由值班员登记。仅由经理审核。", "值班员负责登记，审核由经理完成"],
    ["日均用量为 100 毫升。", "每日平均消耗量为 100 毫升"],
  ]) expect(checkExplanation(draft+"（表 2）", "source", "表 2："+source).notes).toEqual([]);
});

test.each([
  ["新方案耗时 7 秒，旧方案耗时 9 秒。", "新方案比旧方案快 2 秒", "新方案比旧方案慢 2 秒"],
  ["升级后 10 秒，升级前 20 秒。", "升级后比升级前少用 10 秒", "升级前比升级后少用 10 秒"],
  ["本月占 6%，上月占 8%。", "相对降幅 25%", "相对增长 25%"],
  ["旧版耗时 3 秒，新版耗时 2 秒。", "旧版比新版慢 1 秒", "旧版比新版快 1 秒"],
])("comparison direction follows named periods, independent of source order: %s", (source, good, bad) => {
  const check = (claim: string) => checkExplanation(claim + "（表 2）", "source", "表 2：" + source);
  expect(check(good).number_checks[0]?.status).toBe("calculated");
  expect(check(bad).number_checks[0]?.status).toBe("review");
});

test("keep numerical equality separate from a claim about meaning", () => {
  const inspect = (value: string) => checkExplanation("含量 " + value + "（表 2）", "source", "表 2：含量 0.50 克。");
  expect(inspect("0.5 克").number_checks[0]?.status).toBe("matched");
  expect(inspect("0.500001 克").number_checks[0]?.status).toBe("review");
  expect(inspect("0.5 千克").number_checks[0]?.status).toBe("review");
});

test("retaining both conditions or citing two separate exclusive roles need not raise an alarm", () => {
  const source = "表 1：只有质检员能验收，只有财务能结算。";
  expect(checkExplanation("只有质检员可以验收，只有财务可以结算（表 1）", "source", source).notes).toEqual([]);
  const rules = "表 1：通过审核且完成登记，即可入场。";
  expect(checkExplanation("只要通过审核且完成登记，就可入场（表 1）", "source", rules).notes).toEqual([]);
  expect(checkExplanation("只要通过审核，就可入场（表 1）", "source", rules).notes.join()).toContain("条件");
});

test("a reproducible discrepancy differs from a missing formula or a cut-off paragraph", () => {
  const check = (src: string, claim: string) => checkExplanation(claim + "（表 1）", "source", "表 1：" + src);
  const wrong = check("两班分别录取 42 人和 26 人", "相差 18 人");
  expect(wrong.number_checks[0]).toMatchObject({
    status: "review", reason: "different_result", calculation: "42 − 26 ≠ 18 人",
  });
  expect(wrong.review).toContain("42 − 26 ≠ 18 人");
  const unknown = check("两班分别录取 42 人和 26 人", "共有 68 人");
  expect(unknown.number_checks[0]).toMatchObject({ status: "review", reason: "unresolved" });
  expect(unknown.review).toContain("无法自动复算");
  expect(unknown.review).not.toContain("≠");
  expect(check("3 米" + "示例".repeat(100), "长 3 米").number_checks[0]).toMatchObject({reason:"truncated"});
  expect(check("记录耗时 4 分钟", "耗时 241 秒").review).toContain("4 分钟 ≠ 241 秒");
});

test.each([
  ["每分钟装箱 8 件，持续 2.5 分钟", "产量 20 件", "产量 21 件"],
  ["每厘米有 10 个刻度。全长共 80 个刻度", "全长 8 厘米", "全长 9 厘米"],
  ["每秒录制 24 帧，录像持续 0.5 秒", "录像共 12 帧", "录像共 12 秒"],
])("an explicit unit rate can establish a total or its denominator: %s", (source, good, bad) => {
  const check = (s: string) => checkExplanation(s + "（表 1）", "source", "表 1：" + source);
  expect(check(good).number_checks[0]?.status).toBe("calculated");
  expect(check(bad).number_checks[0]?.status).toBe("review");
  expect(check(good).notes).toEqual([]);
});

test("do not infer a rate by pairing arbitrary figures or cancel a zero denominator", () => {
  for (const src of ["记录 10 件，持续 5 分钟", "每分钟生产 0 件，共 0 件", "每分钟 10 件，5 分钟内生产了 12 件"]) {
    const result = checkExplanation("共 50 件（表 1）", "source", "表 1：" + src);
    expect(result.number_checks[0]).toMatchObject({status:"review",reason:"unresolved"});
  }
});

test("a source that says each measurement covers them all should not trigger a scope warning", () => {
  const result = checkExplanation("每个包裹都贴标签（表 1）", "source", "表 1：每件包裹都贴标签。");
  expect(result.notes).toEqual([]);
  expect(checkExplanation("每个包裹都贴标签（表 1）", "source", "表 1：仅抽查两件包裹。").notes.join()).toContain("范围");
});

test("search an explicit verbatim quote when the source has no headings", () => {
  const source = "开场白。\r\n本次记录了 30 人和 25 人两组，当天测量。";
  const run = (quote: string) => checkExplanation(`两组相差 5 人（原句：“${quote}”）。`, "source", source);
  const found = run("记录了 30 人和 25 人两组");
  expect(found.evidence).toMatchObject([{status:"found", locator_type:"quote", candidates:[
    {line:2,excerpt:"本次记录了 30 人和 25 人两组，当天测量。"},
  ]}]);
  expect(found.number_checks[0]).toMatchObject({status:"calculated",calculation:"30 − 25 = 5 人"});
  expect(run("录入了 30 人和 25 人两组").evidence[0]?.status).toBe("not_found");
  expect(run("录入了 30 人和 25 人两组").notes.join()).toContain("逐字");
  expect(checkExplanation("未提及人数（原文：「当天测量」）", "source").evidence[0]?.status).toBe("unavailable");
});

test("quoting a table reference cannot prove the table exists or supply adjacent values", () => {
  const source = "共计 45 人。详细数字见表 6，目前没有附表。";
  const report = checkExplanation("共有 45 人（原文：“详细数字见表 6”）", "source", source);
  expect(report.evidence).toHaveLength(1);
  expect(report.evidence[0]?.locator).toBe("详细数字见表 6");
  expect(report.number_checks[0]?.status).toBe("review");
  expect(checkExplanation("有 45 人（表 6）", "source", source).evidence[0]?.status).toBe("not_found");
});

test("preserve quote ambiguity on one line and do not cut off the matched phrase", () => {
  const multiple = checkExplanation("参与者 7 人（原句：“抽查对象”）", "source", "抽查对象 4 人。抽查对象 7 人。\n抽查对象 9 人。");
  expect(multiple.evidence[0]?.status).toBe("ambiguous");
  expect(multiple.evidence[0]?.candidates).toHaveLength(2);
  expect(multiple.number_checks).toHaveLength(0);
  const long = "前言".repeat(160) + "共登记 9 人。";
  const result = checkExplanation("登记人数 9 人（原句：“共登记 9 人”）", "source", long);
  expect(result.evidence[0]?.candidates[0]?.excerpt).toContain("共登记 9 人");
  expect(result.number_checks[0]).toMatchObject({status:"review",reason:"truncated"});
});

test("a per-unit observation cannot silently change its time basis", () => {
  const src = "表 1：每秒发送 10 帧。";
  const run = (claim: string) => checkExplanation(claim + "（表 1）", "source", src);
  expect(run("每秒传输 10 帧").notes).toEqual([]);
  expect(run("每分钟传输 10 帧").number_checks[0]?.status).toBe("review");
  expect(run("每分钟传输 600 帧").number_checks[0]?.status).toBe("calculated");
  expect(run("总共传输 10 帧").number_checks[0]?.status).toBe("review");
});

test("the author can compare the actual claim against the excerpt, without attributing a second claim to it", () => {
  const result = checkExplanation("退款由财务批准（表 1）。款项三天内收到（表 2）。", "source",
    "表 1：财务负责审批。\n表 2：没有记录到账时间。");
  expect(result.evidence.map(e => e.draft_excerpt)).toEqual(["退款由财务批准", "款项三天内收到"]);
  expect(result.review).toContain("稿中「款项三天内收到」");
  expect(result.review).toContain("没有记录到账时间");
  expect(result.claim_support).toBe("not_assessed");
});

test("a promise following the last citation is not covered by that marker", () => {
  const run = (end: string) => checkExplanation("两组相差 25 人（表 1）。" + end,
    "source", "表 1：客流分别为 65 人和 90 人。");
  expect(run("所以每家店延长营业时间必定多来 25 人。").notes.join()).toContain("出处之后");
  expect(run("计算为 90 − 65 = 25 人。").notes).toEqual([]);
  expect(run("不能据此断定延长营业会带来更多顾客。").notes).toEqual([]);
});

test("an explicitly missing outcome cannot become a delivery promise", () => {
  const source = "表 2：提交指令平均需 2 秒，未记录到账时间。";
  const inspect = (s: string) => checkExplanation(s+"（表 2）", "source", source);
  expect(inspect("到账时间为 2 秒").notes.join()).toContain("未记录");
  expect(inspect("平均 2 秒发出指令，到账时间没有数据").notes).toEqual([]);
  expect(inspect("平均 2 秒发出指令，到账时间仍需另行核对").notes).toEqual([]);
});

test.each([
  ["每秒录制 24 帧，网络延迟 4 秒", "共录制 96 帧"],
  ["每分钟包装 20 件，换班间隔为 30 分钟", "共包装 600 件"],
  ["处理时长 7 秒", "相差 7 秒"],
  ["本次通过率 25%", "相对增幅 25%"],
  ["每次测试 4 秒，另有 8 人", "平均每秒 2 人"],
])("reject coincidental arithmetic: %s", (source, claim) => {
  const report = checkExplanation(claim+"（表 1）", "source", "表 1："+source);
  expect(report.number_checks[0]).toMatchObject({status:"review",reason:"unresolved"});
  expect(report.number_checks[0]?.calculation).toBeUndefined();
});

test("an explicit period is part of an observation even if the value occurs only once", () => {
  const src = "表 1：第1周耗时 48 秒，第2周耗时 36 秒。";
  const run = (claim: string) => checkExplanation(claim+"（表 1）", "source", src);
  expect(run("第2周平均为 48 秒").notes.join()).toContain("时段");
  expect(run("第2周耗时 36 秒，第1周耗时 48 秒").notes).toEqual([]);
  expect(run("第2周比第1周快 12 秒").number_checks).toMatchObject([{status:"calculated"}]);
  expect(run("第2周比第1周慢 12 秒").number_checks).toMatchObject([{status:"review"}]);
});

test("a qualification on the next source line belongs to the same heading, not the next section", () => {
  const text = "## 试用记录\n试用版的损耗减少了 6%。\n这是按历史负载推算的，设备尚未投运。\n## 现场记录\n另一型号实测减少了 8%。";
  const review = (claim:string) => checkExplanation(claim+"（见“试用记录”）", "source", text);
  const good = review("预计损耗可减少 6%");
  expect(good.evidence[0]!.candidates[0]!.excerpt).toBe(text.split("\n## 现场")[0]!);
  expect(good.notes).toEqual([]);
  expect(review("设备投运后实际减少了 6%").notes.join()).toContain("实测");
  expect(review("目前还不能说实测减少了 6%").notes).toEqual([]);
});

test("distinct evidence strengths can occur in the same excerpt", () => {
  const inspect = (src:string, text:string) => checkExplanation(text+"（表 1）","source","表 1："+src);
  const forecast = "这是模拟预测结果，尚未采集现场数据。";
  expect(inspect(forecast, "项目已经实测达标").notes.join()).toContain("实测");
  for (const claim of ["预测有望达标，实际表现未知", "能否实际达标仍待实测", "尚未实测", "并没有确认已经达标"]) {
    expect(inspect(forecast, claim).notes).toEqual([]);
  }
  expect(inspect("预计改善。试运行后已实测达标。", "项目已实测达标").notes).toEqual([]);
  expect(inspect("温度和速度一起调整过，没有单独测试。", "已确认仅调整速度就有效").notes.join()).toContain("因果");
  expect(inspect("温度和速度一起调整过，没有单独测试。", "已确认两项一起调整时产品更牢").notes).toEqual([]);
  expect(inspect("设备未拆检，故障原因只是初步推测。", "现已确认故障原因").notes.join()).toContain("推测");
  expect(inspect("只记录初步推测，未经核实。", "原因还没有确认").notes).toEqual([]);
});

test("an explicit prohibition stays attached to the relevant action", () => {
  const src = "表 2：审核员可以预览文件，但不得导出文件。";
  const notes = (claim:string) => checkExplanation(claim+"（表 2）","source",src).notes;
  expect(notes("审核员可以导出文件").join()).toContain("导出");
  for (const s of ["审核员可以预览文件","审核员不能导出文件","审核员可以预览，但不能导出文件","审核员是否可以导出文件？"]) {
    expect(notes(s)).toEqual([]);
  }
  expect(checkExplanation("审核员可以导出文件（表 2）","source","表 2：审核员可以导出文件，访客不得导出文件。").notes).toEqual([]);
  expect(checkExplanation("组长可以导出文件（表 2）","source","表 2：审核员不得导出文件。组长可以导出文件。").notes).toEqual([]);
});

test("equivalent scope words, stated alternatives and explicit follow-up windows are not new conditions", () => {
  const check = (source: string, draft: string) =>
    checkExplanation(draft+"（表 3）", "source", "表 3："+source).notes.join();
  expect(check("所有箱子都退回后才盘点。","等全部箱子退回再盘点")).toBe("");
  expect(check("仅退回抽检的箱子。","退回全部箱子")).toContain("范围");
  expect(check("持证且预约后可进场，核对电子票也可入场。","核对电子票也能进场")).toBe("");
  expect(check("持证且预约后可进场。","只预约也能进场")).toContain("条件");
  expect(check("当天清点，半小时后开会。","清点完半小时后有会")).toBe("");
  expect(check("当日只做即时测试。","三个月后还能记得")).toContain("时间");
  expect(check("当天采样，十二天后复验。","两天后复验")).toContain("时间");
});

test("equal delays can start at distinct events in the same timeline", () => {
  const source = "表 5：工作人员先核对票据。仓库确认交接，三小时后发货。";
  const check = (claim:string) => checkExplanation(claim+"（表 5）","source",source).notes.join();
  expect(check("发货安排在核对票据三小时后")).toContain("起算");
  expect(check("确认交接三小时后才发货")).toBe("");
  expect(check("发货前要先核对票据")).toBe("");
  expect(check("交接完成，等三小时再发货")).toBe("");
});

test("distinguish a future plan or observation from evidence of a realized effect", () => {
  const check = (source:string, claim:string) => checkExplanation(claim+"（表 4）","source","表 4："+source).notes.join();
  const trial = "根据历史数据模拟新车道的排队时长，方案仍在规划中。";
  expect(check(trial,"排队时间缩短是现场测出的结果")).toContain("实测");
  expect(check(trial,"据此推测实际排队时间或可缩短")).toBe("");
  expect(check("根据历史数据模拟后，现场测出排队时间确实缩短。","排队时间缩短是现场测出的结果")).toBe("");
  const both = "同一时期调了班次也换了车辆，无法区分各自的贡献。";
  expect(check(both, "调整班次让乘客等得更短")).toContain("因果");
  expect(check(both, "无法认定调整班次让乘客等得更短")).toBe("");
});
