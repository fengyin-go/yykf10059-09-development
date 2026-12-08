/**
 * 接班办理本地服务：把纯函数引擎的结果落到本地存储，并在离线时进入同步队列。
 *
 * 所有写操作都是同步落盘（localStorage 即时可读），因此接收人在白班手机未联网时
 * 仍可继续处理已领到的工作；同时入队一条操作记录，联网后由同步中心重放，
 * 重放靠 idempotencyKey 去重——重复提交（含断线重发）只保留首次签收。
 */
import { enqueueOffline } from '@/data/local-store'
import {
  getTakeoverStateSync,
  saveTakeoverState,
  type HandoverTakeoverState,
} from '@/data/local-store'
import type { OfflineQueueItem } from '@/data/types'
import {
  adoptEvidence,
  addEvidence,
  claimItem,
  completeItem,
  evaluateRedispatch,
  itemTimeline,
  redispatchItem,
  resumeOpenItems,
  sheetProgress,
  type EvidenceInput,
} from '@/domain/handover-takeover/engine'
import type {
  HandoverEvidence,
  HandoverEvent,
  HandoverItem,
  HandoverResult,
} from '@/domain/handover-takeover/types'

/** 离线队列里接班操作的模块标识 */
export const TAKEOVER_QUEUE_MODULE = 'handover-takeover'

export type TakeoverOpName =
  | 'claimItem'
  | 'addEvidence'
  | 'adoptEvidence'
  | 'completeItem'
  | 'redispatchItem'

type TakeoverOpPayload = {
  op: TakeoverOpName
  itemUid?: string
  evidenceId?: string
  input?: EvidenceInput
  targetShift?: string
  targetOperator?: string
  operator: string
  shift: string
  idempotencyKey: string
  at: number
}

let seq = 0
function localId(prefix: string): string {
  seq += 1
  return `${prefix}-${Date.now()}-${seq}`
}

