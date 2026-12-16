# 研效 PM（FlowDesk）

> 面向软件研发团队的一站式项目管理与协作平台 · 从 PRD 到可运行系统的完整起点

## 项目简介

研效 PM 以「任务」为中枢，串联需求、计划、开发、测试、发布与度量六个环节，目标是在开箱即用的流畅体验与专业级管理能力之间取得平衡，让 10–50 人的内部研发团队无需专职管理员即可完成「计划—执行—度量」闭环。本期为**私有化部署**，数据不出内网。

本仓库包含三类产物：

- **产品需求文档（PRD V1.1 已冻结）**：完整的产品定义，覆盖定位、功能需求、数据模型、接口、非功能需求与版本规划，5 项待确认事项已确认（见 PRD 第 10.2 节）。
- **MVP 技术原型**：`prototype/` 下的静态单页应用（localStorage），用于快速验证交互，保留作参考。
- **MVP 正式实现**：`server/` + `web/`，按 PRD 第 6/7 章数据模型与 REST `/v1` 接口实现的可运行前后端，零第三方依赖。

## 目录结构

```
.
├── docs/
│   └── 软件项目管理工具产品需求文档（PRD）.docx   # 完整 PRD（10 章，V1.1 已冻结）
├── prototype/                          # 静态原型（localStorage，交互参考）
│   ├── index.html
│   └── app.js
├── server/                             # 后端服务（Node 22，零第三方依赖）
│   ├── package.json
│   ├── src/
│   │   ├── server.js                   # HTTP 服务入口（127.0.0.1:3000）
│   │   ├── app.js                      # 路由 / 鉴权 / 幂等 / 统一响应与错误
│   │   ├── db.js                       # node:sqlite 建表、轻量迁移与连接（默认 server/data/flowdesk.db）
│   │   ├── seed.js                     # 演示数据播种（首次启动自动执行）
│   │   ├── state.js                    # 状态机、类型、优先级、RBAC 能力定义
│   │   ├── auth.js                     # 用户解析与项目角色校验
│   │   ├── handlers-auth.js            # 登录 / 登出 / 当前用户 / 用户列表
│   │   ├── handlers-projects.js        # 项目与成员管理、统计报表、集成密钥
│   │   ├── handlers-issues.js          # 工作项 CRUD / 状态流转 / 层级 / 评论 / 批量更新 / 标签 / 活动流
│   │   ├── handlers-notify.js          # 站内通知（@提及 / 指派 / 状态变更）与已读
│   │   ├── handlers-integrations.js    # GitHub Webhook 与通用 CI Webhook（CI 状态回写）
│   │   ├── errors.js / util.js / crypto.js / http.js
│   └── test/api.test.js                # 31 项接口测试（node:test）
├── web/                                # 前端（原生 ES Modules，无构建）
│   ├── index.html
│   ├── styles/app.css
│   └── js/
│       ├── api.js                      # fetch 封装、Bearer Token、幂等键
│       ├── ui.js                       # 公共工具与字典（状态/类型/优先级/角色）
│       ├── views-render.js             # 看板 / 列表 / 子头部 / 顶栏 / 抽屉渲染
│       ├── views-modals.js             # 新建任务 / 详情 / 项目 / 成员 / 统计报表 / 集成设置弹窗
│       └── app.js                      # 应用状态与事件绑定
└── README.md
```

## 快速开始

环境要求：**Node.js ≥ 22.5**（使用内置 `node:sqlite`，无需安装任何依赖）。

```bash
cd server
npm start
# 浏览器打开 http://127.0.0.1:3000
```

首次启动会自动创建 SQLite 数据库（`server/data/flowdesk.db`）并播种演示数据。

**演示账号**（密码均为 `demo1234`）：

| 账号 | 姓名 | 角色 |
| --- | --- | --- |
| alice | Alice · 系统管理员 | 项目管理员（admin） |
| bob | Bob | 成员（member） |
| carol | Carol | 成员（member） |
| dave | Dave | 访客（guest，只读） |

停止/重置数据：删除 `server/data/flowdesk.db*` 后重启即可重新播种。

运行接口测试：

```bash
cd server
npm test
```

## 核心功能（MVP）

