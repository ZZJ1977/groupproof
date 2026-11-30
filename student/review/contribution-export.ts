import { getUiLocale, tr } from "@/shared/i18n/tr";
import type { BTaskRow } from "@/student/api/b-tasks";
import type { ProjectContributionAnalytics } from "@/student/review/contribution-analytics";

const TASK_STATUS_LABEL: Record<string, string> = {
  completed: "已完成",
  pending_verification: "待人工确认",
  pending_submission: "待提交",
  in_progress: "进行中",
  not_started: "未开始",
};

function getIntlLocale(): string {
  const locale = getUiLocale();
  return locale === "en" ? "en-US" : locale === "zh-Hant" ? "zh-TW" : "zh-CN";
}

function statusLabel(status: string): string {
  return tr(TASK_STATUS_LABEL[status] ?? status);
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(getIntlLocale(), { hour12: false });
}

function safeFileStem(projectName: string): string {
  const cleaned = projectName.replace(/[\\/:*?"<>|]+/g, "-").trim() || "GroupProof";
  const stamp = new Date().toISOString().slice(0, 10);
  return tr("{0}-贡献分析报告-{1}", { 0: cleaned, 1: stamp });
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function snapshotStatusLabel(analytics: ProjectContributionAnalytics): string {
  const s = analytics.snapshot;
  if (!s) return tr("未计算");
  if (s.stale) return tr("历史快照 v{0}（成果已变更，需重算）", { 0: s.version });
  return s.status === "frozen" ? tr("已冻结 v{0}", { 0: s.version }) : tr("草稿 v{0}", { 0: s.version });
}

function assigneesLabel(task: BTaskRow): string {
  if (!task.assignees.length) return tr("未指派");
  const sep = getUiLocale() === "en" ? ", " : "、";
  return task.assignees.map((a) => a.name || tr("成员")).join(sep);
}

export function buildMarkdownReport(analytics: ProjectContributionAnalytics): string {
  const exportedAt = new Date().toLocaleString(getIntlLocale(), { hour12: false });
  const snapLabel = snapshotStatusLabel(analytics);
  const lines: string[] = [
    tr("# {0} · 团队贡献数据分析报告", { 0: analytics.projectName }),
    "",
    tr("- **导出时间**：{0}", { 0: exportedAt }),
    tr("- **正式贡献快照**：{0}", { 0: snapLabel }),
    tr("- **计算模型**：{0}", {
      0: analytics.snapshot?.formula_version ?? "formal-task-weight-cross-task-equal-split-v2",
    }),
    tr(
      "- **数据透明度说明**：**正式验收权重**严格以已确认任务权重为锚点：无跨任务代码贡献时沿用 100% 确认责任占比；若有非任务负责人贡献实质代码（正式 GitHub 证据、任务直接关联/显式编号 ≥20 有效行且 ≥10%，或跨分工功能匹配 ≥80 有效行且 ≥15%，排除合并提交、锁文件与生成文件），则所有参与者按任务权重等权平分（零行数/提交次数刷分）用于结项冻结；**全过程综合活跃参考**按 85% 任务实际交付（含跨任务平分）+ 15% 全仓对数工程量兜底加权（无 GitHub 数据时归一化为 100% 任务交付），提交次数与飞书群聊仅作过程参考（0% 权重）。",
    ),
    "",
    tr("## 一、项目总览指标"),
    "",
    tr("| 指标 | 数值 | 说明 |"),
    "| --- | --- | --- |",
    tr("| 团队成员总数 | {0} 人 | 正式成果计入 {1} 人，活跃参与 {2} 人 |", {
      0: analytics.members.length,
      1: analytics.formalParticipantCount,
      2: analytics.activeContributorCount,
    }),
    tr("| 任务完成进度 | {0} / {1} | 待人工确认 {2} 项，进行中 {3} 项 |", {
      0: analytics.taskStatusCounts.completed,
      1: analytics.taskStatusCounts.total,
      2: analytics.taskStatusCounts.pendingVerification,
      3: analytics.taskStatusCounts.inProgress,
    }),
    tr("| 正式任务积分合计 | {0} | 已冻结或待冻结正式成果权重总和 |", {
      0: analytics.totalFormalCredit,
    }),
    tr("| GitHub 代码活动 | {0} 次提交 | 新增 +{1} / 删除 -{2} 行，PR {3} 次 |", {
      0: analytics.totalCommits,
      1: analytics.totalAdditions,
      2: analytics.totalDeletions,
      3: analytics.totalPullRequests,
    }),
    tr("| 飞书协作记录 | {0} 条消息 | AI 协作结论 {1} 项 |", {
      0: analytics.feishuTotalMessages,
      1: analytics.feishuInsights?.items.length ?? 0,
    }),
    "",
    tr("## 二、全员多维贡献明细"),
    "",
    tr(
      "| 成员 | 正式权重占比 | 正式积分 | 正式成果数 | 任务完成 / 指派 | 加权任务进度 | GitHub 提交 | 代码增删 (+/-) | 协作关联数 | 综合活跃参考 |",
    ),
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const m of analytics.members) {
    lines.push(
      `| ${m.name} | ${m.formalShare.toFixed(1)}% | ${m.taskCredit} | ${m.formalTasks.length} | ${m.completedCount} / ${m.assignedCount} | ${m.weightedTaskProgress}% | ${m.commits} | +${m.additions} / -${m.deletions} | ${m.collabRecords} | ${m.activityShare.toFixed(1)}% |`,
    );
  }

  lines.push("", tr("## 三、项目任务状态与分工明细"), "");
  if (analytics.tasks.length === 0) {
    lines.push(tr("暂无项目任务记录。"));
  } else {
    lines.push(
      tr("| 编号 | 任务名称 | 状态 | 进度 | 权重 | 负责人 | 关联提交 | 验收标准确认 |"),
      "| --- | --- | --- | ---: | ---: | --- | ---: | ---: |",
    );
    for (const t of analytics.tasks) {
      const criteriaText = `${t.criteria_confirmed ?? 0}/${t.criteria_total ?? 0}`;
      lines.push(
        `| ${t.code ?? "—"} | ${t.title.replaceAll("|", "\\|")} | ${statusLabel(t.status)} | ${t.progress_percent}% | ${t.weight} | ${assigneesLabel(t)} | ${t.matched_commits ?? 0} | ${criteriaText} |`,
      );
    }
  }

  lines.push("", tr("## 四、正式成果与证据追溯"), "");
  const membersWithFormal = analytics.members.filter((m) => m.formalTasks.length > 0);
  if (membersWithFormal.length === 0) {
    lines.push(tr("当前尚未有已确认的正式验收成果。"));
  } else {
    for (const m of membersWithFormal) {
      lines.push(
        tr("### {0}（正式权重 {1}%，积分 {2}）", {
          0: m.name,
          1: m.formalShare.toFixed(1),
          2: m.taskCredit,
        }),
        "",
      );
      for (const ft of m.formalTasks) {
        lines.push(
          tr("- **{0}**：任务权重 {1}，有效占比 {2}%，关联正式证据 {3} 份", {
            0: ft.title,
            1: ft.weight,
            2: ft.responsibility_share,
            3: ft.evidence.length,
          }),
        );
      }
      lines.push("");
    }
  }

  return `${lines.join("\n")}\n`;
}

export function buildWordHtmlReport(analytics: ProjectContributionAnalytics): string {
  const intlLocale = getIntlLocale();
  const exportedAt = new Date().toLocaleString(intlLocale, { hour12: false });
  const snapLabel = snapshotStatusLabel(analytics);
  const memberRows = analytics.members
    .map(
      (m) => `
      <tr>
        <td><strong>${escapeHtml(m.name)}</strong></td>
        <td class="num">${m.formalShare.toFixed(1)}%</td>
        <td class="num">${m.taskCredit}</td>
        <td class="num">${m.formalTasks.length}</td>
        <td class="num">${m.completedCount} / ${m.assignedCount}</td>
        <td class="num">${m.weightedTaskProgress}%</td>
        <td class="num">${m.commits}</td>
        <td class="num">+${m.additions} / -${m.deletions}</td>
        <td class="num">${m.collabRecords}</td>
        <td class="num">${m.activityShare.toFixed(1)}%</td>
      </tr>`,
    )
    .join("");

  const taskRows = analytics.tasks
    .map(
      (t) => `
      <tr>
        <td>${escapeHtml(t.code ?? "—")}</td>
        <td>${escapeHtml(t.title)}</td>
        <td>${escapeHtml(statusLabel(t.status))}</td>
        <td class="num">${t.progress_percent}%</td>
        <td class="num">${t.weight}</td>
        <td>${escapeHtml(assigneesLabel(t))}</td>
        <td class="num">${t.matched_commits ?? 0}</td>
      </tr>`,
    )
    .join("");

  const docTitle = escapeHtml(tr("{0} 贡献数据分析报告", { 0: analytics.projectName }));
  const reportHeading = escapeHtml(tr("{0} · 团队贡献数据分析报告", { 0: analytics.projectName }));
  const exportTimeLabel = escapeHtml(tr("导出时间："));
  const snapshotHeading = escapeHtml(tr("贡献快照状态："));
  const snapshotMeta = escapeHtml(
    tr("{0}（最近计算：{1}）", { 0: snapLabel, 1: formatDateTime(analytics.snapshot?.calculated_at) }),
  );
  const summaryHeading = escapeHtml(tr("核心汇总："));
  const summaryBody = escapeHtml(
    tr(
      "团队成员 {0} 人（正式计入 {1} 人） · 任务完成 {2}/{3} · 代码提交 {4} 次（+{5} / -{6}） · 飞书消息 {7} 条",
      {
        0: analytics.members.length,
        1: analytics.formalParticipantCount,
        2: analytics.taskStatusCounts.completed,
        3: analytics.taskStatusCounts.total,
        4: analytics.totalCommits,
        5: analytics.totalAdditions,
        6: analytics.totalDeletions,
        7: analytics.feishuTotalMessages,
      },
    ),
  );
  const noteHeading = escapeHtml(tr("学术与评审口径说明："));
  const noteBody = escapeHtml(
    tr(
      "“正式权重占比”严格以已确认任务权重为锚点：无跨任务代码贡献时沿用 100% 确认责任占比；若有非任务负责人贡献实质代码（正式 GitHub 证据、直接关联/显式编号 ≥20 有效行且 ≥10%，或跨分工功能匹配 ≥80 有效行且 ≥15%，排除合并提交、锁文件与生成文件），则参与者按任务权重等权平分用于结项冻结；“综合活跃参考”按 85% 任务实际交付（含跨任务平分）+ 15% 全仓对数工程量兜底加权，代码提交次数与飞书群聊仅作过程参考（0% 权重）。",
    ),
  );
  const section1Heading = escapeHtml(tr("一、全员多维贡献明细"));
  const memberCols = [
    { label: tr("成员"), num: false },
    { label: tr("正式权重"), num: true },
    { label: tr("正式积分"), num: true },
    { label: tr("正式成果"), num: true },
    { label: tr("任务完成/指派"), num: true },
    { label: tr("任务进度"), num: true },
    { label: tr("代码提交"), num: true },
    { label: tr("代码增删"), num: true },
    { label: tr("协作关联"), num: true },
    { label: tr("综合活跃参考"), num: true },
  ]
    .map((col) => `<th${col.num ? ' class="num"' : ""}>${escapeHtml(col.label)}</th>`)
    .join("");
  const section2Heading = escapeHtml(tr("二、项目任务执行明细（共 {0} 项）", { 0: analytics.tasks.length }));
  const taskCols = [
    { label: tr("编号"), num: false },
    { label: tr("任务名称"), num: false },
    { label: tr("状态"), num: false },
    { label: tr("进度"), num: true },
    { label: tr("权重"), num: true },
    { label: tr("负责人"), num: false },
    { label: tr("关联提交"), num: true },
  ]
    .map((col) => `<th${col.num ? ' class="num"' : ""}>${escapeHtml(col.label)}</th>`)
    .join("");
  const emptyTaskText = escapeHtml(tr("暂无任务记录"));
  const emptyTaskRow = `<tr><td colspan="7">${emptyTaskText}</td></tr>`;

  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" lang="${intlLocale}">
<head>
<meta charset="utf-8" />
<title>${docTitle}</title>
<style>
  body { font-family: "PingFang SC", "Microsoft YaHei", "SimSun", sans-serif; color: #0f172a; line-height: 1.55; margin: 28px; font-size: 10.5pt; }
  h1 { font-size: 18pt; color: #0f172a; border-bottom: 2px solid #0369a1; padding-bottom: 8px; margin-bottom: 12px; }
  h2 { font-size: 13pt; color: #0369a1; margin-top: 22px; margin-bottom: 8px; }
  .meta { background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 6px; margin-bottom: 14px; font-size: 9.5pt; color: #334155; }
  .note { background: #eff6ff; border-left: 4px solid #0369a1; padding: 8px 12px; margin: 12px 0; font-size: 9.5pt; color: #1e3a8a; }
  table { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 9.5pt; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
  th { background: #f1f5f9; font-weight: bold; color: #1e293b; }
  td.num, th.num { text-align: right; }
</style>
</head>
<body>
  <h1>${reportHeading}</h1>
  <div class="meta">
    <div><strong>${exportTimeLabel}</strong>${escapeHtml(exportedAt)}</div>
    <div><strong>${snapshotHeading}</strong>${snapshotMeta}</div>
    <div><strong>${summaryHeading}</strong>${summaryBody}</div>
  </div>
  <div class="note">
    <strong>${noteHeading}</strong>${noteBody}
  </div>

  <h2>${section1Heading}</h2>
  <table>
    <thead>
      <tr>
        ${memberCols}
      </tr>
    </thead>
    <tbody>${memberRows}</tbody>
  </table>

  <h2>${section2Heading}</h2>
  <table>
    <thead>
      <tr>
        ${taskCols}
      </tr>
    </thead>
    <tbody>${taskRows || emptyTaskRow}</tbody>
  </table>
</body>
</html>`;
}

export function buildExcelXmlReport(analytics: ProjectContributionAnalytics): string {
  const xmlHeader = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>`;

  const cellStr = (value: string, styleId = "Default") =>
    `<Cell ss:StyleID="${styleId}"><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`;
  const cellNum = (value: number, styleId = "Num") =>
    `<Cell ss:StyleID="${styleId}"><Data ss:Type="Number">${Number.isFinite(value) ? value : 0}</Data></Cell>`;

  const memberHeader = [
    "成员姓名",
    "正式权重(%)",
    "正式任务积分",
    "正式成果数",
    "指派任务数",
    "已完成任务数",
    "待人工确认数",
    "加权任务进度(%)",
    "GitHub 提交数",
    "代码新增行",
    "代码删除行",
    "PR 数量",
    "协作关联数",
    "综合活跃参考(%)",
  ]
    .map((h) => cellStr(tr(h), "Header"))
    .join("");

  const memberXmlRows = analytics.members
    .map(
      (m) => `<Row>
        ${cellStr(m.name)}
        ${cellNum(Number(m.formalShare.toFixed(2)))}
        ${cellNum(m.taskCredit)}
        ${cellNum(m.formalTasks.length)}
        ${cellNum(m.assignedCount)}
        ${cellNum(m.completedCount)}
        ${cellNum(m.pendingVerificationCount)}
        ${cellNum(m.weightedTaskProgress)}
        ${cellNum(m.commits)}
        ${cellNum(m.additions)}
        ${cellNum(m.deletions)}
        ${cellNum(m.pullRequests)}
        ${cellNum(m.collabRecords)}
        ${cellNum(Number(m.activityShare.toFixed(1)))}
      </Row>`,
    )
    .join("");

  const taskHeader = ["任务编号", "任务标题", "状态", "进度(%)", "权重", "负责人", "关联提交数", "已确认标准", "标准总数"]
    .map((h) => cellStr(tr(h), "Header"))
    .join("");

  const taskXmlRows = analytics.tasks
    .map(
      (t) => `<Row>
        ${cellStr(t.code ?? "—")}
        ${cellStr(t.title)}
        ${cellStr(statusLabel(t.status))}
        ${cellNum(t.progress_percent)}
        ${cellNum(t.weight)}
        ${cellStr(assigneesLabel(t))}
        ${cellNum(t.matched_commits ?? 0)}
        ${cellNum(t.criteria_confirmed ?? 0)}
        ${cellNum(t.criteria_total ?? 0)}
      </Row>`,
    )
    .join("");

  const sheetMembers = escapeXml(tr("成员贡献汇总"));
  const sheetTasks = escapeXml(tr("任务进度明细"));
  const membersTitleCell = cellStr(
    tr("{0} · 团队贡献数据分析（{1}）", { 0: analytics.projectName, 1: snapshotStatusLabel(analytics) }),
    "Title",
  );
  const membersSubtitleCell = cellStr(
    tr("导出时间：{0} | 正式权重仅以已确认正式成果为准，综合活跃参考仅供过程复盘", {
      0: new Date().toLocaleString(getIntlLocale(), { hour12: false }),
    }),
  );
  const tasksTitleCell = cellStr(
    tr("{0} · 任务分解与完成明细（共 {1} 项）", { 0: analytics.projectName, 1: analytics.tasks.length }),
    "Title",
  );

  return `${xmlHeader}
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Font ss:FontName="PingFang SC" ss:Size="11"/>
      <Alignment ss:Vertical="Center"/>
    </Style>
    <Style ss:ID="Title">
      <Font ss:FontName="PingFang SC" ss:Size="13" ss:Bold="1" ss:Color="#0369A1"/>
    </Style>
    <Style ss:ID="Header">
      <Font ss:FontName="PingFang SC" ss:Size="11" ss:Bold="1" ss:Color="#0F172A"/>
      <Interior ss:Color="#F1F5F9" ss:Pattern="Solid"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#CBD5E1"/>
      </Borders>
    </Style>
    <Style ss:ID="Num">
      <Alignment ss:Horizontal="Right" ss:Vertical="Center"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="${sheetMembers}">
    <Table>
      <Row>${membersTitleCell}</Row>
      <Row>${membersSubtitleCell}</Row>
      <Row>${memberHeader}</Row>
      ${memberXmlRows}
    </Table>
  </Worksheet>
  <Worksheet ss:Name="${sheetTasks}">
    <Table>
      <Row>${tasksTitleCell}</Row>
      <Row>${taskHeader}</Row>
      ${taskXmlRows}
    </Table>
  </Worksheet>
</Workbook>`;
}

export type ContributionExportFormat = "markdown" | "word" | "excel";

export function exportContributionReport(
  analytics: ProjectContributionAnalytics,
  format: ContributionExportFormat,
) {
  const stem = safeFileStem(analytics.projectName);
  if (format === "markdown") {
    triggerDownload(`${stem}.md`, buildMarkdownReport(analytics), "text/markdown;charset=utf-8");
    return;
  }
  if (format === "word") {
    triggerDownload(`${stem}.doc`, `\uFEFF${buildWordHtmlReport(analytics)}`, "application/msword;charset=utf-8");
    return;
  }
  triggerDownload(`${stem}.xls`, buildExcelXmlReport(analytics), "application/vnd.ms-excel;charset=utf-8");
}
