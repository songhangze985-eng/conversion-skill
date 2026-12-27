import { comparison, decimals, quantities, units, type Amount } from "./quantity-check";

// Read explicit cardinals only. 一两百 and 一千二 are ambiguous.
const CARDINAL = "[零〇一二两三四五六七八九十百千]+";
function cardinal(s: string) {
  if (/^\d+$/u.test(s)) return Number(s);
  const digits = s.replace(/[零〇一二两三四五六七八九]/gu, c => String("零一二三四五六七八九".indexOf(c.replace("两","二").replace("〇","零"))));
  if (/^\d$/u.test(digits)) return Number(digits);
  if (!/^(?:十[1-9]?|(?:[1-9]千)?(?:[1-9]百)?(?:[1-9]十[1-9]?|0[1-9])?|[1-9]千0[1-9]十[1-9]?)$/u.test(digits) || /^0/u.test(digits)) return NaN;
  let n = 0;
  for (const m of digits.matchAll(/(\d?)([千百十])|(\d)/gu)) {
    n += m[3] ? Number(m[3]) : Number(m[1] || 1) * (m[2] === "千" ? 1000 : m[2] === "百" ? 100 : 10);
  }
  return n;
}

const CLOCK = new RegExp(`(上午|下午|晚上|凌晨)?(?:(?<!\\d)(\\d{1,2})[:：](\\d{2})(?!\\d)|(${CARDINAL}|\\d{1,2})点(?:(半)|(${CARDINAL}|\\d{1,2})分(?!钟)|整)?(?![零〇一二两三四五六七八九十百千\\d]))`,"gu");
const HOURS = new RegExp(`(?<![负.\\d零一二两三四五六七八九十百千万])(${CARDINAL}|\\d{1,4})\\s*(?:个?半小时|小时\\s*(${CARDINAL}|\\d{1,2})\\s*分钟)`,"gu");
const DECIMAL = `(${CARDINAL})(?:点([零〇一二三四五六七八九]+))?`;
const HAN = new RegExp(
  `(?<![第分之几约负−零〇一二两三四五六七八九十百千兆万亿])(?:百分之${DECIMAL}(?![零〇一二两三四五六七八九十百千兆万亿点几多半])|` +
  `${DECIMAL}[ \\t]*(毫秒|分钟|小时|厘米|毫米|公斤|千克|人|名|秒|米|升|件|页|位|片|枚|张|袋|箱|盘|台|份|组|批|条|帧|部|次|元|个)(?!半))`, "gu",
);
type Measure = Amount & { extra?: boolean };

export function measures(text: string): Measure[] {
  const found: Measure[] = [];
  const rest = text.replace(CLOCK, (raw, period, hh, mm, hour, half, minute, index) => {
    let h = cardinal(hh ?? hour);
    const m = half ? 30 : cardinal(mm ?? minute?.replace(/^[零〇]/u,"") ?? "0");
    if (/下午|晚上/u.test(period) && h < 12) h += 12;
    if (h < 24 && m < 60) found.push({raw,index,unit:"时刻",per:undefined,value:String(60*h+m),extra:true});
    return " ".repeat(raw.length);
  }).replace(HOURS, (raw, hour, minute, index) => {
    const h = cardinal(hour), m = minute ? cardinal(minute) : 30;
    if (!Number.isFinite(h) || !(m < 60)) return raw;
    found.push({raw,index,unit:"分钟",per:undefined,value:String(60*h+m),extra:!/\d/u.test(raw)});
    return " ".repeat(raw.length);
  });
  for (const m of rest.matchAll(HAN)) {
    if (m[0] === "零件" || /最后$/u.test(rest.slice(0,m.index)) && m[3] === "一") continue;
    const n = cardinal(m[1] ?? m[3]!);
    if (!Number.isFinite(n)) continue;
    const digits = m[2] ?? m[4];
    const fraction = digits ? "." + [...digits].map(cardinal).join("") : "";
    const per = /每(毫米|厘米|米|秒|分钟|小时)[\p{Script=Han}\s]{0,8}$/u.exec(text.slice(0,m.index))?.[1];
    found.push({raw:m[0],index:m.index,value:n+fraction,unit:m[1] ? "%" : m[5]!,per,extra:true});
  }
  return [...quantities(rest),...found].sort((a,b) => a.index-b.index);
}