function newIdempotencyKey(op: string): string {
  return `idem-${op}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function load(): HandoverTakeoverState {
  return getTakeoverStateSync()
}

function commit(state: HandoverTakeoverState): void {
  saveTakeoverState(state)
}

async function enqueue(payload: TakeoverOpPayload): Promise<void> {
  await enqueueOffline({ action: 'action', moduleKey: TAKEOVER_QUEUE_MODULE, payload: payload as unknown as Record<string, unknown> })
}

// ── 读取 ──
export function listTakeoverItems(sheetId?: number): HandoverItem[] {
  const state = load()
  return sheetId === undefined ? state.items : state.items.filter((item) => item.sheetId === sheetId)
}

export function listTakeoverEvidences(itemUid?: string): HandoverEvidence[] {
  const state = load()
  return itemUid === undefined ? state.evidences : state.evidences.filter((row) => row.itemUid === itemUid)
}

export function listTakeoverEvents(itemUid?: string): HandoverEvent[] {
  const state = load()
  const rows = itemUid === undefined ? state.events : state.events.filter((row) => row.itemUid === itemUid)
  return [...rows].sort((a, b) => a.at - b.at)
}

export function getTakeoverItem(itemUid: string): HandoverItem | undefined {
  return load().items.find((item) => item.itemUid === itemUid)
}

export function getTakeoverTimeline(itemUid: string) {
  const state = load()
  const item = state.items.find((row) => row.itemUid === itemUid)
  if (!item) return []
  return itemTimeline(item, state.events)
}

export function getSheetProgress(sheetId: number) {
  return sheetProgress(load().items, sheetId)
}

export function getOpenItems(sheetId?: number): HandoverItem[] {
  return resumeOpenItems(load().items, sheetId)
}

export function getRedispatchCheck(itemUid: string) {
  const state = load()
  const item = state.items.find((row) => row.itemUid === itemUid)
  if (!item) return null
  return evaluateRedispatch(item, state.evidences)
}

// ── 写操作（同步落盘 + 离线入队，天然支持断网继续办理） ──

/** 逐项签收：只签指定 itemUid 的事项，同名其他事项不受影响 */
export async function signReceive(
  itemUid: string,
  operator: string,
  shift: string,
  idempotencyKey: string = newIdempotencyKey('claim'),
): Promise<HandoverResult> {
  const state = load()
  const { items, events, result } = claimItem(state.items, state.events, itemUid, {
    now: Date.now(),
    operator,
    shift,
    idempotencyKey,
    nextEventId: () => localId('EVT'),
  })
  if (!result.ok) return result
  if (!result.duplicated) {
    commit({ ...state, items, events })
    await enqueue({ op: 'claimItem', itemUid, operator, shift, idempotencyKey, at: Date.now() })
  }
  return result
}

/** 补传凭据：只挂到具体事项，不触发整单归档 */
export async function uploadEvidence(
  itemUid: string,
  input: EvidenceInput,
  operator: string,
  shift: string,
  idempotencyKey: string = newIdempotencyKey('evidence'),
): Promise<HandoverResult<HandoverEvidence>> {
  const state = load()
  const evidenceId = localId('EV')
  const { evidences, events, result } = addEvidence(state.evidences, state.items, state.events, itemUid, input, {
    now: Date.now(),
    operator,
    shift,
    idempotencyKey,
    nextEventId: () => localId('EVT'),
  }, evidenceId)
  if (!result.ok) return result
  if (!result.duplicated) {
    commit({ ...state, evidences, events })
    await enqueue({ op: 'addEvidence', itemUid, input, evidenceId: result.data?.evidenceId, operator, shift, idempotencyKey, at: Date.now() })
  }
  return result
}

/** 采纳凭据：测量去重（同一复测不能结算两趟）、见证资格校验，只更新该事项 */
export async function acceptEvidence(
  evidenceId: string,
  operator: string,
  shift: string,
  idempotencyKey: string = newIdempotencyKey('adopt'),
): Promise<HandoverResult> {
  const state = load()
  const { evidences, items, events, result } = adoptEvidence(state.evidences, state.items, state.events, evidenceId, {
    now: Date.now(),
    operator,
    shift,
    idempotencyKey,
    nextEventId: () => localId('EVT'),
  })
  if (!result.ok) return result
  if (!result.duplicated) {
    commit({ ...state, evidences, items, events })
    await enqueue({ op: 'adoptEvidence', evidenceId, operator, shift, idempotencyKey, at: Date.now() })
  }
  return result
}

/** 完工登记：测量已采纳且见证不欠才放行 */
export async function finishItem(
  itemUid: string,
  operator: string,
  shift: string,
  idempotencyKey: string = newIdempotencyKey('complete'),
): Promise<HandoverResult> {
  const state = load()
  const { items, events, result } = completeItem(state.items, state.events, itemUid, {
    now: Date.now(),
    operator,
    shift,
    idempotencyKey,
    nextEventId: () => localId('EVT'),
  })
  if (!result.ok) return result
  if (!result.duplicated) {
    commit({ ...state, items, events })
    await enqueue({ op: 'completeItem', itemUid, operator, shift, idempotencyKey, at: Date.now() })
  }
  return result
}

/** 班长再派：先核对资格 / 是否可立即再派 / 采纳了哪次测量 */
export async function redispatch(
  itemUid: string,
  targetShift: string,
  targetOperator: string,
  operator: string,
  shift: string,
  idempotencyKey: string = newIdempotencyKey('redispatch'),
): Promise<HandoverResult> {
  const state = load()
  const { items, events, result } = redispatchItem(
    state.items,
    state.evidences,
    state.events,
    itemUid,
    targetShift,
    targetOperator,
    { now: Date.now(), operator, shift, idempotencyKey, nextEventId: () => localId('EVT') },
  )
  if (!result.ok) return result
  if (!result.duplicated) {
    commit({ ...state, items, events })
    await enqueue({ op: 'redispatchItem', itemUid, targetShift, targetOperator, operator, shift, idempotencyKey, at: Date.now() })
  }
  return result
}

/**
 * 离线队列重放入口：由同步中心在联网后调用。
 * 引擎自带幂等，重放重复操作不会产生第二条签收/事件。
 */
export function replayTakeoverOp(queueItem: OfflineQueueItem): HandoverResult {
  const payload = queueItem.payload as unknown as TakeoverOpPayload
  const state = load()
  const ctx = {
    now: payload.at ?? Date.now(),
    operator: payload.operator,
    shift: payload.shift,
    idempotencyKey: payload.idempotencyKey,
    nextEventId: () => localId('EVT'),
  }

  switch (payload.op) {
    case 'claimItem': {
      const out = claimItem(state.items, state.events, payload.itemUid!, ctx)
      if (out.result.ok && !out.result.duplicated) commit({ ...state, items: out.items, events: out.events })
      return out.result
    }
    case 'addEvidence': {
      const out = addEvidence(state.evidences, state.items, state.events, payload.itemUid!, payload.input!, ctx, payload.evidenceId ?? localId('EV'))
      if (out.result.ok && !out.result.duplicated) commit({ ...state, evidences: out.evidences, events: out.events })
      return out.result
    }
    case 'adoptEvidence': {
      const out = adoptEvidence(state.evidences, state.items, state.events, payload.evidenceId!, ctx)
      if (out.result.ok && !out.result.duplicated) commit({ ...state, evidences: out.evidences, items: out.items, events: out.events })
      return out.result
    }
    case 'completeItem': {
      const out = completeItem(state.items, state.events, payload.itemUid!, ctx)
      if (out.result.ok && !out.result.duplicated) commit({ ...state, items: out.items, events: out.events })
      return out.result
    }
    case 'redispatchItem': {
      const out = redispatchItem(state.items, state.evidences, state.events, payload.itemUid!, payload.targetShift!, payload.targetOperator!, ctx)
      if (out.result.ok && !out.result.duplicated) commit({ ...state, items: out.items, events: out.events })
      return out.result
    }
    default:
      return { ok: false, message: `未知接班操作：${String(payload.op)}` }
  }
}
