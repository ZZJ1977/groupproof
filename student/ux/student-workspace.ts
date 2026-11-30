import { tr } from "@/shared/i18n/tr";

export type ProjectNavItem = {
  label: string;
  href: string;
  iconKey: string;
};

export type ProjectNavGroup = {
  id: "overview" | "plan" | "collaborate" | "review" | "settings";
  label: string;
  items: ProjectNavItem[];
};

export function projectNavGroups(projectId: string): ProjectNavGroup[] {
  const base = `/projects/${projectId}`;
  return [
    {
      id: "overview",
      label: "overviewGroup",
      items: [{ label: "overview", href: base, iconKey: "folder" }],
    },
    {
      id: "plan",
      label: "planGroup",
      items: [
        { label: "requirements", href: `${base}/requirements`, iconKey: "fileText" },
        { label: "tasks", href: `${base}/tasks?view=tree`, iconKey: "listTree" },
        { label: "milestones", href: `${base}/milestones`, iconKey: "fileCheck" },
      ],
    },
    {
      id: "collaborate",
      label: "collaborateGroup",
      items: [
        { label: "GitHub", href: `${base}/github`, iconKey: "gitBranch" },
        { label: "collaboration", href: `${base}/collaboration`, iconKey: "messageSquare" },
        { label: "files", href: `${base}/files`, iconKey: "folder" },
        { label: "discussions", href: `${base}/discussions`, iconKey: "messageSquare" },
      ],
    },
    {
      id: "review",
      label: "reviewGroup",
      items: [
        { label: "evidence", href: `${base}/evidence`, iconKey: "shieldCheck" },
        { label: "contribution", href: `${base}/contribution`, iconKey: "users" },
      ],
    },
  ];
}

export type SetupCardStatus = "not_started" | "in_progress" | "complete" | "required" | "unavailable" | "attention";
export type SetupCardId = "details" | "members" | "github" | "feishu" | "materials" | "requirements" | "conflicts" | "baseline" | "plan";

export type SetupCardInput = {
  projectId: string;
  kind: "independent" | "course";
  detailsComplete: boolean;
  memberCount: number;
  githubBindings: number;
  feishuBindings: number;
  materialCount: number;
  requirementCount: number;
  moduleCount: number;
  unresolvedConflictCount: number;
  baselineStarted: boolean;
  baselineFrozen: boolean;
  hasPlan: boolean;
  githubRequired?: boolean;
  githubAvailable?: boolean;
  feishuAvailable?: boolean;
};

export type SetupCard = {
  id: SetupCardId;
  title: string;
  description: string;
  href: string;
  actionLabel: string;
  status: SetupCardStatus;
  required: boolean;
};

function integrationStatus(count: number, available: boolean, required: boolean): SetupCardStatus {
  if (!available) return "unavailable";
  if (count > 0) return "complete";
  return required ? "required" : "not_started";
}

export function buildSetupCards(input: SetupCardInput): SetupCard[] {
  const base = `/projects/${input.projectId}`;
  const course = input.kind === "course";
  const cards: SetupCard[] = [
    {
      id: "details",
      title: tr("项目信息"),
      description: input.detailsComplete ? tr("名称和项目说明已就绪。") : tr("补充项目说明、类型和时间安排。"),
      href: `${base}/setup#project-details`,
      actionLabel: input.detailsComplete ? tr("查看设置") : tr("完善信息"),
      status: input.detailsComplete ? "complete" : course ? "required" : "in_progress",
      required: course,
    },
    {
      id: "members",
      title: tr("项目成员"),
      description: input.memberCount > 1 ? tr("已有 {0} 位成员。", { 0: input.memberCount }) : tr("当前为个人项目，可随时邀请协作者。"),
      href: `${base}#project-members`,
      actionLabel: tr("管理成员"),
      status: input.memberCount > 0 ? "complete" : "required",
      required: true,
    },
    {
      id: "github",
      title: tr("GitHub 仓库"),
      description: input.githubBindings > 0 ? tr("已连接 {0} 个仓库。", { 0: input.githubBindings }) : tr("绑定仓库后同步提交、PR 和 CI 活动。"),
      href: `${base}/settings#github-integration`,
      actionLabel: input.githubBindings > 0 ? tr("管理 GitHub 仓库") : tr("绑定 GitHub 仓库"),
      status: integrationStatus(input.githubBindings, input.githubAvailable !== false, course && input.githubRequired === true),
      required: course && input.githubRequired === true,
    },
    {
      id: "feishu",
      title: tr("飞书群聊"),
      description: input.feishuBindings > 0 ? tr("已连接 {0} 个群聊。", { 0: input.feishuBindings }) : tr("接入项目群，沉淀可追溯的协作记录。"),
      href: `${base}/settings#feishu-integration`,
      actionLabel: input.feishuBindings > 0 ? tr("管理飞书群") : tr("接入飞书群"),
      status: integrationStatus(input.feishuBindings, input.feishuAvailable !== false, false),
      required: false,
    },
    {
      id: "materials",
      title: tr("项目资料"),
      description: input.materialCount > 0 ? tr("已保存 {0} 份可追溯资料。", { 0: input.materialCount }) : tr("添加课程要求、需求说明或项目文件。"),
      href: `${base}/setup#project-materials`,
      actionLabel: input.materialCount > 0 ? tr("查看资料") : tr("添加资料"),
      status: input.materialCount > 0 ? "complete" : "not_started",
      required: false,
    },
    {
      id: "requirements",
      title: tr("需求与模块"),
      description: input.requirementCount > 0 && input.moduleCount > 0
        ? tr("已整理 {0} 条需求和 {1} 个模块。", { 0: input.requirementCount, 1: input.moduleCount })
        : tr("手动整理需求，或从资料中辅助提取。"),
      href: `${base}/requirements`,
      actionLabel: input.requirementCount > 0 ? tr("管理需求") : tr("开始整理"),
      status: input.requirementCount > 0 && input.moduleCount > 0 ? "complete" : course ? "required" : "not_started",
      required: course,
    },
  ];

  if (input.unresolvedConflictCount > 0) {
    cards.push({
      id: "conflicts",
      title: tr("待处理冲突"),
      description: tr("{0} 项资料内容需要确定采用版本。", { 0: input.unresolvedConflictCount }),
      href: `${base}/requirements?section=conflicts`,
      actionLabel: tr("处理冲突"),
      status: "attention",
      required: course,
    });
  }

  cards.push(
    {
      id: "baseline",
      title: tr("需求基线"),
      description: input.baselineFrozen
        ? tr("正式需求版本已经冻结。")
        : course ? tr("课程项目需由团队确认正式需求范围。") : tr("需要正式版本时，可选择冻结当前需求。"),
      href: `${base}/requirements?section=baseline`,
      actionLabel: input.baselineFrozen ? tr("查看基线") : input.baselineStarted ? tr("继续确认") : tr("查看基线选项"),
      status: input.baselineFrozen ? "complete" : input.baselineStarted ? "in_progress" : course ? "required" : "not_started",
      required: course,
    },
    {
      id: "plan",
      title: tr("任务计划"),
      description: input.hasPlan ? tr("任务结构已经建立。") : tr("拆分任务、负责人、里程碑和验收标准。"),
      href: `${base}/tasks?view=plan`,
      actionLabel: input.hasPlan ? tr("查看计划") : tr("制定计划"),
      status: input.hasPlan ? "complete" : "not_started",
      required: false,
    },
  );
  return cards;
}
