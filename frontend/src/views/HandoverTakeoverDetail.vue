<template>
  <section class="page detail-page">
    <header class="page-head">
      <div>
        <h2>交接详情 · 交班单 #{{ sheetId }}</h2>
        <p class="page-desc">看清每项从待领、接收到完工的状态流转，并可切回原班查看当时留下的凭据。</p>
      </div>
      <RouterLink class="btn" to="/handover-takeover" data-testid="back-list">返回接班列表</RouterLink>
    </header>

    <div class="operator-bar">
      <label>
        当前操作身份
        <select v-model="currentShift" data-testid="current-shift">
          <option value="白班">白班（原班）</option>
          <option value="夜班">夜班（接入班）</option>
          <option value="早班">早班（再派接收）</option>
        </select>
      </label>
      <label>
        操作人
        <input v-model="currentOperator" data-testid="current-operator" placeholder="姓名" />
      </label>
      <div class="net-chip" :class="isOnline ? 'online' : 'offline'">
        <span class="dot"></span>{{ isOnline ? '在线' : '离线（本地可继续办理）' }}
      </div>
      <button class="btn ghost" type="button" data-testid="refresh" @click="reload">刷新本地数据</button>
    </div>

    <div class="item-tabs">
      <button
        v-for="item in items"
        :key="item.itemUid"
        type="button"
        class="item-tab"
        :class="{ active: selectedUid === item.itemUid }"
        :data-testid="`tab-${item.itemUid}`"
        @click="selectedUid = item.itemUid"
      >
        第{{ cnSeq(item.seq) }}项 · {{ item.title }}
        <span class="mini-pill" :class="`pill-${item.status}`">{{ item.status }}</span>
      </button>
    </div>

    <template v-if="current">
      <!-- 状态流转时间线：待领 → 已接收 → 已完工 -->
      <article class="panel" data-testid="timeline-panel">
        <h3>状态流转</h3>
        <ol class="stepper">
          <li
            v-for="step in timeline"
            :key="step.status"
            class="step"
            :class="{ done: step.reached, current: current.status === step.status }"
            :data-testid="`step-${step.status}`"
          >
            <span class="step-dot"></span>
            <div>
              <strong>{{ step.label }}</strong>
              <small v-if="step.at">{{ formatTime(step.at) }}<template v-if="step.operator"> · {{ step.operator }}</template></small>
              <small v-else>尚未到达</small>
            </div>
          </li>
        </ol>
        <div class="responsibility">
          <span>事项身份：<code>{{ current.itemUid }}</code>（移交依据指到原班具体事项，不靠名称匹配）</span>
          <span>当前责任班：<b :data-testid="ownerTestid">{{ current.ownerShift }}</b></span>
          <span>原班：{{ current.fromShift }}</span>
        </div>
      </article>

      <!-- 原班凭据 / 接班凭据切换 -->
      <article class="panel">
        <div class="panel-head">
          <h3>交割凭据</h3>
          <div class="seg">
            <button type="button" :class="{ active: evidenceView === 'original' }" data-testid="evi-original" @click="evidenceView = 'original'">原班留存</button>
            <button type="button" :class="{ active: evidenceView === 'current' }" data-testid="evi-current" @click="evidenceView = 'current'">接班办理</button>
          </div>
        </div>

        <div v-if="evidenceView === 'original'" class="original-evidence" data-testid="original-evidence">
          <p>{{ current.originalEvidence }}</p>
          <ul class="flag-list">
            <li :class="{ bad: current.originalReworkRequired, ok: !current.originalReworkRequired }">
              原班是否需重跑现场：{{ current.originalReworkRequired ? '需要' : '不需要（补回测量可用）' }}
            </li>
            <li :class="{ bad: current.witnessPending, ok: !current.witnessPending }">
              现场见证：{{ current.witnessPending ? '尚欠一次' : '已见证' }}
            </li>
          </ul>
        </div>

        <div v-else class="evidence-list" data-testid="current-evidence">
          <table class="data-table">
            <thead>
              <tr><th>类型</th><th>摘要 / 实测</th><th>出具班/人</th><th>复测身份</th><th>见证资格</th><th>状态</th><th>操作</th></tr>
            </thead>
            <tbody>
              <tr v-for="evi in itemEvidences" :key="evi.evidenceId" :data-testid="`evi-row-${evi.evidenceId}`">
                <td>{{ evi.type }}</td>
                <td>{{ evi.summary }}<template v-if="evi.measuredValue"> · {{ evi.measuredValue }}</template></td>
                <td>{{ evi.ownerShift }} / {{ evi.operator }}</td>
                <td><code>{{ evi.physicalMeasureId }}</code><small v-if="evi.settled">（已结算 {{ evi.settledItemUid }}）</small></td>
                <td>
                  <span v-if="evi.type === '见证'">{{ evi.witnessQualified ? '持资格' : '无资格' }}</span>
                  <span v-else>—</span>
                </td>
                <td :data-testid="`evi-status-${evi.evidenceId}`">{{ evi.status }}</td>
                <td>
                  <button
                    v-if="evi.status !== '已采纳'"
                    class="link"
                    type="button"
                    :data-testid="`adopt-${evi.evidenceId}`"
                    @click="onAdopt(evi.evidenceId)"
                  >采纳</button>
                  <span v-else class="ok-text">已采纳结算</span>
                </td>
              </tr>
              <tr v-if="!itemEvidences.length"><td colspan="7" class="empty-state">暂无接班凭据</td></tr>
            </tbody>
          </table>

          <form class="evi-form" @submit.prevent="onUpload">
            <h4>补传凭据（只更新本项，不归档整单）</h4>
            <div class="form-row">
              <label>类型
                <select v-model="uploadForm.type" data-testid="upload-type">
                  <option value="测量">测量（带实测）</option>
                  <option value="见证">现场见证</option>
                </select>
              </label>
              <label>摘要
                <input v-model="uploadForm.summary" data-testid="upload-summary" placeholder="凭据摘要" required />
              </label>
              <label v-if="uploadForm.type === '测量'">实测值
                <input v-model="uploadForm.measuredValue" data-testid="upload-value" placeholder="如 0.38 MPa" />
              </label>
              <label>实物复测身份
                <input v-model="uploadForm.physicalMeasureId" data-testid="upload-measure-id" placeholder="同一趟复测共用，用于防重复结算" required />
              </label>
              <label v-if="uploadForm.type === '见证'">持见证资格
                <select v-model="uploadForm.witnessQualified" data-testid="upload-qualified">
                  <option :value="true">是</option>
                  <option :value="false">否</option>
                </select>
              </label>
            </div>
            <button class="btn primary" type="submit" data-testid="upload-submit">补传到本项</button>
          </form>
        </div>
      </article>

      <!-- 逐项办理动作 -->
      <article class="panel actions-panel">
        <h3>逐项办理</h3>
        <div class="action-row">
          <button
            class="btn primary"
            type="button"
            data-testid="btn-claim"
            :disabled="current.status !== '待领'"
            @click="onClaim"
          >签收接领（仅本项）</button>
          <button
            class="btn"
            type="button"
            data-testid="btn-complete"
            :disabled="current.status !== '已接收'"
            @click="onComplete"
          >完工登记</button>
        </div>
        <p class="hint">签收按事项身份逐项生效：接第二项不会连带接走同名的第三项；断线后重复提交只保留首次签收。</p>
      </article>

      <!-- 班长再派核对 -->
      <article class="panel foreman-panel" data-testid="foreman-panel">
        <h3>班长再派核对</h3>
        <ul class="check-list">
          <li>持补见证资格人员：<b data-testid="check-witness-holder">{{ redispatchInfo?.witnessHolder || '（无人持资格）' }}</b></li>
          <li>是否可立即再派：
            <b :class="redispatchInfo?.canRedispatchNow ? 'ok-text' : 'warn-text'" data-testid="check-can-redispatch">
              {{ redispatchInfo?.canRedispatchNow ? '可立即再派' : '不可立即再派' }}
            </b>
          </li>
          <li>最终采纳的测量：<b data-testid="check-adopted">{{ redispatchInfo?.adoptedMeasureSummary || '（尚无采纳测量）' }}</b></li>
          <li v-if="redispatchInfo?.reasons.length" class="warn-text">拦截原因：{{ redispatchInfo.reasons.join('；') }}</li>
        </ul>
        <form class="form-row" @submit.prevent="onRedispatch">
          <label>再派班次
            <select v-model="redispatchForm.targetShift" data-testid="redispatch-shift">
              <option value="早班">早班</option>
              <option value="夜班">夜班</option>
            </select>
          </label>
          <label>再派人员
            <input v-model="redispatchForm.targetOperator" data-testid="redispatch-operator" required />
          </label>
          <button class="btn primary" type="submit" data-testid="redispatch-submit">班长再派这项</button>
        </form>
        <p v-if="current.redispatchedTo" class="hint">最近再派：{{ current.redispatchedTo }} · {{ formatTime(current.redispatchedAt) }}</p>
      </article>

      <!-- 事件留痕 -->
      <article class="panel">
        <h3>办理留痕</h3>
        <ul class="event-list" data-testid="event-list">
          <li v-for="event in itemEvents" :key="event.eventId" :data-testid="`event-${event.eventId}`">
            <span class="event-time">{{ formatTime(event.at) }}</span>
            <span class="event-type">{{ event.type }}</span>
            <span class="event-note">{{ event.note }}</span>
            <small>{{ event.shift }} · {{ event.operator }}</small>
          </li>
        </ul>
      </article>
    </template>

    <p v-if="message" class="result-banner" :class="messageOk ? 'ok-text' : 'error-text'" data-testid="result-message">{{ message }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useNetworkStatus } from '@/pwa/network-status'
