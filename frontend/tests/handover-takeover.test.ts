/**
 * 接班逐项签收领域引擎测试。
 * 运行：node tests/run-takeover-tests.mjs（由 esbuild 即时打包，无需引入测试框架依赖）。
 * 覆盖题面全部规则：逐项签收、状态流转、补传不归档、换班恢复、同名不连带、
 * 断线幂等、离线继续办理、测量去重结算、见证资格、班长再派核对、原班免重跑。
 */
import assert from 'node:assert/strict'
import { HANDOVER_TAKEOVER_SEED } from '../src/data/handover-seed'
import {
  adoptEvidence,
  addEvidence,
  claimItem,
  completeItem,
  evaluateRedispatch,
  groupByResponsibility,
  itemTimeline,
  redispatchItem,
  resumeOpenItems,
  sheetProgress,
} from '../src/domain/handover-takeover/engine'
import type {
  HandoverContext,
  HandoverEvidence,
  HandoverEvent,
  HandoverItem,
} from '../src/domain/handover-takeover/types'

let eventSeq = 0
let evidenceSeq = 0
function ctx(over: Partial<HandoverContext> = {}): HandoverContext {
  return {
    now: Date.now(),
    operator: '夜班-孙收',
    shift: '夜班',
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    nextEventId: () => `EVT-${++eventSeq}`,
    ...over,
  }
}
function evidenceId() {
  return `EV-T${++evidenceSeq}`
}
function freshState() {
  // 深拷贝种子，避免用例互相污染
  const items: HandoverItem[] = JSON.parse(JSON.stringify(HANDOVER_TAKEOVER_SEED.items))
  const evidences: HandoverEvidence[] = JSON.parse(JSON.stringify(HANDOVER_TAKEOVER_SEED.evidences))
  const events: HandoverEvent[] = JSON.parse(JSON.stringify(HANDOVER_TAKEOVER_SEED.events))
  return { items, evidences, events }
}

const tests: { name: string; run: () => void }[] = []
function test(name: string, run: () => void) {
  tests.push({ name, run })
}

// 1. 逐项签收：接第二项只改第二项，责任班移交；同名第三项不被连带
test('签收第二项只移交第二项，同名第三项仍挂原班待领', () => {
  const s = freshState()
  // 种子里第二项已接收，这里把它重置为待领以演示签收动作
  s.items = s.items.map((i) => (i.itemUid === 'HO-1-ITEM-2' ? { ...i, status: '待领', ownerShift: '白班', receivedBy: null, receivedAt: null } : i))
  const out = claimItem(s.items, s.events, 'HO-1-ITEM-2', ctx())
  assert.equal(out.result.ok, true)
  const item2 = out.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!
  const item3 = out.items.find((i) => i.itemUid === 'HO-1-ITEM-3')!
  assert.equal(item2.status, '已接收')
  assert.equal(item2.ownerShift, '夜班')
  // 同名第三项完全不受影响
  assert.equal(item3.status, '待领')
  assert.equal(item3.ownerShift, '白班')
  assert.equal(out.events.filter((e) => e.itemUid === 'HO-1-ITEM-3').length, s.events.filter((e) => e.itemUid === 'HO-1-ITEM-3').length)
})

// 2. 未签的第三项在原班名下可继续办理
test('未签第三项仍归原班，可被原班继续办理', () => {
  const s = freshState()
  const grouped = groupByResponsibility(s.items, 1)
  assert.deepEqual(grouped.retainedByOriginal.map((i) => i.itemUid), ['HO-1-ITEM-3'])
  const item3 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-3')!
  // 原班自己补传测量，不改变其待领归属
  const out = addEvidence(
    s.evidences,
    s.items,
    s.events,
    'HO-1-ITEM-3',
    { type: '测量', measuredValue: '0.40 MPa', summary: '白班续办复测', physicalMeasureId: 'MEAS-PUMP-3-001' },
    ctx({ shift: '白班', operator: '白班-李测' }),
    evidenceId(),
  )
  assert.equal(out.result.ok, true)
  assert.equal(item3.status, '待领')
})

// 3. 时间线：待领 → 已接收 → 已完工
test('交接详情时间线反映待领/接收/完工流转', () => {
  const s = freshState()
  const item1 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-1')!
  const steps = itemTimeline(item1, s.events)
  assert.deepEqual(steps.map((x) => x.status), ['待领', '已接收', '已完工'])
  assert.deepEqual(steps.map((x) => x.reached), [true, true, true])
  const item3 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-3')!
  const steps3 = itemTimeline(item3, s.events)
  assert.deepEqual(steps3.map((x) => x.reached), [true, false, false])
})

// 4. 补传只改单项，不提前归档整单
test('补传凭据后整单仍未归档，单据进度保持交接中', () => {
  const s = freshState()
  const before = sheetProgress(s.items, 1)
  assert.equal(before.settled, false)
  const out = addEvidence(
    s.evidences,
    s.items,
    s.events,
    'HO-1-ITEM-2',
    { type: '见证', summary: '又一份见证', physicalMeasureId: 'WIT-X1', witnessQualified: true },
    ctx(),
    evidenceId(),
  )
  assert.equal(out.result.ok, true)
  const after = sheetProgress(s.items, 1)
  assert.equal(after.settled, false)
  assert.equal(after.open, before.open)
  const item2 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!
  assert.equal(item2.status, '已接收') // 状态未被补传推动
})

