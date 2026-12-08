/**
 * 接班逐项签收的纯函数领域引擎。
 *
 * 这里不接触 localStorage / IndexedDB / Vue，所有状态变更都以
 * 「入参数组 + 上下文 → 新数组 + 事件」的方式表达，方便离线重放与单元测试。
 * 持久化与幂等键落盘由 api/handover-service.ts 负责。
 */
import {
  ITEM_STATUS_FLOW,
  type HandoverContext,
  type HandoverEvent,
  type HandoverEvidence,
  type HandoverItem,
  type HandoverItemStatus,
  type HandoverOpType,
  type HandoverResult,
  isTerminal,
} from './types'

export function findItem(items: HandoverItem[], itemUid: string): HandoverItem | undefined {
  return items.find((item) => item.itemUid === itemUid)
}

/** 幂等命中：同一 idempotencyKey 的事件已经落过，重复提交直接返回首次结果 */
export function findIdempotentEvent(
  events: HandoverEvent[],
  key: string,
): HandoverEvent | undefined {
  if (!key) return undefined
  return events.find((event) => event.idempotencyKey === key)
}

function nextStatusEvent(
  ctx: HandoverContext,
  item: HandoverItem,
  type: HandoverOpType,
  from: HandoverItemStatus | null,
  to: HandoverItemStatus | null,
  note: string,
): HandoverEvent {
  return {
    eventId: ctx.nextEventId(),
    itemUid: item.itemUid,
    sheetId: item.sheetId,
    type,
    fromStatus: from,
    toStatus: to,
    operator: ctx.operator,
    shift: ctx.shift,
    at: ctx.now,
    note,
    idempotencyKey: ctx.idempotencyKey,
  }
}

function duplicatedResult(message: string): HandoverResult {
  return { ok: true, duplicated: true, message }
}

// ── 1. 签收接领：待领 → 已接收，责任班由原班转到接入班，且只动这一项 ──
export function claimItem(
  items: HandoverItem[],
  events: HandoverEvent[],
  itemUid: string,
  ctx: HandoverContext,
): { items: HandoverItem[]; events: HandoverEvent[]; result: HandoverResult } {
  const prior = findIdempotentEvent(events, ctx.idempotencyKey)
  const item = findItem(items, itemUid)
  if (!item) return { items, events, result: { ok: false, message: '交接事项不存在' } }

  if (prior) {
    return {
      items,
      events,
      result: duplicatedResult(`「${item.title}」已在 ${new Date(prior.at).toLocaleString()} 由 ${prior.operator} 签收，仅保留首次签收`),
    }
  }

  if (item.status !== '待领') {
    // 已被接走（含同名其他事项各自独立）：重复提交不再产生新签收
    return {
      items,
      events,
      result: duplicatedResult(`「${item.title}」已是「${item.status}」，无需重复签收`),
    }
  }

  const updated: HandoverItem = {
    ...item,
    status: '已接收',
    ownerShift: ctx.shift,
    receivedBy: ctx.operator,
    receivedAt: ctx.now,
  }
  const event = nextStatusEvent(ctx, item, '签收接领', item.status, '已接收', `${ctx.shift}${ctx.operator} 逐项签收接领，责任由 ${item.fromShift} 移交至 ${ctx.shift}`)
  return {
    items: items.map((row) => (row.itemUid === itemUid ? updated : row)),
    events: [...events, event],
    result: { ok: true, message: `「${item.title}」已签收接领，当前状态「已接收」` },
  }
}

// ── 2. 补传凭据：只登记到具体事项，不改事项状态、不归档整单 ──
export type EvidenceInput = {
  type: HandoverEvidence['type']
  measuredValue?: string
  summary: string
  physicalMeasureId: string
  witnessQualified?: boolean
}

