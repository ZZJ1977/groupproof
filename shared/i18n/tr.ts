import en from "@/shared/i18n/catalog/en";
import zhHant from "@/shared/i18n/catalog/zh-Hant";

/**
 * Source-text catalog: UI text written in Simplified Chinese is the key; en / zh-Hant
 * hold the translations. Used by tr() and by the JSX runtime (./jsx-runtime) that
 * translates whole Chinese strings when they are rendered.
 */
const catalogs: Record<string, Record<string, string>> = { en, "zh-Hant": zhHant };
let active: Record<string, string> | null = null;
let activeLocale = "zh-Hans";

/** Called by AppProviders on every render with the request/UI locale. */
export function setUiLocale(locale: string) {
  activeLocale = locale || "zh-Hans";
  active = catalogs[activeLocale] ?? null;
}

/** Return the active UI locale ("zh-Hans" by default). */
export function getUiLocale(): string {
  return activeLocale;
}

const HAN = /[㐀-鿿]/;

function translateEnDynamic(text: string): string | null {
  let m: RegExpMatchArray | null;
  if (text === "。") return ".";
  if ((m = text.match(/^判断：(.+)$/))) return `Verdict: ${translateText(m[1])}`;
  if ((m = text.match(/^确认\s*(\d+)\/(\d+)$/))) return `Confirmed ${m[1]}/${m[2]}`;
  if ((m = text.match(/^确认（([\d.]+)%）$/))) return `Confirmed (${m[1]}%)`;
  if ((m = text.match(/^(\d+)\s*次提交$/))) return `${m[1]} ${m[1] === "1" ? "commit" : "commits"}`;
  if ((m = text.match(/^(\d+)\s*条\s*·\s*(\d+)\s*结论$/))) return `${m[1]} msgs · ${m[2]} insights`;
  if ((m = text.match(/^共\s*(\d+)\s*项结论$/))) return `${m[1]} ${m[1] === "1" ? "conclusion" : "conclusions"}`;
  if ((m = text.match(/^(草稿|已冻结|待重算)\s*\(v(\d+)\)$/))) return `${translateText(m[1])} (v${m[2]})`;
  if ((m = text.match(/^(已冻结|草稿)\s*v(\d+)$/))) return `${translateText(m[1])} v${m[2]}`;
  if ((m = text.match(/^已冻结（v(\d+)）$/))) return `Frozen (v${m[1]})`;
  if ((m = text.match(/^仓库文件与开发活动上次同步\s*(.+)$/))) return `Repository files & dev activity last synced ${m[1]}`;
  if ((m = text.match(/^上次同步\s*(.+)$/))) return `Last synced ${m[1]}`;
  if ((m = text.match(/^接入时间\s*(.+)$/))) return `Connected ${m[1]}`;
  if ((m = text.match(/^(\d{4}-\d{2}-\d{2})\s*至\s*(\d{4}-\d{2}-\d{2})$/))) return `${m[1]} to ${m[2]}`;
  if ((m = text.match(/^已完整覆盖全部\s*(\d+)\s*次提交的代码行统计（已排除 Bot）。$/))) return `Full line-diff stats across all ${m[1]} commits (bots excluded).`;
  if ((m = text.match(/^已统计\s*(\d+)\/(\d+)\s*次提交代码行；再次同步可继续补全。$/))) return `Counted line diffs for ${m[1]}/${m[2]} commits; sync again to fetch remaining.`;
  if ((m = text.match(/^(.+?)\s*·\s*课程小组项目结项报告$/))) return `${m[1].trim()} · Course Group Project Final Report`;
  if ((m = text.match(/^(.+)\s+小组项目合作结项报告$/))) return `${m[1]} Team Collaboration Final Report`;
  if ((m = text.match(/^v(\d+)\s+结项报告生成失败$/))) return `v${m[1]} Final Report Generation Failed`;
  if ((m = text.match(/^(.+)\s+申请加入班级$/))) return `${m[1]} requested to join the course`;
  if ((m = text.match(/^「(.+)」任务状态更新为\s*(.+)$/))) return `"${m[1]}" task status updated to ${translateText(m[2])}`;
  if ((m = text.match(/^查看证据\s*[（(]v(\d+)[）)]$/))) return `View Evidence (v${m[1]})`;
  if ((m = text.match(/^证据\s*v(\d+)$/))) return `Evidence v${m[1]}`;
  if ((m = text.match(/^证据引用的版本\s*v(\d+)$/))) return `Evidence-cited version v${m[1]}`;
  if ((m = text.match(/^(.+?)：(\d+)\s*项\s*\((\d+)%\)$/))) return `${translateText(m[1])}: ${m[2]} (${m[3]}%)`;
  if ((m = text.match(/^(.+?)：(\d+)\s*项$/))) return `${translateText(m[1])}: ${m[2]}`;
  if ((m = text.match(/^(\d+)\/(\d+)\s*条待人工确认$/))) return `${m[1]}/${m[2]} pending human confirmation`;
  if ((m = text.match(/^已通过\s*(\d+)\/(\d+)\s*·\s*缺\s*(\d+)\s*条$/))) return `Passed ${m[1]}/${m[2]} · ${m[3]} missing`;
  if ((m = text.match(/^(\d+)\/(\d+)\s*条已确认，等待验收$/))) return `${m[1]}/${m[2]} confirmed, awaiting sign-off`;
  if ((m = text.match(/^AI 自动验收结果：全部通过（(\d+)\/(\d+)\s*条标准已由代码实现覆盖）$/))) return `AI Verification: All Passed (${m[1]}/${m[2]} criteria covered by code)`;
  if ((m = text.match(/^全部\s*(\d+)\/(\d+)\s*条交付标准已由正式证据确认达标$/))) return `All ${m[1]}/${m[2]} deliverable criteria formally confirmed`;
  if ((m = text.match(/^仅批量采纳证据\s*\((\d+)\)$/))) return `Adopt Evidence Only (${m[1]})`;
  if ((m = text.match(/^一键采纳全部候选证据\s*\((\d+)\)$/))) return `Adopt All Candidate Evidence (${m[1]})`;
  if ((m = text.match(/^任务交付标准与证据覆盖\s*·\s*(.+)$/))) return `Task Deliverable Criteria & Evidence · ${m[1]}`;
  if ((m = text.match(/^已绑定\s*(\d+)\s*个飞书群$/))) return `Bound ${m[1]} Feishu ${m[1] === "1" ? "chat" : "chats"}`;
  if ((m = text.match(/^全部\s*\((\d+)\)$/))) return `All (${m[1]})`;
  if ((m = text.match(/^关联聊天记录（(\d+)\s*条）$/))) return `Linked Chat Messages (${m[1]})`;
  if ((m = text.match(/^(.+?)\s*·\s*(.+?)\s*·\s*关联\s*(\d+)\s*条聊天记录$/))) return `${translateText(m[1])} · ${translateText(m[2])} · ${m[3]} linked messages`;
  if ((m = text.match(/^(.+?)\s*·\s*正式成果权重\s*([\d.]+)%$/))) return `${m[1]} · Formal Weight ${m[2]}%`;
  if ((m = text.match(/^正式任务权重积分：([\d.]+)（快照版本：(.+)）$/))) return `Formal Task Weight Credit: ${m[1]} (Snapshot: ${translateText(m[2])})`;
  if ((m = text.match(/^共负责\s*(\d+)\s*项任务，加权完成进度\s*([\d.]+)%$/))) return `${m[1]} assigned tasks, weighted progress ${m[2]}%`;
  if ((m = text.match(/^正式积分\s*([\d.]+)\s*·\s*(\d+)\s*项成果$/))) return `Formal credit ${m[1]} · ${m[2]} outcomes`;
  if ((m = text.match(/^有效代码\s*([+\d.,kKmM/-]+)\s*·\s*(\d+)\/(\d+)\s*任务（参考：(\d+)\s*提交\s*\/\s*飞书\s*(\d+)\s*条）$/))) return `Effective code ${m[1]} · ${m[2]}/${m[3]} tasks (ref: ${m[4]} commits / ${m[5]} Feishu)`;
  if ((m = text.match(/^新增代码\s*([+\d.,kKmM]+)\s*行\s*\((\d+)%\)$/))) return `Added ${m[1]} lines (${m[2]}%)`;
  if ((m = text.match(/^删除代码\s*([-\d.,kKmM]+)\s*行\s*\((\d+)%\)$/))) return `Deleted ${m[1]} lines (${m[2]}%)`;
  if ((m = text.match(/^含\s*(\d+)\s*次未关联到在组账号的提交$/))) return `Includes ${m[1]} commits not linked to team accounts`;
  if ((m = text.match(/^(\d+)\s*名成员$/))) return `${m[1]} members`;
  if ((m = text.match(/^近\s*(\d+)\s*天$/))) return `Last ${m[1]} days`;
  if ((m = text.match(/^近\s*(\d+)\s*天(提交次数|代码改动)趋势图$/))) return `Last ${m[1]} days ${m[2] === "提交次数" ? "commit count" : "code churn"} trend chart`;
  if ((m = text.match(/^自定义区间(提交次数|代码改动)趋势图$/))) return `Custom range ${m[1] === "提交次数" ? "commit count" : "code churn"} trend chart`;
  if ((m = text.match(/^全部已同步记录(提交次数|代码改动)趋势图$/))) return `All synced ${m[1] === "提交次数" ? "commit count" : "code churn"} trend chart`;
  if ((m = text.match(/^共\s*(\d+)\s*个版本$/))) return `${m[1]} versions`;
  if ((m = text.match(/^未读通知\s*(\d+)\s*条$/))) return `${m[1]} unread notifications`;
  if ((m = text.match(/^存在\s*(\d+)\s*个逾期里程碑$/))) return `${m[1]} overdue ${m[1] === "1" ? "milestone" : "milestones"}`;
  if ((m = text.match(/^整体进度偏低（(\d+)%）$/))) return `Low overall progress (${m[1]}%)`;
  if ((m = text.match(/^前置任务未完成：(.+)$/))) return `Prerequisite tasks incomplete: ${m[1]}`;
  if ((m = text.match(/^已失效：(.+)$/))) return `Invalidated: ${m[1]}`;
  if ((m = text.match(/^已确认，承担\s*([\d.]+)%$/))) return `Confirmed, share ${m[1]}%`;
  if ((m = text.match(/^逐项建议：(.+)$/))) return `Item recommendation: ${translateText(m[1])}`;
  if ((m = text.match(/^成员\s*#([A-Za-z0-9]+)$/))) return `Member #${m[1]}`;
  if ((m = text.match(/^(.+?)\s*·\s*成员贡献详情$/))) return `${m[1]} · Member Contribution Details`;
  if ((m = text.match(/^编辑(.+)$/))) return `Edit ${translateText(m[1])}`;
  if ((m = text.match(/^，或先切换回上一版（v(\d+)）查看。$/))) return `, or switch back to the previous version (v${m[1]}).`;
  if ((m = text.match(/^覆盖率：(\d+)\/(\d+)（(\d+)%）$/))) return `Coverage: ${m[1]}/${m[2]} (${m[3]}%)`;
  if ((m = text.match(/^v(\d+)\s*操作历史$/))) return `v${m[1]} Activity History`;
  if ((m = text.match(/^引用的课程资料\s*v(\d+)$/))) return `Referenced Course File v${m[1]}`;
  if ((m = text.match(/^确认发布\s*v(\d+)$/))) return `Confirm Publish v${m[1]}`;
  return null;
}

/** Translate a whole string if it is a known source text; otherwise return it unchanged. */
export function translateText(value: string): string {
  if (!active || !HAN.test(value)) return value;
  const hit = active[value];
  if (hit !== undefined) return hit;
  // Catalog keys are trimmed; keep the caller's surrounding whitespace.
  const trimmed = value.trim();
  if (trimmed !== value) {
    const inner = active[trimmed];
    if (inner !== undefined) {
      const at = value.indexOf(trimmed);
      return value.slice(0, at) + inner + value.slice(at + trimmed.length);
    }
  }
  if (activeLocale === "en") {
    const dynamicHit = translateEnDynamic(trimmed);
    if (dynamicHit !== null) {
      if (trimmed === value) return dynamicHit;
      const at = value.indexOf(trimmed);
      return value.slice(0, at) + dynamicHit + value.slice(at + trimmed.length);
    }
  }
  return value;
}

type Value = string | number | boolean | null | undefined;

/**
 * Translate a source template with {0}/{name} placeholders, then fill them in.
 * String values that are themselves known source texts are translated too.
 */
export function tr(template: string, values?: Record<string | number, Value>): string {
  const text = translateText(template);
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    if (!(name in values)) return match;
    const value = values[name];
    if (value === null || value === undefined || value === false) return "";
    return typeof value === "string" ? translateText(value) : String(value);
  });
}
