/**
 * 接班办理（逐项签收）领域类型。
 *
 * 一张交班单（handover 行）拆成多条「交接事项」，接班人按项签收：
 * 待领 → 已接收 → 已完工。每条事项持有独立身份 itemUid，
 * 凭据（测量 / 现场见证）与状态事件都挂到具体事项上，
 * 因此同名事项不会被一次签字连带接走，补传也只能改到具体那一项。
 */

/** 交接事项的状态流转 */
export type HandoverItemStatus = '待领' | '已接收' | '已完工'

/** 凭据种类：实测数据 / 现场见证 */
export type HandoverEvidenceType = '测量' | '见证'

/** 凭据状态 */
export type HandoverEvidenceStatus = '待采纳' | '已采纳' | '已驳回'

/** 凭据：一次复测测量或一次现场见证 */
export type HandoverEvidence = {
  evidenceId: string
  /** 指到原班具体事项的稳定身份，而不是按事项名称模糊匹配 */
  itemUid: string
  sheetId: number
  type: HandoverEvidenceType
  /** 实测值（测量类凭据），例如泵口压力读数 */
  measuredValue: string
  /** 凭据摘要：照片编号、见证说明等 */
  summary: string
  /** 出具该凭据的班次（白班 / 夜班 / 早班） */
  ownerShift: string
  /** 实际到场 / 出具人员 */
  operator: string
  createdAt: number
  status: HandoverEvidenceStatus
  adoptedAt: number | null
  /** 同一次实物复测的去重身份：同一 physicalMeasureId 只能被采纳结算一次 */
  physicalMeasureId: string
  /** 该凭据是否已用于某事项的结算（同一趟复测不能结算两趟） */
  settled: boolean
  settledItemUid: string | null
  /** 现场见证资格：只有持资格的人员出具的见证才能补齐见证缺口 */
  witnessQualified: boolean
}

/** 状态流转 / 责任变更事件 */
export type HandoverEvent = {
  eventId: string
  itemUid: string
  sheetId: number
  type: HandoverOpType
  fromStatus: HandoverItemStatus | null
  toStatus: HandoverItemStatus | null
  operator: string
  shift: string
  at: number
  note: string
  /** 幂等键：同一客户端操作重放时只落一次事件 */
  idempotencyKey: string
}

/** 交接事项：交班单里的一个可逐项签收条目 */
export type HandoverItem = {
  /** 原班登记时分配的稳定唯一身份 */
  itemUid: string
  sheetId: number
  /** 单据内序号（第一项 / 第二项 / 第三项） */
  seq: number
  title: string
  detail: string
  /** 交出班（原班） */
  fromShift: string
  /** 当前责任班：未被接走前仍是原班，接走后变为接入班 */
  ownerShift: string
  status: HandoverItemStatus
  /** 原班留的凭据摘要（切换回原班视图时查看） */
  originalEvidence: string
  /** 原班是否还需要重跑现场（补回的测量被采纳后解除） */
  originalReworkRequired: boolean
  /** 现场见证是否仍欠一次 */
  witnessPending: boolean
  /** 当前持有补见证资格的人员（空表示无人持资格，不能立即再派） */
  witnessHolder: string
  /** 最终采纳的测量凭据（决定采纳了哪次测量） */
  adoptedMeasureId: string | null
  /** 采纳的现场见证凭据 */
  adoptedWitnessId: string | null
  /** 接收签收人 */
  receivedBy: string | null
  receivedAt: number | null
  completedBy: string | null
  completedAt: number | null
  /** 班长再派记录 */
  redispatchedTo: string | null
  redispatchedAt: number | null
}

export type HandoverOpType =
  | '登记事项'
  | '签收接领'
  | '补传凭据'
  | '采纳凭据'
  | '完工登记'
  | '班长再派'
  | '恢复办理'

/** 领域执行上下文：时间与序号由外部注入，保证纯函数可测 */
export type HandoverContext = {
  now: number
  operator: string
  shift: string
  idempotencyKey: string
  nextEventId: () => string
}

export type HandoverResult<T = unknown> = {
  ok: boolean
  message: string
  /** 命中幂等（重复提交），未产生新的状态变更 */
  duplicated?: boolean
  data?: T
}

/** 事项状态在时间线上的顺序 */
export const ITEM_STATUS_FLOW: HandoverItemStatus[] = ['待领', '已接收', '已完工']

export function isTerminal(status: HandoverItemStatus): boolean {
  return status === '已完工'
}