export function addEvidence(
  evidences: HandoverEvidence[],
  items: HandoverItem[],
  events: HandoverEvent[],
  itemUid: string,
  input: EvidenceInput,
  ctx: HandoverContext,
  evidenceId: string,
): { evidences: HandoverEvidence[]; events: HandoverEvent[]; result: HandoverResult<HandoverEvidence> } {
  const prior = findIdempotentEvent(events, ctx.idempotencyKey)
  const item = findItem(items, itemUid)
  if (!item) return { evidences, events, result: { ok: false, message: '交接事项不存在' } }
  if (prior) {
    const old = evidences.find((e) => e.itemUid === itemUid && e.physicalMeasureId === input.physicalMeasureId && e.type === input.type)
    return { evidences, events, result: { ...duplicatedResult('该凭据已补传，重复提交仅保留首次'), data: old } }
  }

  const evidence: HandoverEvidence = {
    evidenceId,
    itemUid,
    sheetId: item.sheetId,
    type: input.type,
    measuredValue: input.measuredValue ?? '',
    summary: input.summary,
    ownerShift: ctx.shift,
    operator: ctx.operator,
    createdAt: ctx.now,
    status: '待采纳',
    adoptedAt: null,
    physicalMeasureId: input.physicalMeasureId,
    settled: false,
    settledItemUid: null,
    witnessQualified: input.type === '见证' ? Boolean(input.witnessQualified) : true,
  }
  const event = nextStatusEvent(ctx, item, '补传凭据', item.status, item.status, `${ctx.shift}补传${input.type}凭据「${input.summary}」，事项责任不变、整单不归档`)
  return {
    evidences: [...evidences, evidence],
    events: [...events, event],
    result: { ok: true, message: `凭据已补传到事项「${item.title}」，等待采纳`, data: evidence },
  }
}

// ── 3. 采纳凭据：测量去重结算；见证校验资格；只更新该事项的责任字段 ──
export function adoptEvidence(
  evidences: HandoverEvidence[],
  items: HandoverItem[],
  events: HandoverEvent[],
  evidenceId: string,
  ctx: HandoverContext,
): { evidences: HandoverEvidence[]; items: HandoverItem[]; events: HandoverEvent[]; result: HandoverResult } {
  const prior = findIdempotentEvent(events, ctx.idempotencyKey)
  const evidence = evidences.find((row) => row.evidenceId === evidenceId)
  if (!evidence) return { evidences, items, events, result: { ok: false, message: '凭据不存在' } }
  const item = findItem(items, evidence.itemUid)
  if (!item) return { evidences, items, events, result: { ok: false, message: '交接事项不存在' } }

  if (prior) return { evidences, items, events, result: duplicatedResult('该采纳操作已生效，重复提交仅保留首次') }
  if (evidence.status === '已采纳') {
    return { evidences, items, events, result: duplicatedResult(`凭据「${evidence.summary}」已采纳`) }
  }

  let nextEvidences = evidences
  let nextItem: HandoverItem = { ...item }
  let note = ''

  if (evidence.type === '测量') {
    // 实物同一次复测（physicalMeasureId）只能被采纳结算一次，不能结算两趟
    const alreadySettled = evidences.some(
      (row) =>
        row.type === '测量' &&
        row.physicalMeasureId === evidence.physicalMeasureId &&
        (row.status === '已采纳' || row.settled),
    )
    if (alreadySettled) {
      return {
        evidences,
        items,
        events,
        result: { ok: false, message: `复测「${evidence.physicalMeasureId}」已用于结算，同一次实物复测不能结算两趟` },
      }
    }
    // 同一事项只保留一次最终采纳：换采纳时撤回旧测量，但旧的若已结算仍占用其复测身份
    if (nextItem.adoptedMeasureId) {
      nextEvidences = nextEvidences.map((row) =>
        row.evidenceId === nextItem.adoptedMeasureId
          ? { ...row, status: '已驳回' as const, adoptedAt: null, settled: false, settledItemUid: null }
          : row,
      )
    }
    nextEvidences = nextEvidences.map((row) =>
      row.evidenceId === evidenceId
        ? { ...row, status: '已采纳' as const, adoptedAt: ctx.now, settled: true, settledItemUid: item.itemUid }
        : row,
    )
    nextItem.adoptedMeasureId = evidenceId
    // 补回的测量若能使用，原班不必重新跑现场
    nextItem.originalReworkRequired = false
    note = `采纳 ${ctx.shift}补回的实测「${evidence.summary}（${evidence.measuredValue}）」，原班无需重跑现场；该复测仅结算本事项一次`
  } else {
    if (!evidence.witnessQualified) {
      return {
        evidences,
        items,
        events,
        result: { ok: false, message: `出具人 ${evidence.operator} 不持有现场见证资格，该见证不能采纳；请核对持资格人员后再派` },
      }
    }
    if (nextItem.adoptedWitnessId) {
      nextEvidences = nextEvidences.map((row) =>
        row.evidenceId === nextItem.adoptedWitnessId
          ? { ...row, status: '已驳回' as const, adoptedAt: null }
          : row,
      )
    }
    nextEvidences = nextEvidences.map((row) =>
      row.evidenceId === evidenceId ? { ...row, status: '已采纳' as const, adoptedAt: ctx.now } : row,
    )
    nextItem.adoptedWitnessId = evidenceId
    nextItem.witnessPending = false
    note = `采纳持资格见证「${evidence.summary}」，现场见证缺口已补齐`
  }

  const event = nextStatusEvent(ctx, item, '采纳凭据', item.status, item.status, note)
  return {
    evidences: nextEvidences,
    items: items.map((row) => (row.itemUid === item.itemUid ? nextItem : row)),
    events: [...events, event],
    result: { ok: true, message: note },
  }
}