// 5. 办到一半换班：未交清事项可恢复
test('换班后恢复出全部未交清事项，已完工第一项不出现', () => {
  const s = freshState()
  const open = resumeOpenItems(s.items, 1)
  assert.deepEqual(open.map((i) => i.itemUid).sort(), ['HO-1-ITEM-2', 'HO-1-ITEM-3'])
})

// 6. 白班迟到凭据带实测可采纳，原班不必重跑；但缺见证不能完工
test('采纳补回测量解除原班重跑，缺见证仍拦住完工', () => {
  const s = freshState()
  // 第三项先由夜班签收接领，再走白班补测链路
  const claim = claimItem(s.items, s.events, 'HO-1-ITEM-3', ctx())
  const measure = addEvidence(
    s.evidences,
    claim.items,
    claim.events,
    'HO-1-ITEM-3',
    { type: '测量', measuredValue: '0.41 MPa', summary: '白班补测', physicalMeasureId: 'MEAS-PUMP-3-009' },
    ctx({ shift: '白班', operator: '白班-李测' }),
    evidenceId(),
  )
  const adopt = adoptEvidence(measure.evidences, claim.items, measure.events, measure.result.data!.evidenceId, ctx({ shift: '夜班' }))
  const item3 = adopt.items.find((i) => i.itemUid === 'HO-1-ITEM-3')!
  assert.equal(item3.originalReworkRequired, false)
  assert.equal(item3.adoptedMeasureId, measure.result.data!.evidenceId)
  // 已接收但仍欠见证，完工被拒
  const blocked = completeItem(adopt.items, adopt.events, 'HO-1-ITEM-3', ctx())
  assert.equal(blocked.result.ok, false)
  assert.match(blocked.result.message, /见证/)
})

// 7. 无资格见证不能采纳；持资格见证补齐后可完工
test('见证资格校验：无资格被拦，持资格补齐后放行完工', () => {
  const s = freshState()
  // 第二项已有采纳测量 EV-M2，缺见证
  const bad = adoptEvidence(s.evidences, s.items, s.events, 'EV-W2-BAD', ctx())
  assert.equal(bad.result.ok, false)
  assert.match(bad.result.message, /见证资格/)

  const add = addEvidence(
    s.evidences,
    s.items,
    s.events,
    'HO-1-ITEM-2',
    { type: '见证', summary: '赵见证到场补见证', physicalMeasureId: 'WIT-PUMP-2-OK', witnessQualified: true },
    ctx({ operator: '夜班-赵见证' }),
    evidenceId(),
  )
  const adopt = adoptEvidence(add.evidences, s.items, add.events, add.result.data!.evidenceId, ctx())
  const item2 = adopt.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!
  assert.equal(item2.witnessPending, false)
  const done = completeItem(adopt.items, adopt.events, 'HO-1-ITEM-2', ctx())
  assert.equal(done.result.ok, true)
  assert.equal(done.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!.status, '已完工')
})

// 8. 实物同一次复测不能结算两趟
test('同一 physicalMeasureId 的重复测量采纳被去重拦截', () => {
  const s = freshState()
  // EV-M2 已采纳且 settled，EV-M2-DUP 是同一趟复测的重复上传
  const dup = adoptEvidence(s.evidences, s.items, s.events, 'EV-M2-DUP', ctx())
  assert.equal(dup.result.ok, false)
  assert.match(dup.result.message, /不能结算两趟/)
  const settled = s.evidences.filter((e) => e.physicalMeasureId === 'MEAS-PUMP-2-002' && e.settled)
  assert.equal(settled.length, 1)
  assert.equal(settled[0].settledItemUid, 'HO-1-ITEM-2')
})

// 9. 断线恢复：重复提交第一项签收只保留首次（幂等）
test('同一幂等键重复签收只保留首次，不产生新事件', () => {
  const s = freshState()
  s.items = s.items.map((i) => (i.itemUid === 'HO-1-ITEM-1' ? { ...i, status: '待领', ownerShift: '白班', receivedBy: null, receivedAt: null, completedBy: null, completedAt: null } : i))
  const key = 'idem-network-retry'
  const first = claimItem(s.items, s.events, 'HO-1-ITEM-1', ctx({ idempotencyKey: key }))
  assert.equal(first.result.ok, true)
  assert.equal(first.result.duplicated, undefined)
  const eventCountAfterFirst = first.events.length
  const retry = claimItem(first.items, first.events, 'HO-1-ITEM-1', ctx({ idempotencyKey: key }))
  assert.equal(retry.result.ok, true)
  assert.equal(retry.result.duplicated, true)
  assert.equal(retry.events.length, eventCountAfterFirst)
  // 即便换新幂等键，已接收事项也不会被二次签收
  const again = claimItem(first.items, first.events, 'HO-1-ITEM-1', ctx())
  assert.equal(again.result.duplicated, true)
})