| 领域 | 实现 | 对应 PRD |
| --- | --- | --- |
| 认证 | 登录换 Bearer Token（同时写 HttpOnly Cookie）、登出、`/auth/me`；scrypt 加盐哈希 | 第 8 章 |
| 项目与成员 | 项目列表/创建/编辑/删除（级联清理）；项目 Key 唯一；成员增删改角色；不能移除自己、不能降级最后一个管理员 | FR-4.1 |
| 权限 | 项目角色 admin / member / guest；访客只读；非成员访问私有项目统一 404（不泄露存在性） | 8.2 |
| 工作项 | 工作项 CRUD、软删除、Key 按项目递增（如 `CRM-9`）、负责人须为项目成员、故事点/截止日期/描述、标签（`labels`）、关联链接（`linkUrl`）、CI 状态（`ciStatus/ciUrl`） | FR-4.2 |
| 状态机 | 待办→进行中→待评审→已完成；待评审可打回、已完成可重新打开；非法流转 422（`code=42201`）并返回允许目标 | 5.3 |
| 层级 | Epic → Story → Task 父子关系，防自引用与循环，后端校验允许的父子组合；卡片内子项列表与后代进度汇总；卡片可折叠/展开子项（状态记忆在 localStorage） | FR-4.2-1 |
| 看板 / 列表 | 四列拖拽改状态，拖拽经服务端状态机校验；列表视图按层级缩进、多选复选框批量修改状态/优先级/负责人；按类型/优先级/负责人/关键字筛选，切换视图保留筛选；CI 状态标记（列表行内小圆点） | FR-4.2-3/4 |
| 批量编辑 | 列表视图勾选多项 → 批量修改状态/优先级/负责人；逐项复用单条校验，返回 `succeeded/failed` 明细 | FR-4.2-6 |
| 评论与活动流 | 评论支持 `@用户名` 提及，评论可删除（作者或管理员）；每次创建/流转/字段变更/删除均写入活动流 | FR-4.2 |
| 通知与提及 | 站内通知中心（顶栏铃铛 + 未读徽标 + 面板）：被 @ 提及、被指派、非本人变更状态时通知相关成员；点击通知标已读并跳转到对应工作项详情；支持单条/全部已读 | FR-4.4-1 |
| 统计报表 | 项目维度统计弹窗：工作项总数、已完成数、平均周期时间（创建→完成）、近 30 天每日吞吐柱图、按状态/按类型分布 | FR-4.6-2 |
| 接口规范 | `/v1` 前缀、统一响应 `{code:0,data,total?,meta?}`、统一错误 `{code,message,details}`、HTTP 语义化状态码、分页 | 7.1 |
| 幂等 | 写操作支持 `Idempotency-Key` 请求头，重复请求回放首次响应 | 7.4 |
| 优先集成 | GitHub Webhook（push / pull_request / check_run / check_suite / status / ping，按提交或 PR 文本中的 `KEY-编号` 关联工作项）与通用 CI Webhook（`{keys, status, url, note}`）；CI 通过/失败/构建中回写工作项并在看板卡片、列表行、详情顶部横幅展示；项目级密钥可在「集成设置」查看与重置。本期不实现 IM 渠道 | 4.8 / FR-4.8-1/2 |

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/auth/login` | 登录，返回 token 与用户信息 |
| POST | `/v1/auth/logout` | 登出 |
| GET | `/v1/auth/me` | 当前登录用户 |
| GET | `/v1/users` | 用户列表 |
| GET | `/v1/meta` | 状态/类型/优先级/角色/流转规则字典 |
| GET/POST | `/v1/projects` | 项目列表 / 新建项目 |
| GET/PATCH/DELETE | `/v1/projects/:id` | 项目详情 / 修改 / 删除（仅 admin，级联清理） |
| GET/POST | `/v1/projects/:id/members` | 成员列表 / 添加成员 |
| PATCH/DELETE | `/v1/projects/:id/members/:uid` | 改角色 / 移除成员 |
| GET | `/v1/projects/:id/issues` | 工作项列表（筛选/分页，含顶层父项的 children） |
| GET | `/v1/projects/:id/report` | 项目统计报表（按状态/类型分布、平均周期时间、近 30 天吞吐） |
| GET | `/v1/projects/:id/activities` | 项目活动流 |
| GET/POST | `/v1/projects/:id/integration` · `/integration/reset` | 查看集成配置（GitHub/Webhook 地址与密钥，仅 admin）/ 重置密钥 |
| POST | `/v1/issues` | 新建工作项（状态/层级/负责人校验，支持 `labels`） |
| POST | `/v1/issues/batch` | 批量更新：`{ ids: [1..200], patch: { status?, priority?, assigneeId?, type? } }`，返回 `{ succeeded, failed }` |
| GET/PATCH/DELETE | `/v1/issues/:id` | 工作项详情（含父项/子项/评论/活动）/ 修改（含状态流转、标签）/ 软删除 |
| POST | `/v1/issues/:id/comments` | 发表评论（正文或 `mentions` 数组中的 `@用户名` 产生提及通知） |
| DELETE | `/v1/issues/:id/comments/:cid` | 删除评论（作者本人或项目管理员） |
| GET | `/v1/notifications` | 我的通知（`?unread=1` 仅未读、`?limit=`），返回 `{ list, unread }` |
| POST | `/v1/notifications/:id/read` · `/read-all` | 单条已读 / 全部已读 |
| POST | `/v1/integrations/github/:projectId` | GitHub Webhook 入口（`X-FlowDesk-Token` 校验项目密钥，可留空不校验） |
| POST | `/v1/integrations/webhook/:projectId` | 通用 CI Webhook 入口：`{ keys: ["CRM-1"], status: "success\|failure\|pending", url?, note? }`（或 `text` 中解析 Key） |

成功响应示例：`{ "code": 0, "data": { ... } }`；错误响应示例：`{ "code": 42201, "message": "状态机拦截：「待办」不能直接流转到「已完成」", "details": { "from": "todo", "to": "done", "allowed": ["in_progress"] } }`。

## 集成说明（GitHub / CI → 工作项）

项目管理员点击顶栏「集成设置」（闪电图标）可查看本项目的两个 Webhook 地址与密钥（`X-FlowDesk-Token`，可随时重置）。

**通用 CI Webhook**：任意 CI 系统在构建结束后调用，按 `KEY-编号` 回写工作项的 CI 状态（`success` 通过 / `failure` 失败 / `pending` 构建中）：

```bash
curl -X POST http://127.0.0.1:3000/v1/integrations/webhook/1 \
  -H "Content-Type: application/json" \
  -H "X-FlowDesk-Token: <项目密钥>" \
  -d '{"keys":["CRM-1"],"status":"failure","url":"https://ci.example.com/build/12","note":"单元测试失败"}'
