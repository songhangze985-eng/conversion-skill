import { expect, test } from "bun:test";
import { checkExplanation } from "./explanation-check";

function review(source: string, claim: string) {
  return checkExplanation(claim + "（见“测算”）", "source", "## 测算\n" + source);
}

test.each([
  ["摄像机每秒录制二十四帧。\n\n本段共九十帧。", "片段持续三点七五秒", "片段持续三点八秒"],
  ["本段共 150 帧。\n\n原片每秒 25 帧。", "原片时长 6 秒", "原片时长 150 秒"],
  ["每分钟装配二十件，持续 90 秒。", "一共装配三十件", "一共装配 29 件"],
  ["传送带每秒移送 0.25 米，持续两分钟。", "总长 30 米", "总长 31 米"],
  ["每袋最多装八枚，现有二十五枚，余下的另装一袋。", "至少需要四袋", "至少需要三袋"],
  ["每组最多 6 人，每组使用一台。共 19 人，全部需要分组。", "分组至少要 4 台", "分组至少要 3 台"],
  ["每件占用 1.5 升，可用空间为 10 升，物品须整件放入。", "最多能放 6 件", "最多能放 7 件"],
  ["共二百四十人，其中六十人报名。", "报名人数占百分之二十五", "报名人数占百分之三十五"],
  ["本次共收到 160 件，其中 40 件合格。", "合格率为 25%", "合格率为 40%"],
  ["放映从 13:15 到 14:05。", "放映时长为五十分钟", "放映时长为 90 分钟"],
  ["排练从上午九点半到十一点。", "共用了九十分钟", "共用了六十分钟"],
  ["录音于 09:40 开始，持续 45 分钟。", "录音 10:25 结束", "录音 10:15 结束"],
])("a unique relation can verify a derived quantity: %s", (source, good, bad) => {
  const ok = review(source, good);
  const wrong = review(source, bad);
  expect(ok.number_checks.some(n => n.status === "calculated")).toBe(true);
  expect(ok.notes).toEqual([]);
  expect(wrong.number_checks.some(n => n.reason === "different_result" && n.calculation?.includes("≠"))).toBe(true);
  expect(wrong.notes.join()).toContain("计算结果不符");
});

test.each([
  ["甲机每秒最多采样 30 次。乙机共采样 90 次。", "乙机用时 3 秒"],
  ["甲组每秒记录 10 帧。\n\n乙组共记录 100 帧。", "乙组持续 10 秒"],
  ["每秒记录二十帧和三十帧两档，合计一百帧。", "这次持续 5 秒"],
  ["每秒记录 0 帧，总计 0 帧。", "持续 3 秒"],
  ["每袋最多装 8 枚，共 20 枚。", "实际装了 3 袋"],
  ["每袋最多装 8 枚，共 20 枚，余下的丢弃。", "实际装了 3 袋"],
  ["每组最多 4 人，共 20 人。", "至少需要 5 台"],
  ["共 100 人，其中 20 人订阅，10 人付费。", "付费率为 10%"],
  ["共 20 人，10 人订阅。", "相对增幅为 50%"],
  ["从 10:00 到 12:00，中途暂停二十分钟。", "净用时 120 分钟"],
  ["上午十点开门，十一点有人入场，晚上八点闭馆。", "顾客停留 60 分钟"],
  ["共十几人，每组不超过三人。", "至少需要 4 组"],
])("do not manufacture an equality from an ambiguous relation: %s", (source, draft) => {
  const checks = review(source, draft).number_checks;
  expect(checks.some(n => n.calculation)).toBe(false);
});

test.each([
  ["每袋最多装八枚，共二十五枚。", "至少需要三袋", "4 袋 ≠ 三袋"],
  ["每秒录制二十四帧，总计九十帧。", "时长 3.7 秒", "3.75 秒 ≠ 3.7 秒"],
  ["录音 09:40 开始，持续 45 分钟。", "录音 10:15 结束", "10:25 ≠ 10:15"],
  ["开放时间从 13:30 到 14:15。", "开放时长为 40 分钟", "45 分钟 ≠ 40 分钟"],
  ["共 100 人，其中 45 人到场。", "到场率 44%", "45% ≠ 44%"],
])("give the reader the exact corrected result when available: %s", (source, draft, correction) => {
  expect(review(source,draft).review).toContain(correction);
});