// In scalar comparisons ignore incidental classifiers such as 同一台 or 两组.
// They remain available to the explicit capacity and rate rules below.
export function scalars(text: string) {
  return measures(text).filter(m => !m.extra || units.has(m.unit) || /^(?:%|人|元|件)$/u.test(m.unit));
}

function operands(a: Amount,b: Amount) {
  return decimals(a.value,b.value,"1") as [bigint,bigint,bigint];
}

// Compare the exact fraction. Only show a proposed correction if it can
// be written without rounding, including a whole minute on a clock.
function ratio(left: string, q: Amount, n: bigint, d: bigint) {
  const [value,one] = decimals(q.value,"1") as [bigint,bigint];
  const agrees = n*one === value*d;
  if (!agrees && q.unit === "时刻" && n % d === 0n) {
    const m = n/d;
    left += ` = ${String(m/60n).padStart(2,"0")}:${String(m%60n).padStart(2,"0")}`;
  } else if (!agrees && q.unit !== "时刻" && n*1000000n % d === 0n) {
    const digits = String(n*1000000n/d).padStart(7,"0");
    const shown = (digits.slice(0,-6)+"."+digits.slice(-6)).replace(/\.?0+$/u,"");
    left += ` = ${shown}${q.unit === "%" ? "%" : " "+q.unit}`;
  }
  return comparison(left,q.raw,agrees);
}

function scale(from: string, to: string) {
  const a = units.get(from), b = units.get(to);
  return a && b && a[0] === b[0] ? [a[1],b[1]] as const : undefined;
}

// A fixed interval is not a unit rate. Without an explicit continuous rate,
// count only whole cycles and reject spare time or a partial last cycle.
function intervalResult(q: Amount, all: Amount[], body: string, before: (a: Amount) => string) {
  const intervals = all.filter(m => scale(m.unit,"分钟") && /每\s*$/u.test(before(m)));
  if (intervals.length !== 1) return;
  const period = intervals[0]!, batch = all[all.indexOf(period)+1];
  if (!batch || !batch.unit || batch.per || scale(batch.unit,"分钟") ||
      !/^[\p{Script=Han}\s]{0,9}$/u.test(body.slice(period.index+period.raw.length,batch.index))) return;
  const others = all.filter(m => m !== batch && m !== period && (m.unit === batch.unit || scale(m.unit,"分钟")));
  if (others.length !== 1) return;
  const total = others[0]!;
  const [p,b,t,one] = decimals(period.value,batch.value,total.value,"1") as [bigint,bigint,bigint,bigint];
  if (p <= 0n || b <= 0n) return;
  const span = scale(total.unit,period.unit);
  const rate = `(${batch.raw}/${period.raw})`;
  if (span && q.unit === batch.unit && /(?:连续|持续|总计|累计|总时长)[\p{Script=Han}\s]{0,5}$/u.test(before(total))) {
    const context = before(total).split(/[。，；\n]/u).at(-1)!.trim();
    if (!/^(?:本次|本批|共|总)?(?:持续|总计|累计|总时长)|连续/u.test(context)) return;
    if (t*span[0] % (p*span[1]) && !/匀速|等速/u.test(body)) return;
    return ratio(`${total.raw} × ${rate}`,q,t*b*span[0],p*one*span[1]);
  }
  const time = scale(period.unit,q.unit);
  if (time && total.unit === batch.unit && (!(t%b) || /匀速|等速/u.test(body)) && /(?:共|总计|合计|有|还需|需要)[\p{Script=Han}\s]{0,5}$/u.test(before(total))) {
    return ratio(`${total.raw} ÷ ${rate}`,q,t*p*time[0],b*one*time[1]);
  }
}

function combinedResult(q: Amount, pair: Amount[], all: Amount[], body: string, before: (a: Amount) => string) {
  const [a,b] = pair;
  if (!a?.per || !b || a.per !== b.per || !a.unit || a.unit !== b.unit ||
      !/同时(?:开|启动|作业|工作|运行)/u.test(body) ||
      !/共同|一起(?:完成|停止|停机|结束)|同时(?:结束|停机)|同一批|合力/u.test(body) ||
      /分别负责|轮流|中途|先后|交替|不同批/u.test(body)) return;
  const amounts = all.filter(m => !m.per && m.unit === a.unit);
  if (amounts.length !== 1) return;
  const total = amounts[0]!, span = scale(a.per,q.unit);
  if (!span || !/(?:还差|合计|共|目标)[\p{Script=Han}\s]{0,5}$/u.test(before(total))) return;
  const [x,y,z] = decimals(a.value,b.value,total.value) as [bigint,bigint,bigint];
  if (x <= 0n || y <= 0n) return;
  return ratio(`${total.raw} ÷ (${a.raw}/${a.per} + ${b.raw}/${b.per})`,q,z*span[0],(x+y)*span[1]);
}