```

**GitHub Webhook**：在仓库 Settings → Webhooks 中填入「GitHub Webhook 地址」，Content type 选 `application/json`，Secret 填项目密钥。推送的 `push`（提交信息）、`pull_request`（标题+描述）、`check_run / check_suite`（conclusion + head_commit）、`status` 事件都会扫描文本中的 `KEY-编号`（如 `CRM-1`）并自动关联工作项；`ping` 事件用于连通性校验。CI 结论会更新 `ciStatus/ciUrl` 并写入活动流；匹配不到任何 Key 时返回 `{ ok: true, matched: [], missed: [] }`，不会报错。

## 技术说明

- **后端**：Node.js 22 内置 `node:http` + `node:sqlite`（`DatabaseSync`），零第三方依赖；scrypt 密码哈希；Bearer Token（24 字节随机 hex）与 HttpOnly Cookie 双通道；软删除与幂等键均落库。
- **前端**：原生 ES Modules，无框架、无构建，由后端静态托管；所有写操作携带 `Idempotency-Key`；状态机字典来自 `/v1/meta`，前后端规则一致。
- **数据**：默认 `server/data/flowdesk.db`，可通过环境变量 `FLOWDESK_DB` 指定路径。

## 路线图

- **MVP**：项目、任务核心、看板/列表、评论通知、基础权限、状态机与层级、标签、批量编辑、站内通知与提及、统计报表、GitHub / CI Webhook 集成（当前实现覆盖）
- **V1.1**：迭代、燃尽图、甘特依赖、Wiki 文档
- **V2**：精细权限、审计、SSO、自定义字段/工作流、开放 API、插件

详见 PRD 第 9 章（周期：MVP 1 个月 / V1.1 1.5 个月 / V2 2 个月）。

## 许可证

MIT
