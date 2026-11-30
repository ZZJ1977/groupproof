# GroupProof English (`en`) UI Localization Audit

- **Target Repository**: `/Users/motasy_delay/GroupProof-team/groupproof-final`
- **Audit Scope**: All 12 video-demo showcase routes (`/login`, Student `/home`, `/projects/new`, `/projects/[id]`, `/projects/[id]/tasks`, `/projects/[id]/github`, `/projects/[id]/evidence`, `/projects/[id]/tasks/[tid]/verification`, `/projects/[id]/contribution`, `/projects/[id]/reports`, Teacher `/teacher/dashboard`, `/teacher/courses/[id]`, `/groups`, `/actions`, `/projects`, `/staff`) plus shared shell/layout/auth components (`shared/components/`, `shared/auth/`, `shared/daily-inbox/`, `app/`).
- **Locale Architecture**:
  1. `next-intl` JSON bundles (`shared/i18n/messages/{zh-Hans,zh-Hant,en}.json`) — **1,244 keys**, 100% consistent across all 3 locales (`npm run check:i18n` passes). Zero Han characters found in `shared/i18n/messages/en.json`.
  2. Custom JSX runtime + `tr()` source-text catalog (`shared/i18n/jsx-runtime.ts` → `localizeProps()` → `translateText()` via `shared/i18n/catalog/en.ts`).

---

## 1. Findings & Fixes Applied (`shared/i18n/catalog/en.ts`)

Running a TypeScript AST audit across `student/`, `teacher/`, and `shared/` (excluding `shared/legacy-mock/` and `admin/`) revealed **799 unique static Chinese string literals / JSX text nodes** missing from `shared/i18n/catalog/en.ts`. Many of these directly affected showcase routes:

| Area | Missing Strings Fixed | Affected Showcase Routes |
| --- | ---: | --- |
| `shared/components/workspace-shell.tsx` & `shared/daily-inbox/DailyApiPages.tsx` | 6 | Student `/home` ("All Projects", "Classes & Team Plaza", "View Activity →", "New Project") |
| `student/execution/ActivityApiPages.tsx`, `GithubStatsChart.tsx`, `FeishuCollaborationInsights.tsx` | ~112 | `/projects/[id]/github`, `/collaboration` (filter tabs, AI summary headings, branch selectors, chart legends) |
| `student/execution/EvidenceApiPage.tsx`, `ProjectFilesApiPage.tsx`, `FileUploadForm.tsx`, `FilePreviewContent.tsx` | ~96 | `/projects/[id]/evidence`, `/files` (adopt candidate evidence, SHA-256 verification labels, version actions) |
| `student/execution/TaskCriteriaPanel.tsx`, `TaskVerificationPanel.tsx`, `ExecutionApiPage.tsx`, `student/review/AcceptanceApiPage.tsx` | ~140 | `/projects/[id]/tasks/[tid]/verification` (AI criterion status pills, mandatory owner confirmation banners & forms) |
| `student/review/ContributionApiPage.tsx`, `ContributionCharts.tsx`, `ContributionWeek7Panel.tsx`, `contribution-export.ts` | ~175 | `/projects/[id]/contribution` (Formal Weight vs Active Reference toggle, 5-dim chart labels, 0% commit-spam notice, Freeze Snapshot) |
| `student/review/ReportApiPage.tsx` | ~134 | `/projects/[id]/reports` (7-chapter headings, AI authoring status steps, MD/DOCX/PDF export menu, TOC, review drawer) |
| Other student/API modules (`RiskApiPage.tsx`, `CourseRulesApiPage.tsx`, `c-*.ts`, `c-storage-upload.ts`) | ~124 | Auxiliary views, error messages, upload validation errors |

- **Action Taken**: Added **787 curated English entries** to `/Users/motasy_delay/GroupProof-team/groupproof-final/shared/i18n/catalog/en.ts` (bringing `catalog/en.ts` from `4,541` to `5,328` entries).
- **Verification**:
  - `npm run check:i18n`: **PASS** (`zh-Hans / zh-Hant / en`, `1,244` keys, parameters and plural structures verified).
  - AST static scan after update: **0 remaining untranslated static UI strings** across all showcase TSX/TS files.

---

## 2. Intentional Non-Translations (Left Unchanged by Design)

The remaining 13 static Chinese strings detected by AST in `student/`, `teacher/`, and `shared/` fall into intentional non-UI or self-name categories:

1. `shared/components/language-switcher.tsx:22-23` — `"简"` and `"繁"`: Compact native locale badges inside LanguagePicker `#448` (each language displays its own native self-name per §8.1).
2. `teacher/components/WhitelistManagerDialog.tsx:31-48, 203` — `HEADER_TOKENS` CSV column parser aliases (`"名字"`, `"學生姓名"`, `"學號"`, `"郵箱"`, etc.) and CSV import example placeholder.
3. `student/review/contribution-export.ts:80` — Markdown export helper body line (only invoked on `.md` file download, not DOM UI).
4. Existing internal keys in `catalog/en.ts` (`"settings-危险操作"`, `"useAccountSession 必须在 AccountShell 内使用"`, `"工作区数据不是对象"`, `"工作区数据缺少集合 {0} 或其不是数组"`): DOM ID / thrown `Error` strings left untouched so no DOM ID or error contract changes.

---

## 3. Runtime Dynamic & Component-Prop Coverage (`shared/i18n/tr.ts`, `shared/i18n/localize-props.ts`)

Following the initial dry-run verification (#13), coordinator expanded ownership to `shared/i18n/tr.ts` and `shared/i18n/localize-props.ts` so all remaining template literals and backend strings render cleanly in `en` without modifying `.tsx` pages or `services/api/`:

- `shared/i18n/localize-props.ts`: Extended prop translation to `COMPONENT_ATTRS` (`label`, `title`, `placeholder`, `aria-label`) on React custom components (e.g., `<StatusBadge label={...} />`), keeping `zh-Hans`/`zh-Hant` behavior untouched.
- `shared/i18n/catalog/en.ts`: Added 12 static backend & criterion status entries (`存在未关闭的高风险条目`, `存在未关闭的中风险条目`, `只有负责人可以开始这个任务`, `这个状态由提交和验收流程改变`, etc. — total `5,340` entries).
- `shared/i18n/tr.ts`: Added `translateEnDynamic()` regex fallback inside `translateText()` (active ONLY when `activeLocale === "en"` and exact catalog lookup misses), covering all dynamic patterns across the 15 showcase routes (`判断：...`, `确认 X/Y`, `N 次提交`, `N 条 · M 结论`, `共 N 项结论`, `草稿/已冻结/待重算 (vN)`, `仓库文件与开发活动上次同步 ...`, `YYYY-MM-DD 至 YYYY-MM-DD`, `已完整覆盖全部 N 次提交的代码行统计（已排除 Bot）。`, `... · 课程小组项目结项报告`, `... 申请加入班级`, `「...」任务状态更新为 ...`, `查看证据 (vN)`, `...: N 项 (P%)`, task criterion badges, etc.).
- Verified with `npm run check:i18n` (exit 0), `npm run typecheck` (exit 0), and live `translateText()` unit assertions in `en` & `zh-Hans`.