import {
  acceptEvidence,
  finishItem,
  getRedispatchCheck,
  getTakeoverTimeline,
  listTakeoverEvents,
  listTakeoverEvidences,
  listTakeoverItems,
  redispatch,
  signReceive,
  uploadEvidence,
} from '@/api/handover-service'
import type { EvidenceInput } from '@/domain/handover-takeover/engine'
import type { HandoverEvidence, HandoverItem } from '@/domain/handover-takeover/types'

const route = useRoute()
const { isOnline } = useNetworkStatus()
const sheetId = Number(route.params.sheetId)

const items = ref<HandoverItem[]>(listTakeoverItems(sheetId))
const selectedUid = ref<string>(String(route.query.item ?? items.value[0]?.itemUid ?? ''))
const currentShift = ref('夜班')
const currentOperator = ref('夜班-孙收')
const evidenceView = ref<'original' | 'current'>('current')
const message = ref('')
const messageOk = ref(true)

const emptyUpload = (): EvidenceInput & {} => ({
  type: '测量',
  summary: '',
  measuredValue: '',
  physicalMeasureId: '',
  witnessQualified: true,
})
const uploadForm = ref<EvidenceInput>(emptyUpload())
const redispatchForm = ref({ targetShift: '早班', targetOperator: '' })

const current = computed(() => items.value.find((i) => i.itemUid === selectedUid.value))
const itemEvidences = computed<HandoverEvidence[]>(() =>
  current.value ? listTakeoverEvidences(current.value.itemUid) : [],
)
const itemEvents = computed(() => (current.value ? listTakeoverEvents(current.value.itemUid) : []))
const timeline = computed(() => (current.value ? getTakeoverTimeline(current.value.itemUid) : []))
const redispatchInfo = computed(() => (current.value ? getRedispatchCheck(current.value.itemUid) : null))
const ownerTestid = computed(() => `owner-${current.value?.itemUid ?? ''}`)