test.each([
  ["共 100 人，其中 60 人合格。", "不合格率为 40%"],
  ["共 100 人，其中 60 人到场。", "退票率为 60%"],
  ["从 10:00 到 11:00 开放。", "提前 15 分钟排队"],
  ["每分钟处理 10 件。\n\n休息时长为 5 分钟。", "共处理 50 件"],
  ["每分钟处理 10 件，持续 5 分钟左右。", "共处理 50 件"],
  ["每秒录制 25 帧，共 75 帧。", "用时不超过 4 秒"],
  ["每秒录制 25 帧，持续一两分钟。", "总计 1500 帧"],
  ["每组最多 5 人，总共 21 人，余下的人不另成一组。", "实际有 5 组"],
])("a nearby number does not imply the same relation: %s", (source,draft) => {
  expect(review(source,draft).number_checks.some(n => n.calculation)).toBe(false);
});

test.each([
  ["原料重两千克。", "原料重 2000 克", "原料重 200 克"],
  ["基片厚度 0.25 厘米。", "基片厚度为二点五毫米", "基片厚度为二点六毫米"],
  ["上周八十人，本周一百人。", "相对增幅百分之二十五", "相对增幅百分之二十"],
  ["甲班四十三人，乙班二十七人。", "两个班相差十六人", "两个班相差十五人"],
  ["每分钟输送 20 件，持续三点五分钟。", "共输送七十件", "共输送六十件"],
])("reuse exact conversions for Chinese operands with explicit units: %s", (source,good,bad) => {
  expect(review(source,good).number_checks[0]?.status).toBe("calculated");
  expect(review(source,good).notes).toEqual([]);
  expect(review(source,bad).number_checks[0]?.reason).toBe("different_result");
});

test("a numeral can change script without changing the measurement", () => {
  expect(review("共九十五人到场。","共有 95 人到场").number_checks[0]).toMatchObject({status:"matched",source_value:"九十五人"});
  expect(review("重 1.5 千克。","重一点五千克").number_checks[0]).toMatchObject({status:"matched",source_value:"1.5 千克"});
});

test("bind clocks to explicit timer events even with a timestamp between them", () => {
  const source = "09:10 开始计时，09:25 完成中间记录，09:55 停止计时。";
  expect(review(source,"计时共用了 45 分钟").number_checks[0]?.status).toBe("calculated");
  expect(review(source,"计时共用了 30 分钟").review).toContain("45 分钟 ≠ 30 分钟");
  for (const variant of ["重新开始计时","重置了计时器","暂停计时","更换计时口径"]) {
    const report = review(source.replace("完成中间记录",variant),"计时共用了 30 分钟");
    expect(report.number_checks.some(n => n.calculation)).toBe(false);
  }
});

test("an ambiguous hour, a rounded figure or a missing operand is never a precise correction", () => {
  for (const [source,draft] of [
    ["从 09:00 到 10:30 运行。","用时约 2 小时"],
    ["每秒录制 3 帧，总计 100 帧。","持续大约 33 秒"],
    ["下午三点开始，持续 30 分钟。","三点半结束"],
    ["每秒 20 帧，这段持续 2 至 4 秒。","总计 80 帧"],
    ["每秒采集 8 次，持续 3 秒，中间暂停 1 秒。","共采集 24 次"],
  ]) expect(review(source!,draft!).number_checks.some(n => n.calculation)).toBe(false);
});

test.each([
  ["每组最多四人，每组独占一盘。共十七人，坐满后余下的人另组。","每组分到一盘"],
  ["每袋最多装 8 枚，共 17 枚，余下的另装一袋。","余下的另装一袋"],
  ["每秒录制 24 帧，合计 72 帧。","每帧持续 0.05 秒"],
  ["录音 09:00 开始，持续 45 分钟。","录音 09:00 开始到 09:45 结束"],
  ["下午三点到五点开放。","一共开放 2 小时"],
  ["三点开始，持续 45 分钟。","15:45 结束"],
  ["低温为负三十度。","温度为三十度"],
])("do not apply an aggregate correction to a component or ambiguous clock: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.reason==="different_result")).toBe(false);
});

test.each([
  ["共 200 人，其中 45 人报名。","报名率为百分之二十二点五"],
  ["开会从 09：15 到 10：45。","会议时长九十分钟"],
  ["会议从九点零五分到九点半。","会议历时二十五分钟"],
  ["每秒生产 2 件，持续一千零五十秒。","共产出 2100 件"],
])("preserve the whole written quantity, including fractions and zeros: %s", (source,claim) => {
  const report=review(source,claim);
  expect(report.number_checks[0]?.status).toBe("calculated");
  expect(report.notes).toEqual([]);
});

