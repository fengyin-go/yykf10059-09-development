/**
 * 接班服务层端到端冒烟测试（Node 环境，用模块内存缓存模拟本地落盘）。
 * 验证：逐项签收、重复提交幂等、重复测量去重、见证资格、离线队列重放、再派核对。
 */
import assert from 'node:assert/strict'
import { resetTakeoverState } from '../src/data/local-store'
import {
  acceptEvidence,
  finishItem,
  getOpenItems,
  getRedispatchCheck,
  getSheetProgress,
  listTakeoverEvents,
  listTakeoverItems,
  redispatch,
  replayTakeoverOp,
  signReceive,
  uploadEvidence,
} from '../src/api/handover-service'
import type { OfflineQueueItem } from '../src/data/types'

const tests: { name: string; run: () => Promise<void> | void }[] = []
function test(name: string, run: () => Promise<void> | void) {
  tests.push({ name, run })
}

test('服务层：签收第三项只动第三项，同名第二项不受影响', async () => {
  const before2 = listTakeoverItems().find((i) => i.itemUid === 'HO-1-ITEM-2')!
  const result = await signReceive('HO-1-ITEM-3', '夜班-孙收', '夜班', 'smoke-claim-3')
  assert.equal(result.ok, true)
  const item3 = listTakeoverItems().find((i) => i.itemUid === 'HO-1-ITEM-3')!
  const item2 = listTakeoverItems().find((i) => i.itemUid === 'HO-1-ITEM-2')!
  assert.equal(item3.status, '已接收')
  assert.equal(item3.ownerShift, '夜班')
  assert.equal(item2.status, before2.status)
})

test('服务层：同一幂等键重复签收被拦截，只保留首次', async () => {
  const first = await signReceive('HO-1-ITEM-3', '夜班-孙收', '夜班', 'smoke-claim-3')
  assert.equal(first.duplicated, true)
  const events = listTakeoverEvents('HO-1-ITEM-3').filter((e) => e.type === '签收接领')
  assert.equal(events.length, 1)
})

test('服务层：同一次实物复测的重复上传不能结算两趟', async () => {
  const result = await acceptEvidence('EV-M2-DUP', '夜班-班长', '夜班', 'smoke-adopt-dup')
  assert.equal(result.ok, false)
  assert.match(result.message, /不能结算两趟/)
})

test('服务层：无资格见证采纳被拦，持资格见证补齐后可完工', async () => {
  const bad = await acceptEvidence('EV-W2-BAD', '夜班-班长', '夜班', 'smoke-adopt-bad-witness')
  assert.equal(bad.ok, false)

  const up = await uploadEvidence(
    'HO-1-ITEM-2',
    { type: '见证', summary: '赵见证补见证', physicalMeasureId: 'WIT-SMOKE-1', witnessQualified: true },
    '夜班-赵见证',
    '夜班',
    'smoke-upload-witness',
  )
  assert.equal(up.ok, true)
  const adopted = await acceptEvidence(up.data!.evidenceId, '夜班-班长', '夜班', 'smoke-adopt-witness')
  assert.equal(adopted.ok, true)

  const done = await finishItem('HO-1-ITEM-2', '夜班-孙收', '夜班', 'smoke-complete-2')
  assert.equal(done.ok, true)
  assert.equal(listTakeoverItems().find((i) => i.itemUid === 'HO-1-ITEM-2')!.status, '已完工')
  // 第三项仍未完工，整单不归档
  assert.equal(getSheetProgress(1).settled, false)
})

test('服务层：离线队列重放重复操作幂等，不产生第二条事件', () => {
  const eventCount = listTakeoverEvents('HO-1-ITEM-2').length
  const queueItem: OfflineQueueItem = {
    id: 'q-smoke-1',
    action: 'action',
    moduleKey: 'handover-takeover',
    payload: {
      op: 'completeItem',
      itemUid: 'HO-1-ITEM-2',
      operator: '夜班-孙收',
      shift: '夜班',
      idempotencyKey: 'smoke-complete-2',
      at: Date.now(),
    },
    createdAt: Date.now(),
    retryCount: 0,
  }
  const replay = replayTakeoverOp(queueItem)
  assert.equal(replay.ok, true)
  assert.equal(replay.duplicated, true)
  assert.equal(listTakeoverEvents('HO-1-ITEM-2').length, eventCount)
})

test('服务层：班长再派核对随状态变化（完工后不可再派）', async () => {
  // 第二项完工后不能再派
  const afterDone = getRedispatchCheck('HO-1-ITEM-2')!
  assert.equal(afterDone.canRedispatchNow, false)
  // 第三项欠见证且无人持资格 → 不能立即再派
  const item3Check = getRedispatchCheck('HO-1-ITEM-3')!
  assert.equal(item3Check.canRedispatchNow, false)
  const result = await redispatch('HO-1-ITEM-3', '早班', '早班-吴补', '夜班-班长', '夜班', 'smoke-redispatch-3')
  assert.equal(result.ok, false)
})

test('服务层：换班恢复只返回未交清事项', () => {
  const open = getOpenItems(1).map((i) => i.itemUid)
  assert.ok(open.includes('HO-1-ITEM-3'))
  assert.ok(!open.includes('HO-1-ITEM-2'))
  assert.ok(!open.includes('HO-1-ITEM-1'))
})

let failed = 0
for (const t of tests) {
  try {
    await t.run()
    console.log(`  ✓ ${t.name}`)
  } catch (err) {
    failed += 1
    console.error(`  ✗ ${t.name}`)
    console.error(err instanceof Error ? err.stack : err)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} 用例通过`)
if (failed) process.exit(1)