// Two named populations require two independent denominators.
function rateGap(q: Amount, part: string, all: Amount[], body: string) {
  const [a,b,c,d] = all;
  if (!a || !b || !c || !d || !/^(?:人|位|名|件|台|张)$/u.test(a.unit) ||
      all.slice(4).some(m => m.unit === a.unit && !/只算$/u.test(body.slice(0,m.index))) ||
      ![b,c,d].every(m => m.unit === a.unit) || !/其中\s*$/u.test(body.slice(0,b.index)) ||
      !/其中\s*$/u.test(body.slice(0,d.index))) return;
  const name = (m: Amount) => /([甲乙丙丁AB东西南北][组厅区班校站店队])[\p{Script=Han}\s]{0,9}$/u.exec(body.slice(0,m.index))?.[1];
  const topic = (m: Amount) => body.slice(m.index+m.raw.length).trim().split(/[，。；\n]/u)[0]!.replace(/[过了]/gu,"");
  const x = name(a), y = name(c), what = topic(b);
  const vs = part.split("比");
  if (!x || !y || x === y || !what || what !== topic(d) || !part.includes(what+"率") ||
      vs.length !== 2 || /未|不合格|没|无需/u.test(part) || !/[高低](?:了)?\s*$/u.test(part.slice(0,q.index))) return;
  const reverse = vs[0]!.includes(y) && vs[1]!.includes(x);
  if (!reverse && !(vs[0]!.includes(x) && vs[1]!.includes(y))) return;
  const [total1,sub1,total2,sub2] = decimals(a.value,b.value,c.value,d.value) as [bigint,bigint,bigint,bigint];
  if (!total1 || !total2 || sub1>total1 || sub2>total2) return;
  const diff = sub1*total2-sub2*total1;
  if (diff === 0n || (diff < 0n) !== (reverse !== part.includes("低"))) return;
  const f = `${x}(${b.raw} ÷ ${a.raw})`, g = `${y}(${d.raw} ÷ ${c.raw})`;
  return ratio(diff>0n ? `${f} − ${g}` : `${g} − ${f}`,q,100n*(diff>0n ? diff : -diff),total1*total2);
}