test.each([
  ["共一万两千人，其中一千人到场。","到场率为 50%"],
  ["生产线每秒生产一万两千件，持续 2 秒。","总计 4000 件"],
  ["共 100 人，其中 30 人报名。","报名率为百分之三十几"],
  ["总长为负三米。","总长为 300 厘米"],
])("do not use a fragment of an unsupported value: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.status==="calculated")).toBe(false);
});

test.each([
  ["每四分钟正好校完十二页，连续校对四十分钟。","共校完一百二十页","共校完九十六页"],
  ["一共有 270 页。每 10 分钟校完 30 页，全程不中断。","校对要用一个半小时","校对要用一小时二十分钟"],
  ["每 5 分钟完成 4 件。连续工作 2 小时 15 分钟。","共完成 108 件","共完成 100 件"],
  ["上期通过率 30%，这期通过率 45%。","相对提高了 50%","相对提高了 15%"],
  ["这期通过率 30%，上期通过率 40%。","相对降幅为百分之二十五","相对降幅为百分之十"],
  ["一共要印 120 张。甲机每分钟印 3 张，乙机每分钟印 7 张，两台同时开始，一起停机。","两台合印要用十二分钟","两台合印要用十分钟"],
  ["安排了 2 小时，其中 20 分钟要休息，休息时停工。其余时间每小时产出 60 件。","能产出 100 件","能产出 120 件"],
])("units and roles survive a multi-step calculation: %s", (source,good,bad) => {
  const ok=review(source,good);
  expect(ok.notes).toEqual([]);
  expect(ok.number_checks[0]?.status).toBe("calculated");
  expect(review(source,bad).number_checks[0]?.reason).toBe("different_result");
});

test.each([
  ["每十分钟最多印 8 张，连续印 30 分钟。","共印 24 张"],
  ["每十分钟印 8 张，连续印 25 分钟。","共印 20 张"],
  ["每 5 分钟完成 12 件，休息了 30 分钟。","共完成 72 件"],
  ["一共 270 页，每 10 分钟最多校 30 页。","校对要用一个半小时"],
  ["共 270 页，第一台每 10 分钟校 30 页。另有一台每 15 分钟校 20 页。","校对要用一个半小时"],
  ["总共 100 张。甲机每分钟印 3 张，乙机每分钟印 7 张，先后轮流工作。","印完用时 10 分钟"],
  ["总共 100 张。甲机每分钟印 3 张，乙机每分钟印 7 张，同时开工但甲机中途停机。","印完用时 10 分钟"],
  ["作业 2 小时。之后休息 20 分钟。作业每小时产出 60 件。","能产出 100 件"],
  ["工作总共 2 小时，其中 20 分钟休息。休息时机器继续运行，每小时产出 60 件。","产出 100 件"],
])("keep independent quantities, ranges, and pauses out of the result: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n => n.calculation)).toBe(false);
});

test("do not count a final page as one extra page in a timed run", () => {
  const r = review("共有一百六十页。每八分钟能处理十六页，从第一页到最后一页连续处理。","总用时一小时二十分钟");
  expect(r.number_checks).toMatchObject([{status:"calculated",value:"一小时二十分钟"}]);
});

test.each([
  ["南厅收到 200 件，其中 40 件合格。北厅收到 100 件，其中 30 件合格。", "北厅的合格率比南厅高 10 个百分点", "北厅的合格率比南厅高 5 个百分点"],
  ["甲组有 100 人，其中 30 人报名。乙组有 50 人，其中 10 人报名。", "乙组的报名率比甲组低 10 个百分点", "乙组的报名率比甲组低 20 个百分点"],
])("two rates retain their own bases and named comparison order: %s", (source,good,bad) => {
  expect(review(source,good).number_checks[0]?.status).toBe("calculated");
  expect(review(source,bad).number_checks[0]?.reason).toBe("different_result");
});

test.each([
  ["甲组有100人，其中30人报名。乙组有50人，其中10人到场。","甲组的报名率比乙组高10个百分点"],
  ["甲组有100人，其中30人报名。乙组有50人，其中10人报名。","甲组的完课率比乙组高10个百分点"],
  ["甲组有100人，其中30人报名。乙组有50人，其中10人报名。","甲组的报名率比丙组高10个百分点"],
  ["甲组有100人，其中30人报名。乙组有50人，其中10人报名。","甲组的报名率比乙组低10个百分点"],
  ["甲组有100人，其中30人报名。乙组有50人，其中10人报名。","甲组的报名率比乙组高10%"],
])("a matching percentage-point value needs the same topic, units and groups: %s", (source,claim) => {
  expect(review(source,claim).number_checks[0]?.status).toBe("review");
});