function reload() {
  items.value = listTakeoverItems(sheetId)
}

function notify(ok: boolean, text: string) {
  messageOk.value = ok
  message.value = text
  reload()
}

async function onClaim() {
  if (!current.value) return
  const result = await signReceive(current.value.itemUid, currentOperator.value, currentShift.value)
  notify(result.ok, result.duplicated ? `${result.message}（幂等拦截）` : result.message)
}

async function onComplete() {
  if (!current.value) return
  const result = await finishItem(current.value.itemUid, currentOperator.value, currentShift.value)
  notify(result.ok, result.message)
}

async function onUpload() {
  if (!current.value) return
  const result = await uploadEvidence(current.value.itemUid, { ...uploadForm.value }, currentOperator.value, currentShift.value)
  if (result.ok) uploadForm.value = emptyUpload()
  notify(result.ok, result.message)
}

async function onAdopt(evidenceId: string) {
  const result = await acceptEvidence(evidenceId, currentOperator.value, currentShift.value)
  notify(result.ok, result.duplicated ? `${result.message}（幂等拦截）` : result.message)
}

async function onRedispatch() {
  if (!current.value) return
  const result = await redispatch(
    current.value.itemUid,
    redispatchForm.value.targetShift,
    redispatchForm.value.targetOperator,
    currentOperator.value,
    currentShift.value,
  )
  notify(result.ok, result.message)
}

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
function cnSeq(seq: number): string {
  return CN[seq - 1] ?? String(seq)
}
function formatTime(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString() : ''
}
</script>

