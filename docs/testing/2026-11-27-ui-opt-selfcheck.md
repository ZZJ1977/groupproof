# 2026-11-27 GroupProof 8 项 UI 优化与 Debug 自检报告

- **仓库**：`/Users/motasy_delay/GroupProof-team/groupproof-final`（分支 `refactor/structure`）
- **基线提交**：`8b13ca0`（tag `checkpoint-pre-opt-2026-11-27`，已保存此前工作区进度，未修改 `groupproof` 目录，未推送远端）
- **设计基调**：浅色模式（白色基底 + 蓝色主交互色 `--gp-action` / `--ux-accent` + 轻度 `.gp-rainbow-ring` 彩虹流光边框）；保留现有业务功能与数据契约。

## 一、8 项优化与修复明细

1. **教师端班级顶栏邀请码冲突优化（Lucian `Alerts & Feedback · #435`）**
   - 变更文件：`shared/components/lux/CopyInviteToast.tsx`、`shared/components/lux/CopyInviteToast.css`、`teacher/components/TeacherClassLayout.tsx`
   - 做法：移除顶栏裸露的长串 `{invite_code}` 文本，替换为紧凑的“复制邀请码 / Copy invite code”胶囊按键（带 `.gp-rainbow-ring`）；点击复制后在右下角以 `#435` 弹簧叠卡队列（最多 3 条、悬停展开并暂停倒计时、进度条、横向划动关闭、`×` / `Esc` 关闭）提示成功，并附“管理邀请码”按钮打开原有 `InviteCodeCard` 弹窗。
   - 验证：英文/简体中文在 `1440×900` 与 `375×812` 下顶栏邀请码按钮与 `<MorphNav>` 零重叠。

2. **教师端 `/home` 英文模式剩余中文与 `ended` 徽标修复**
   - 变更文件：`admin/pages/GovernanceApiPages.tsx`、`shared/components/common.tsx`、`shared/i18n/catalog/en.ts`、`shared/i18n/catalog/zh-Hant.ts`、`shared/i18n/messages/{en,zh-Hans,zh-Hant}.json`
   - 做法：`MyAccessRequests` 与 `ApplicantPanel` 接入 `useUiText()` 覆盖全部标题、标签、选项、反馈与空状态文案；`StatusBadge` 的 `toneByStatus` 与 `common.status` 补充 `ended`（`Ended` / `已结束` / `已結束`），消除英文模式下显示 `"common.status.ended"` 及 `MISSING_MESSAGE` 报错。

3. **学生端与注册步骤流统一优化（Lucian `Menus & Tabs · #042`）**
   - 变更文件：`shared/components/lux/StepWizard.tsx`、`shared/components/lux/StepWizard.css`、`shared/auth/LoginPage.tsx`、`shared/auth/RegistrationProfilePage.tsx`、`shared/components/account-shell.tsx`、`student/courses/CoursesApiPages.tsx`、`student/projects/ProjectsApiPages.tsx`、`student/review/AcceptanceApiPage.tsx`
   - 做法：统一抽取响应式的 `#042` 步骤指示条（蓝色进度连线 `scaleX`、完成圆点自动勾号绘制、当前步骤蓝色光环、方向性内容滑动 `StepPane`、完成徽标 `StepSuccessBadge`），覆盖注册弹窗 2 步、资料完善 3 步、账号步骤壳层 4 步（保留 `.gp-stage-row` 等回归选择器）、加入课程 3 步、创建项目向导 3 步与任务验收 2 步。

4. **教师端快速搜索空输入默认显示 3 条最近访问**
   - 变更文件：`teacher/components/TeacherQuickSwitcher.tsx`
   - 做法：按 `userId` 在 `localStorage`（`gp-teacher-recent-searches:${userId || "anon"}`）持久化最近 3 条访问记录；无输入时仅展示最多 3 条“最近访问”（冷启动兜底 3 个常用入口：教师工作台 / 我的班级 / 待办通知）；输入关键词后保持全量检索班级、课程模块、在班学生与快捷入口（含 `#429` 弹簧高亮滑块）。

5. **学生组队广场 — 未组队学生池纵向矩形卡片**
   - 变更文件：`teacher/pages/TeamPlazaApiPage.tsx`、`teacher/components/lux/TeamMatrixCard.css`
   - 做法：左侧 `ungrouped-pool-dropzone` 纵向延伸，未组队学生以圆角矩形卡片仅展示左侧渐变圆角首字母头像 + 右侧“姓名 / 学号”上下布局（去除状态徽标、拖拽抓手与内联 `<select>` 杂讯）；保留整卡拖拽进组及点击打开队伍分配菜单。