test.each([
  ["仓库收到 13 件红色版和 25 件蓝色版。每箱最多装 12 件，两个版本禁止混装。","最少需要 5 箱","最少需要 4 箱"],
  ["每袋至多装十枚。现有十七枚金色和三枚银色，不能混装。","至少需要三袋","至少需要两袋"],
  ["两张名单各自没有重复。首张 30 人，次张 20 人，8 人在两张名单都出现。合并去重后又有 2 人退出。","最终一共 40 人","最终一共 48 人"],
  ["两份名单内部都没有重复。第一份 18 人，第二份 20 人，其中 7 人两边都登记了。按人去重。","合并后一共 31 人","合并后一共 38 人"],
])("the counting boundary changes the calculation: %s", (source,good,bad) => {
  expect(review(source,good).number_checks[0]?.status).toBe("calculated");
  expect(review(source,bad).number_checks[0]?.reason).toBe("different_result");
});

test.each([
  ["有 13 件和 25 件货物，每箱最多装 12 件，可以混装。","最少需要 5 箱"],
  ["有 13 件和 25 件，每箱最多装 12 件，不同品种不能混装。另有 3 件库存。","最少需要 5 箱"],
  ["两张名单各自没有重复。首张 30 人，次张 20 人，8 人在两张名单都没出现。","最终一共 42 人"],
  ["首张名单有 30 人，次张名单有 20 人，8 人两边都报名了。每张名单内部仍有重复。","最终一共 42 人"],
  ["两张名单各自没有重复。首张 30 人，次张 20 人，其中8人两边都报名，还有 2 人加入。","最终一共 40 人"],
  ["两张名单各自没有重复。首张 30 人，次张 20 人，超过 20 人两边都报名。","最终一共 30 人"],
])("do not guess how lists or batches combine: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.calculation)).toBe(false);
});

test.each([
  ["每 10 分钟能印 40 张，会议持续 60 分钟。","共印 240 张"],
  ["两份名单内部都无重复。A 有 5 人，B 有 4 人，2 人两边都报名。","去重前共有 7 人"],
  ["共 90 张。甲机每分钟印 2 张，乙机每分钟印 7 张，两台同时开始，一起停机。","甲机单独用时 10 分钟"],
  ["共 90 张。甲机每分钟印 2 张，乙机每分钟印 7 张，两台同时开始，一起停机。","每次休息 10 分钟"],
  ["安排了 2 小时，其中 20 分钟不能作业。每小时产出 60 件。","在停工的时间内产出 100 件"],
])("matching numbers do not identify the requested time or subject: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.calculation)).toBe(false);
});

test.each([
  ["一共 8 件，其中零件合格。","合格率为 0%"],
  ["每分钟印 25 张，讨论会持续 30 分钟。","一共印了 750 张"],
  ["会议持续 30 分钟，每分钟印 25 张。","一共印了 750 张"],
  ["每分钟加工 3 件，持续 40 分钟。","其中合格 120 件"],
  ["每分钟加工 3 件，持续 40 分钟。","前半程加工 120 件"],
  ["上月收到 30 件，本月收到 60 件。","本月同比增幅为 100%"],
  ["每箱最多装 9 件，共 36 件，其中有 10 件已经破损。","只装完好的货物至少要 4 箱"],
  ["每箱最多装 9 件，共 36 件，其中有 10 件已经装箱。","其余至少要 4 箱"],
  ["每箱最多装 9 件，共 36 件。","至少还缺 4 箱"],
  ["每箱最多装 9 件，共 36 件。另有 2 件需要一并发走。","全部至少要 4 箱"],
  ["昨天 10:10 到 11:10 开会。","休息时长为 60 分钟"],
  ["共 90 张，甲机每分钟印 2 张，乙机每分钟印 7 张，同时开机，一起停机。","甲机独立完成需要 10 分钟"],
  ["上周发货 1 千克。","本周发货 1000 克"],
])("do not assign an unrelated duration, denominator or total: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.calculation)).toBe(false);
});

test.each([
  ["底片每分钟扫描 3 张，扫描持续 10 分钟。","共处理 30 张"],
  ["录制持续 10 分钟，每分钟录制 12 帧。","总共录制 120 帧"],
  ["每箱最多装 9 件，共 36 件。","全部至少要 4 箱"],
  ["上周发货 1 千克。","上周发货 1000 克"],
])("keep the calculation when the activity and range agree: %s", (source,claim) => {
  expect(review(source,claim).number_checks.some(n=>n.status==="calculated")).toBe(true);
});