// 10. 离线继续办理：本地状态推进不依赖网络（纯函数可在无网环境连续调用）
test('离线状态下已领事项可连续办理直到完工', () => {
  const s = freshState()
  // 第二项离线出工：补见证 → 采纳 → 完工，全程本地推进
  const add = addEvidence(
    s.evidences,
    s.items,
    s.events,
    'HO-1-ITEM-2',
    { type: '见证', summary: '离线现场见证', physicalMeasureId: 'WIT-OFFLINE-1', witnessQualified: true },
    ctx({ operator: '夜班-赵见证' }),
    evidenceId(),
  )
  const adopt = adoptEvidence(add.evidences, s.items, add.events, add.result.data!.evidenceId, ctx())
  const done = completeItem(adopt.items, adopt.events, 'HO-1-ITEM-2', ctx({ operator: '夜班-孙收' }))
  assert.equal(done.result.ok, true)
  const progress = sheetProgress(done.items, 1)
  // 第三项仍待领，整单依旧不归档
  assert.equal(progress.settled, false)
  assert.equal(progress.completed, 2)
})

// 11. 班长再派核对：资格、立即再派、采纳测量
test('班长再派核对返回资格持有人/可派结论/采纳测量，第二项可再派补见证', () => {
  const s = freshState()
  const item2 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!
  const check = evaluateRedispatch(item2, s.evidences)
  assert.equal(check.witnessHolder, '夜班-赵见证')
  assert.equal(check.canRedispatchNow, true)
  assert.match(check.adoptedMeasureSummary ?? '', /MEAS-PUMP-2-002/)
  const out = redispatchItem(s.items, s.evidences, s.events, 'HO-1-ITEM-2', '早班', '早班-吴补', ctx({ operator: '夜班-班长', shift: '夜班' }))
  assert.equal(out.result.ok, true)
  assert.match(out.items.find((i) => i.itemUid === 'HO-1-ITEM-2')!.redispatchedTo ?? '', /早班/)
})

test('已完工事项不能再派，无人持资格时不能立即再派', () => {
  const s = freshState()
  const item1 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-1')!
  const check1 = evaluateRedispatch(item1, s.evidences)
  assert.equal(check1.canRedispatchNow, false)
  assert.ok(check1.reasons.some((r) => r.includes('完工')))
  const item3 = s.items.find((i) => i.itemUid === 'HO-1-ITEM-3')!
  const check3 = evaluateRedispatch(item3, s.evidences)
  assert.equal(check3.canRedispatchNow, false)
  assert.ok(check3.reasons.some((r) => r.includes('见证资格')))
})

// 12. 整单只有全部完工才结清
test('全部事项完工后整单才结清归档', () => {
  const s = freshState()
  // 把第二、第三项推到完工
  let items = s.items
  let events = s.events
  let evidences = s.evidences
  // 第二项补持资格见证并采纳
  const w2 = addEvidence(evidences, items, events, 'HO-1-ITEM-2', { type: '见证', summary: '见证2', physicalMeasureId: 'W2', witnessQualified: true }, ctx(), evidenceId())
  evidences = w2.evidences; events = w2.events
  const a2 = adoptEvidence(evidences, items, events, w2.result.data!.evidenceId, ctx())
  evidences = a2.evidences; items = a2.items; events = a2.events
  const c2 = completeItem(items, events, 'HO-1-ITEM-2', ctx())
  items = c2.items; events = c2.events
  // 第三项：签收 → 测量+见证 → 完工
  const cl3 = claimItem(items, events, 'HO-1-ITEM-3', ctx({ shift: '夜班' }))
  items = cl3.items; events = cl3.events
  const m3 = addEvidence(evidences, items, events, 'HO-1-ITEM-3', { type: '测量', measuredValue: '0.4', summary: '测量3', physicalMeasureId: 'M3' }, ctx(), evidenceId())
  evidences = m3.evidences; events = m3.events
  const am3 = adoptEvidence(evidences, items, events, m3.result.data!.evidenceId, ctx())
  evidences = am3.evidences; items = am3.items; events = am3.events
  const w3 = addEvidence(evidences, items, events, 'HO-1-ITEM-3', { type: '见证', summary: '见证3', physicalMeasureId: 'W3', witnessQualified: true }, ctx(), evidenceId())
  evidences = w3.evidences; events = w3.events
  const aw3 = adoptEvidence(evidences, items, events, w3.result.data!.evidenceId, ctx())
  evidences = aw3.evidences; items = aw3.items; events = aw3.events
  const c3 = completeItem(items, events, 'HO-1-ITEM-3', ctx())
  items = c3.items
  const progress = sheetProgress(items, 1)
  assert.equal(progress.settled, true)
  assert.equal(progress.open, 0)
})

// 运行
let failed = 0
for (const t of tests) {
  try {
    t.run()
    console.log(`  ✓ ${t.name}`)
  } catch (err) {
    failed += 1
    console.error(`  ✗ ${t.name}`)
    console.error(err instanceof Error ? err.stack : err)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} 用例通过`)
if (failed) process.exit(1)