// ── 4. 完工登记：已接收 + 有采纳测量 + 见证不欠，才允许完工 ──
export function completeItem(
  items: HandoverItem[],
  events: HandoverEvent[],
  itemUid: string,
  ctx: HandoverContext,
): { items: HandoverItem[]; events: HandoverEvent[]; result: HandoverResult } {
  const prior = findIdempotentEvent(events, ctx.idempotencyKey)
  const item = findItem(items, itemUid)
  if (!item) return { items, events, result: { ok: false, message: '交接事项不存在' } }
  if (prior) return { items, events, result: duplicatedResult('完工登记已生效，重复提交仅保留首次') }

  if (isTerminal(item.status)) {
    return { items, events, result: duplicatedResult(`「${item.title}」已完工`) }
  }
  if (item.status !== '已接收') {
    return { items, events, result: { ok: false, message: `「${item.title}」尚在「${item.status}」，需先签收接领才能完工` } }
  }
  if (!item.adoptedMeasureId) {
    return { items, events, result: { ok: false, message: `「${item.title}」还没有可使用的采纳测量，不能完工` } }
  }
  if (item.witnessPending) {
    return { items, events, result: { ok: false, message: `「${item.title}」还缺一次现场见证，补齐持资格见证后才能完工` } }
  }

  const updated: HandoverItem = { ...item, status: '已完工', completedBy: ctx.operator, completedAt: ctx.now }
  const event = nextStatusEvent(ctx, item, '完工登记', item.status, '已完工', `${ctx.shift}${ctx.operator} 登记完工`)
  return {
    items: items.map((row) => (row.itemUid === itemUid ? updated : row)),
    events: [...events, event],
    result: { ok: true, message: `「${item.title}」已完工` },
  }
}

// ── 5. 班长再派核对：谁持补见证资格、能否立即再派、最终采纳了哪次测量 ──
export type RedispatchCheck = {
  canRedispatchNow: boolean
  reasons: string[]
  witnessHolder: string
  adoptedMeasureSummary: string | null
  witnessPending: boolean
  reworkRequired: boolean
}

export function evaluateRedispatch(item: HandoverItem, evidences: HandoverEvidence[]): RedispatchCheck {
  const reasons: string[] = []
  const adopted = evidences.find((row) => row.evidenceId === item.adoptedMeasureId) ?? null
  if (isTerminal(item.status)) reasons.push('事项已完工结清，不能再派')
  if (!item.witnessHolder) reasons.push('无人持有补见证资格，不能立即再派')
  if (!item.witnessPending && !item.originalReworkRequired) reasons.push('见证与测量缺口均已闭合，无再派必要')
  const canRedispatchNow = reasons.length === 0
  return {
    canRedispatchNow,
    reasons,
    witnessHolder: item.witnessHolder,
    adoptedMeasureSummary: adopted ? `${adopted.summary}（${adopted.measuredValue}）/ ${adopted.physicalMeasureId}` : null,
    witnessPending: item.witnessPending,
    reworkRequired: item.originalReworkRequired,
  }
}