6. **学生组队广场 — 横向可展开队伍矩阵、队长皇冠与“只可加入不可移出”约束（Lucian `Sections & Content · #424`）**
   - 变更文件：`teacher/pages/TeamPlazaApiPage.tsx`、`teacher/components/TeamCard.tsx`、`teacher/components/StudentEntity.tsx`、`teacher/components/lux/TeamMatrixCard.css`
   - 做法：右侧队伍采用横向矩阵网格（`sm:grid-cols-2 2xl:grid-cols-3`）；每张队伍卡默认收起仅显示项目/队伍名、人数徽标与 `#424` `+ / -` 圆形开关，点击平滑展开成员列表；队长恒排第一位并带金色皇冠 `Crown` 标记；禁用所有把已有组员移回未组队池的拖放、下拉与突变调用（花名册侧栏同步禁用已组队学生拖出，点击查看学生档案不变）。

7. **登录页登录表单重构（Lucian `Sign-in & Sign-up · #403`）**
   - 变更文件：`shared/auth/lux/LoginForm403.tsx`、`shared/auth/lux/LoginForm403.css`、`shared/auth/LoginPage.tsx`
   - 做法：保留左侧 `ParticleWordmark`、Google 登录、忘记密码与注册弹窗，将账号密码表单升级为 `#403`：浮动标签（聚焦/有值/自动填充平滑上浮）、动态眨眼密码显隐切换（`.lid`/`.lash`）、错误抖动与红色下划线扫描（连续失败仍可重复触发）、以及提交后收缩为加载圆圈并化为绿色勾号圆的 `u403-go` 按钮。

8. **学生端与教师端右上角个人中心菜单重构（Lucian `Menus & Tabs · #408`）**
   - 变更文件：`shared/components/lux/AccountMenu408.tsx`、`shared/components/lux/AccountMenu408.css`、`shared/components/workspace-shell.tsx`
   - 做法：在通用 `WorkspaceShell` 中用 `#408` 圆形首字母头像触发器（含在线绿点与 `.gp-rainbow-ring`）及右对齐弹簧下拉菜单替换原 `<DropdownMenu>`，支持分段延迟上浮动画、方向键 / `Home` / `End` / `Esc` 焦点恢复与路由变化自动收起。

## 二、工程与真实浏览器验证结果

- **静态检查与构建（全部在最后一次编辑后通过）**：
  - `npm run lint` → 退出码 `0`
  - `npm run typecheck` → 退出码 `0`
  - `npm run check:i18n` → 退出码 `0`（`1244` 键三语对齐）
  - `npm run build` → 退出码 `0`（Next.js `15.5.27`，`6/6` 静态页面）
  - `CHECK_HTTP=1 npm run check:routes` → 退出码 `0`（`56` 设计页 + `/projects`、`/admin`）
  - 源码合规检查：`20/20` Lucian 组件与样式文件顶部均保留 `Lucian UX/UI Prompt #ID · MIT License` 署名，`light-dark(` 使用为 `0`。
- **Playwright 真实浏览器交互验证（`15/15` 通过）**：
  - 覆盖 `/login`（`1440×900` 与 `375×812`，中英文、浮动标签、显隐密码、错误抖动、`prefers-reduced-motion: reduce`）、教师端 `/home` 英文全量翻译与 `Ended` 状态徽标、`AccountMenu408`（教师/学生及键盘导航）、教师班级顶栏 `#435` 邀请码复制悬浮叠卡、`TeacherQuickSwitcher` 空输入 3 条最近访问、组队广场纵向池与 `#424` 横向矩阵（含 `375px` 零溢出）、学生端 `/courses/join` 与 `/register/profile` 的 `#042` 步骤流。
  - **已发现并已修复的问题**：首轮验证发现 `<StatusBadge status="ended" />` 缺少 `common.status.ended` 词条导致英文首页出现 `common.status.ended` 与 `MISSING_MESSAGE`；已在 `shared/i18n/messages/{en,zh-Hans,zh-Hant}.json` 补齐并在回归检查中确认清零。
  - **受环境数据限制未现场实操的分支**：测试教师账号当前班级中未组队池为空（`poolCount=0`）、`b-student2` 尚无已创建项目且 `b-student1` 当日登录触发限流，故 `PoolStudentCard` 有学生态、`TeamCard` 队长皇冠与 `AcceptanceApiPage` 步骤条以静态类型/构建及源码路径检查兜底，建议在后续验收中造 1 名未组队学生后现场拖入/点击分配确认。