<style scoped>
.detail-page { padding: 16px; max-width: 880px; margin: 0 auto; }
.operator-bar { display: flex; gap: 12px; flex-wrap: wrap; align-items: end; background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 12px; }
.operator-bar label { display: flex; flex-direction: column; font-size: 12px; color: var(--muted); gap: 4px; }
.operator-bar select, .operator-bar input { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; font-size: 13px; }
.net-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 6px 10px; border-radius: 999px; }
.net-chip .dot { width: 8px; height: 8px; border-radius: 50%; }
.net-chip.online { background: #f0fdf4; color: #166534; }
.net-chip.online .dot { background: #22c55e; }
.net-chip.offline { background: #fef2f2; color: #991b1b; }
.net-chip.offline .dot { background: #ef4444; }
.item-tabs { display: flex; gap: 8px; overflow-x: auto; margin-bottom: 12px; }
.item-tab { white-space: nowrap; border: 1px solid var(--border); background: #fff; border-radius: 10px; padding: 8px 12px; cursor: pointer; font-size: 13px; display: flex; align-items: center; gap: 6px; }
.item-tab.active { border-color: var(--brand); box-shadow: 0 0 0 1px var(--brand) inset; }
.mini-pill { font-size: 11px; border-radius: 999px; padding: 1px 8px; }
.pill-待领 { background: #f1f5f9; color: #475569; }
.pill-已接收 { background: #dbeafe; color: #1d4ed8; }
.pill-已完工 { background: #dcfce7; color: #15803d; }
.panel { background: #fff; border: 1px solid var(--border); border-radius: 12px; padding: 14px; margin-bottom: 12px; }
.panel h3 { margin: 0 0 10px; font-size: 15px; }
.panel-head { display: flex; justify-content: space-between; align-items: center; }
.seg { display: flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.seg button { border: none; background: #fff; padding: 6px 12px; cursor: pointer; font-size: 12px; }
.seg button.active { background: var(--brand); color: #fff; }
.stepper { list-style: none; margin: 0; padding: 0; display: flex; gap: 8px; }
.step { flex: 1; display: flex; gap: 8px; opacity: .45; }
.step.done { opacity: 1; }
.step-dot { width: 14px; height: 14px; border-radius: 50%; background: #cbd5e1; margin-top: 3px; }
.step.done .step-dot { background: #22c55e; }
.step.current .step-dot { background: var(--brand); box-shadow: 0 0 0 4px rgba(31,111,235,.15); }
.step small { display: block; color: var(--muted); }
.responsibility { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #475569; margin-top: 10px; }
.responsibility code { background: #f8fafc; padding: 1px 6px; border-radius: 4px; }
.original-evidence p { font-size: 13px; }
.flag-list { list-style: none; padding: 0; margin: 8px 0 0; font-size: 13px; }
.flag-list .ok { color: #15803d; }
.flag-list .bad { color: #b45309; font-weight: 600; }
.evidence-list .data-table { font-size: 12px; }
.evi-form { margin-top: 14px; border-top: 1px dashed var(--border); padding-top: 12px; }
.form-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; }
.form-row label { display: flex; flex-direction: column; font-size: 12px; color: var(--muted); gap: 4px; }
.form-row input, .form-row select { border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; font-size: 13px; min-width: 140px; }
.action-row { display: flex; gap: 10px; flex-wrap: wrap; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
.hint { font-size: 12px; color: var(--muted); margin: 8px 0 0; }
.check-list { list-style: none; padding: 0; margin: 0 0 10px; font-size: 13px; display: flex; flex-direction: column; gap: 6px; }
.ok-text { color: #15803d; }
.warn-text { color: #b45309; }
.event-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.event-list li { display: grid; grid-template-columns: 160px 90px 1fr; gap: 8px; font-size: 12px; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px; }
.event-list small { grid-column: 1 / -1; color: var(--muted); }
.event-type { color: #1d4ed8; font-weight: 600; }
.result-banner { position: sticky; bottom: 12px; background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; font-size: 13px; }
.result-banner.ok-text { border-color: #bbf7d0; background: #f0fdf4; }
.result-banner.error-text { border-color: #fecaca; background: #fef2f2; }
</style>