export function redispatchItem(
  items: HandoverItem[],
  evidences: HandoverEvidence[],
  events: HandoverEvent[],
  itemUid: string,
  targetShift: string,
  targetOperator: string,
  ctx: HandoverContext,
): { items: HandoverItem[]; events: HandoverEvent[]; result: HandoverResult<RedispatchCheck> } {
  const prior = findIdempotentEvent(events, ctx.idempotencyKey)
  const item = findItem(items, itemUid)
  if (!item) return { items, events, result: { ok: false, message: '交接事项不存在' } }
  const check = evaluateRedispatch(item, evidences)
  if (prior) return { items, events, result: { ...duplicatedResult('再派指令已下达，重复提交仅保留首次'), data: check } }
  if (!check.canRedispatchNow) {
    return { items, events, result: { ok: false, message: `暂不能立即再派：${check.reasons.join('；')}`, data: check } }
  }

  const updated: HandoverItem = {
    ...item,
    redispatchedTo: `${targetShift}${targetOperator}`,
    redispatchedAt: ctx.now,
  }
  const event = nextStatusEvent(
    ctx,
    item,
    '班长再派',
    item.status,
    item.status,
    `班长再派至 ${targetShift}${targetOperator}；持补见证资格：${item.witnessHolder}；最终采纳测量：${check.adoptedMeasureSummary ?? '无'}`,
  )
  return {
    items: items.map((row) => (row.itemUid === itemUid ? updated : row)),
    events: [...events, event],
    result: { ok: true, message: `已再派至 ${targetShift}${targetOperator}`, data: check },
  }
}

// ── 6. 换班恢复：未交清（非已完工）的事项仍可继续办理 ──
export function resumeOpenItems(items: HandoverItem[], sheetId?: number): HandoverItem[] {
  return items.filter((item) => (sheetId === undefined || item.sheetId === sheetId) && !isTerminal(item.status))
}

// ── 7. 单据进度：补传 / 单项签收都不会把整单提前归档，全部完工才算结清 ──
export type SheetProgress = {
  sheetId: number
  total: number
  claimed: number
  completed: number
  open: number
  settled: boolean
}

export function sheetProgress(items: HandoverItem[], sheetId: number): SheetProgress {
  const own = items.filter((item) => item.sheetId === sheetId)
  const completed = own.filter((item) => item.status === '已完工').length
  const claimed = own.filter((item) => item.status !== '待领').length
  const total = own.length
  return {
    sheetId,
    total,
    claimed,
    completed,
    open: total - completed,
    settled: total > 0 && completed === total,
  }
}

// ── 8. 事项时间线：待领 → 已接收 → 已完工 的状态流转与凭据留痕 ──
export type TimelineStep = {
  status: HandoverItemStatus
  label: string
  reached: boolean
  at: number | null
  operator: string | null
}

export function itemTimeline(item: HandoverItem, events: HandoverEvent[]): TimelineStep[] {
  const own = events.filter((event) => event.itemUid === item.itemUid)
  return ITEM_STATUS_FLOW.map((status) => {
    const reachedEvent = own.find((event) => event.toStatus === status)
    const reached = status === '待领' ? true : item.status === status || ITEM_STATUS_FLOW.indexOf(item.status) > ITEM_STATUS_FLOW.indexOf(status)
    return {
      status,
      label: status === '待领' ? '待领（原班留项）' : status === '已接收' ? '接收（逐项签收）' : '完工（凭据齐全）',
      reached,
      at: reachedEvent?.at ?? (status === '待领' ? (own[0]?.at ?? null) : null),
      operator: reachedEvent?.operator ?? null,
    }
  })
}

/** 按责任班分组：接入班已领到的工作 vs 仍挂在原班名下的事项 */
export function groupByResponsibility(items: HandoverItem[], sheetId: number) {
  const own = items.filter((item) => item.sheetId === sheetId)
  return {
    withOutgoing: own.filter((item) => item.ownerShift !== item.fromShift),
    retainedByOriginal: own.filter((item) => item.ownerShift === item.fromShift),
  }
}
