# 巡检随手记

巡检员在厂区离线记录设备检查、隐患拍照和读数抄表，回到办公区后核对本机留存的巡检日志。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 巡检区域 | `area` | 巡检区域 | 区域编号、区域名称、所属厂区 |
| 巡检路线 | `route` | 巡检路线 | 路线名称、起始点位、终点点位 |
| 设备清册 | `equipment` | 设备 | 设备编号、设备名称、型号规格 |
| 签到记录 | `checkin` | 签到记录 | 签到时间、签到位点、巡检人员 |
| 读数抄表 | `reading` | 读数记录 | 抄表时间、仪表编号、当前读数 |
| 缺陷登记 | `defect` | 缺陷记录 | 发现时间、缺陷部位、严重等级 |
| 现场拍照 | `photo` | 照片索引 | 拍摄时间、拍摄对象、所在区域 |
| 温度记录 | `temp` | 温度记录 | 测量时间、测点位置、温度数值 |
| 振动检测 | `vibration` | 振动检测 | 检测时间、测点编号、振动值 |
| 润滑记录 | `lubrication` | 润滑记录 | 润滑时间、润滑点号、油脂型号 |
| 清洁记录 | `clean` | 清洁记录 | 清洁时间、清洁对象、清洁方式 |
| 备件核对 | `spare` | 备件核对 | 核对时间、备件编号、账面数量 |
| 工具借还 | `tool` | 工具借还 | 工具编号、借出时间、借出人员 |
| 随手笔记 | `note` | 随手笔记 | 记录时间、记录地点、简要描述 |
| 离线草稿 | `draft` | 离线草稿 | 草稿标题、创建时间、关联区域 |
| 日志复核 | `review` | 日志复核 | 记录编号、复核人员、复核意见 |
| 巡检日报 | `report` | 巡检日报 | 日报日期、巡检区域、异常项数 |
| 班次交接 | `handover` | 班次交接 | 交出人员、接班人员、未完成项 |
| 接班办理（逐项签收） | `handover-takeover` | 交接事项 | 事项身份、责任班、状态流转、测量/见证凭据 |
| 告警推送 | `alert` | 告警推送 | 告警级别、告警内容、涉及设备 |
| 巡检汇总 | `bundle` | 巡检汇总 | 汇总日期、覆盖区域、完成率 |

## 接班办理（逐项签收）

原手机端只列交班单的未完成项，接班人无法逐项签收。`/handover-takeover` 新增接班办理，
把一张交班单拆成带稳定身份（`itemUid`）的交接事项，交出班与接入班的待办随每一项的签收更新：

- **逐项签收**：状态按 `待领 → 已接收 → 已完工` 流转，签收只作用于指定事项身份。
  同名事项各自独立，接第二项不会连带接走同名的第三项；未签事项仍挂在原班名下继续办理。
- **交接详情页**：时间线展示每项的待领 / 接收 / 完工流转，并可在「原班留存 / 接班办理」
  之间切换，查看原班当时留下的凭据。
- **补传不归档**：补传测量 / 见证只更新该事项的责任字段，不推动事项状态、不提前归档整单；
  办到一半换班，未交清（非已完工）事项可恢复继续办理，整单全部完工才结清。
- **凭据规则**：同一次实物复测（`physicalMeasureId`）只能采纳结算一次，不能结算两趟；
  补回测量被采纳后原班不必重跑现场。现场见证须由持资格人员出具，欠见证会拦住完工。
- **班长再派核对**：可核对谁还持有补见证资格、能否立即再派、最终采纳了哪次测量。
- **离线与幂等**：所有写操作同步落本地存储并入离线队列，断网时已领到的工作可继续办理；
  操作携带幂等键，断线重发 / 队列重放只保留首次签收。

代码位置：领域纯函数 `frontend/src/domain/handover-takeover/`，
本地服务 `frontend/src/api/handover-service.ts`，种子故事 `frontend/src/data/handover-seed.ts`，
独立存储键 `patrol-notes:handover-takeover`（清除它即可回到接班示例数据）。
测试：`cd frontend && npm run test:takeover`（13 条领域规则 + 7 条服务层端到端用例）。

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `patrol-notes:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage，确认的日志存于 IndexedDB。支持定位、离线重开及 JSON 导出，数据按设备及站点保留。