// Select the relation from the source and the requested quantity. Never
// select an operation because it happens to fit the value in the draft.
export function relationFor(q: Amount, part: string, all: Amount[], body: string) {
  const [a,b] = all;
  if (!a || !b || q.per || /每[组帧台人件袋箱盘份批]/u.test(part.slice(0,q.index)) || [q,...all].some(v => v.value.length > 16 || v.value.startsWith("-")) ||
      /相对|增幅|降幅|相差|差值|约|接近|左右|不超过|以内|不低于|不到|超过|(?:以上|以下)/u.test(part) ||
      /(?<!不)(?:暂停|中断)|中途停|中间停|重置|重新|更换|如果|假设|未记录|左右|(?:约|近|接近)\s*[零一二三四五六七八九十\d]/u.test(body)) return;
  const before = (m: Amount) => body.slice(Math.max(0,m.index-20),m.index);
  const rates = all.filter(m => m.per);
  const exactRate = !/最多|至多|不足|至少|上限|不超过|最高|最低|可达|下限|不低于/u.test(body+"。"+part);
  if (q.unit === "个百分点" && exactRate) return rateGap(q,part,all,body);
  if (/比.{1,16}[多少高低]/u.test(part)) return;
  if (/其中|部分|[前后]半(?:程|段)|剩余|其余|还缺/u.test(part) ||
      /(?:休息|停工|停机)(?:用时|时长|时间)/u.test(part)) return;
  if (rates.length === 2 && exactRate) {
    if (/单独|独立|单机|独自|单台|每次|休息|空闲/u.test(part) || !/用|时长|开.{0,3}后|完成|一起|同时|共计/u.test(part)) return;
    return combinedResult(q,rates,all,body,before);
  }
  const actors = (body+"。"+part).match(/[甲乙丙丁AB东西南北左右](?:组|机|队|班|厂|车|线|站|区|店|门|库)/gu);
  if (actors && new Set(actors).size > 1) return;
  const [x,y,one] = operands(a,b);
  const between = body.slice(a.index+a.raw.length,b.index).trim();

  const clocks = all.filter(m => m.unit === "时刻");
  if (clocks.length >= 2 && /持续|时长|历时|用时|用了|耗时|经过|相隔|共计|一共/u.test(part)) {
    const span = scale("分钟",q.unit);
    const range = all.length === 2 && /^(?:到|至|—|–|-|~)$/u.test(between);
    const event = (name: string) => clocks.filter(m => body.slice(m.index+m.raw.length).trimStart().startsWith(name));
    const starts = range ? [a] : event("开始计时");
    const stops = range ? [b] : event("停止计时");
    if (!span || starts.length !== 1 || stops.length !== 1) return;
    const start = starts[0]!, stop = stops[0]!;
    const minutes = BigInt(stop.value)-BigInt(start.value);
    if (minutes < 0n || stop.index < start.index || /次日|隔日|第二天/u.test(body)) return;
    return ratio(`${stop.raw} − ${start.raw}`,q,minutes*span[0],span[1]);
  }
  if (all.length === 2 && a.unit === "时刻") {
    const factor = scale(b.unit,"分钟");
    if (factor && /开始.*持续$/u.test(between) && q.unit === "时刻" && /结束|到期|截止/u.test(part) &&
        ![a,q].some(v => /^[零〇一二两三四五六七八九十\d]+点/u.test(v.raw)) && Array.from(part.matchAll(CLOCK)).length === 1 &&
        x*factor[1]+y*factor[0] < 1440n*one*factor[1]) {
      return ratio(`${a.raw} + ${b.raw}`,q,x*factor[1]+y*factor[0],one*factor[1]);
    }
    return;
  }

  if (all.length === 2 && !a.per && !b.per && a.unit && a.unit === b.unit && q.unit === "%" &&
      x > 0n && y <= x && /(?:共|总计|合计)(?:有|计|收到)?\s*$/u.test(before(a)) &&
      /其中\s*$/u.test(between) && /占|率|比例/u.test(part)) {
    const subset = body.slice(b.index+b.raw.length).trim().split(/[，。；\n]/u)[0]!;
    if (!subset || !part.includes(subset) || /[未不无非]/u.test(part.slice(0,part.indexOf(subset)))) return;
    return ratio(`${b.raw} ÷ ${a.raw}`,q,100n*y,x);
  }

  if (q.unit === "人" && /合并|去重|最终|最后|一共/u.test(part) && !/(?:去重|合并|退出|离开)(?:之)?前/u.test(part) &&
      /(?:各自|每份|内部).{0,6}(?:没有|没|不|无).{0,2}重复/u.test(body)) {
    const people = all.filter(m => m.unit === q.unit);
    const [first,second,both,left] = people;
    if (!first || !second || !both || people.length > 4 || /超过|少于|至少|至多/u.test(body)) return;
    const after = (m: Amount) => body.slice(m.index+m.raw.length,m.index+m.raw.length+16);
    if (!/^(?:在)?(?:两边|两份名单|两张名单)都(?:出现|报|登记)/u.test(after(both)) ||
        left && !/^(?:已|又)?(?:退出|离开)/u.test(after(left))) return;
    const [x,y,z,w] = decimals(first.value,second.value,both.value,left?.value ?? "0") as [bigint,bigint,bigint,bigint];
    if (z>x || z>y || w>x+y-z || people.some(m=>m.value.includes("."))) return;
    const sum = `${first.raw} + ${second.raw} − ${both.raw}`;
    return ratio(sum+(left ? ` − ${left.raw}` : ""),q,x+y-z-w,1n);
  }

  const capacity = /每(组|箱|袋|批|台|件|份|部|盘|个)((?:最多|至多|上限)[装载放容纳坐为]*|占用|占)\s*$/u;
  const packs = all.filter(m => capacity.test(before(m)));
  if (packs.length === 1 && !/丢弃|舍去|不计|另付|无需|不另|不再|不必/u.test(body)) {
    const pack = packs[0]!;
    const [,container,rule] = capacity.exec(before(pack))!;
    if (/(?:不能|不得|禁止|不许)混装|只能放一种/u.test(body)) {
      const groups = all.filter(m => m !== pack && m.unit === pack.unit);
      if (groups.length !== 2 || !pack.unit || q.unit !== container || !/至少|最少/u.test(part) ||
          !/最多|至多/u.test(rule!) || !/和|分别|两种|两类/u.test(body)) return;
      const [a,b] = groups as [Amount,Amount];
      const [x,y,cap] = decimals(a.value,b.value,pack.value) as [bigint,bigint,bigint];
      if (!cap) return;
      const boxes = (m: Amount) => `向上取整(${m.raw} ÷ (${pack.raw}/${container}))`;
      return ratio(`${boxes(a)} + ${boxes(b)}`,q,(x+cap-1n)/cap+(y+cap-1n)/cap,1n);
    }
    const totals = all.filter(m => m !== pack && m.unit === pack.unit && /(?:共|合计|现有|可用空间|总容量)(?:有|计|为)?\s*$/u.test(before(m)));
    if (!pack.unit || totals.length !== 1 || all.filter(m => m.unit === pack.unit).length !== 2) return;
    const t = totals[0]!;
    const direct = q.unit === container;
    const links = all.filter(m => m.unit === q.unit && m.value === "1" &&
      before(m).split(/[，。；\n]/u).at(-1)!.includes("每"+container) && /(?:独占|使用|领用|领取|配备|分配|需要)\s*$/u.test(before(m)));
    if (!direct && links.length !== 1) return;
    const [size,count] = operands(pack,t);
    if (size <= 0n) return;
    const floor = rule!.startsWith("占");
    const allPacked = /余.{0,8}另|不足.{0,8}也/u.test(body) && /共|合计|总计|需要|分成|总数/u.test(part);
    if (floor ? !/最多|至多/u.test(part) : !/最少|至少|起码/u.test(part) && !allPacked) return;
    const left = `${floor ? "向下" : "向上"}取整(${t.raw} ÷ (${pack.raw}/${container}))`;
    return ratio(left + (direct ? "" : ` × ${links[0]!.raw}/${container}`),q,
      floor ? count/size : (count+size-1n)/size,1n);
  }

  if (!exactRate) return;
  if (!rates.length) return intervalResult(q,all,body,before);
  if (rates.length !== 1) return;
  const rate = rates[0]!;
  const totals = all.filter(m => m !== rate && (m.unit === rate.unit || scale(m.unit,rate.per!)));
  if (totals.length === 2 && q.unit === rate.unit) {
    const [duration,lost] = totals as [Amount,Amount];
    const whole = scale(duration.unit,rate.per!), idle = scale(lost.unit,rate.per!);
    if (!whole || !idle || /(?:停工|休息|停机)(?:的)?(?:时间|期间|时|前)/u.test(part) ||
        !/(?:共|安排|留|总时长|持续)(?:了|出|为)?\s*$/u.test(before(duration)) ||
        !/(?:其中|里有|内有)\s*$/u.test(before(lost)) ||
        !/^.{0,22}(?:停工|没法|无法|停止作业|不能作业)/u.test(body.slice(lost.index+lost.raw.length))) return;
    const [d,l,r,one] = decimals(duration.value,lost.value,rate.value,"1") as [bigint,bigint,bigint,bigint];
    const active = d*whole[0]-l*idle[0];
    if (active <= 0n || r <= 0n) return;
    return ratio(`(${duration.raw} − ${lost.raw}) × (${rate.raw}/${rate.per})`,q,active*r,whole[1]*one*one);
  }
  if (totals.length !== 1 || !rate.unit || rate.per === rate.unit) return;
  const total = totals[0]!;
  const [r,t,unit] = operands(rate,total);
  if (r <= 0n || !/(?:持续|共|累计|总计|合计|全长|时长|跨过)[\p{Script=Han}\s]{0,5}$/u.test(before(total))) return;
  const per = `${rate.raw}/${rate.per}`;
  const span = scale(total.unit,rate.per!);
  if (span && q.unit === rate.unit) {
    // With a named duration, the activity must also occur in the rate or the draft.
    const clause = before(total).split(/[，。；\n]/u).at(-1)!.trim();
    const topic = clause.split(/共|累计|持续|时长|全长|总计|合计/u)[0]!;
    if (topic && !topic.includes(rate.unit) && !/^(?:本|这)(?:次|段|片|批)$|^总$/u.test(topic) &&
        !part.includes(topic) && !body.slice(Math.max(0,rate.index-16),rate.index).split(/[，。；\n]/u).at(-1)!.includes(topic)) return;
    return ratio(`(${per}) × ${total.raw}`,q,r*t*span[0],unit*unit*span[1]);
  }
  const time = scale(q.unit,rate.per!);
  if (time && total.unit === rate.unit) {
    return ratio(`${total.raw} ÷ (${per})`,q,t*time[1],r*time[0]);
  }
}
