<template>
  <section class="page takeover-page">
    <header class="page-head">
      <div>
        <h2>接班办理（逐项签收）</h2>
        <p class="page-desc">按交班单逐条接领，交出班与接入班的待办随每项签收更新；离线可继续办理已领到的工作。</p>
      </div>
      <div class="net-chip" :class="isOnline ? 'online' : 'offline'" data-testid="net-chip">
        <span class="dot"></span>{{ isOnline ? '在线' : '离线（本地办理）' }}
      </div>
    </header>

    <div class="stat-row">
      <article class="stat-card">
        <span class="stat-label">交接事项</span>
        <strong class="stat-value">{{ items.length }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">待领</span>
        <strong class="stat-value" data-testid="stat-pending">{{ countOf('待领') }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已接收（办理中）</span>
        <strong class="stat-value" data-testid="stat-claimed">{{ countOf('已接收') }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已完工</span>
        <strong class="stat-value" data-testid="stat-done">{{ countOf('已完工') }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">整单状态</span>
        <strong class="stat-value" :data-testid="`sheet-settled-${sheetId}`">{{ progress.settled ? '已结清归档' : '交接中（未归档）' }}</strong>
      </article>
    </div>

    <div class="shift-toggle" role="tablist" aria-label="班次视图切换">
      <button
        v-for="opt in viewModes"
        :key="opt.key"
        type="button"
        class="toggle-btn"
        :class="{ active: viewMode === opt.key }"
        :data-testid="`view-${opt.key}`"
        @click="viewMode = opt.key"
      >
        {{ opt.label }}
      </button>
    </div>

    <div class="card-list">
      <article
        v-for="item in visibleItems"
        :key="item.itemUid"
        class="handover-card"
        :data-testid="`item-card-${item.itemUid}`"
        :data-status="item.status"
      >
        <div class="card-top">
          <span class="seq-badge">第{{ cnSeq(item.seq) }}项</span>
          <strong class="item-title">{{ item.title }}</strong>
          <span class="status-pill" :class="`pill-${item.status}`">{{ item.status }}</span>
        </div>
        <p class="item-detail">{{ item.detail }}</p>
        <div class="item-meta">
          <span>事项身份：<code>{{ item.itemUid }}</code></span>
          <span>原班：{{ item.fromShift }}</span>
          <span>当前责任班：<b :data-testid="`owner-${item.itemUid}`">{{ item.ownerShift }}</b></span>
          <span v-if="item.witnessPending" class="warn">欠现场见证</span>
          <span v-if="item.originalReworkRequired" class="warn">原班待复测</span>
        </div>
        <div class="card-foot">
          <RouterLink class="btn primary" :to="`/handover-takeover/sheet/${item.sheetId}?item=${item.itemUid}`" :data-testid="`open-${item.itemUid}`">
            交接详情 / 签收
          </RouterLink>
        </div>
      </article>
      <p v-if="!visibleItems.length" class="empty-state">当前视图没有可显示的交接事项</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useNetworkStatus } from '@/pwa/network-status'
import { listTakeoverItems, getSheetProgress } from '@/api/handover-service'
import { HANDOVER_TAKEOVER_SEED, TAKEOVER_SHEET_ID } from '@/data/handover-seed'
import type { HandoverItem, HandoverItemStatus } from '@/domain/handover-takeover/types'

const { isOnline } = useNetworkStatus()
const sheetId = TAKEOVER_SHEET_ID
const items = ref<HandoverItem[]>(listTakeoverItems(sheetId))
const progress = ref(getSheetProgress(sheetId))

const viewModes = [
  { key: 'all', label: '全部事项' },
  { key: 'incoming', label: '接入班已领（夜班）' },
  { key: 'original', label: '原班留存（白班）' },
] as const
const viewMode = ref<(typeof viewModes)[number]['key']>('all')

const visibleItems = computed(() => {
  if (viewMode.value === 'incoming') return items.value.filter((i) => i.ownerShift !== i.fromShift)
  if (viewMode.value === 'original') return items.value.filter((i) => i.ownerShift === i.fromShift)
  return items.value
})

function countOf(status: HandoverItemStatus): number {
  return items.value.filter((i) => i.status === status).length
}

const CN = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
function cnSeq(seq: number): string {
  return CN[seq - 1] ?? String(seq)
}

// 保持引用（种子标识便于测试与重置说明）
void HANDOVER_TAKEOVER_SEED
</script>

<style scoped>
.takeover-page { padding: 16px; max-width: 720px; margin: 0 auto; }
.net-chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 4px 10px; border-radius: 999px; }
.net-chip .dot { width: 8px; height: 8px; border-radius: 50%; }
.net-chip.online { background: #f0fdf4; color: #166534; }
.net-chip.online .dot { background: #22c55e; }
.net-chip.offline { background: #fef2f2; color: #991b1b; }
.net-chip.offline .dot { background: #ef4444; }
.shift-toggle { display: flex; gap: 8px; margin: 12px 0; flex-wrap: wrap; }
.toggle-btn { border: 1px solid var(--border); background: #fff; border-radius: 999px; padding: 6px 14px; font-size: 13px; cursor: pointer; }
.toggle-btn.active { background: var(--brand); color: #fff; border-color: var(--brand); }
.card-list { display: flex; flex-direction: column; gap: 12px; }
.handover-card { background: #fff; border: 1px solid var(--border); border-radius: 12px; padding: 14px; }
.card-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.seq-badge { background: #eef2ff; color: #3730a3; font-size: 12px; border-radius: 6px; padding: 2px 8px; }
.item-title { font-size: 15px; }
.status-pill { margin-left: auto; font-size: 12px; border-radius: 999px; padding: 2px 10px; }
.pill-待领 { background: #f1f5f9; color: #475569; }
.pill-已接收 { background: #dbeafe; color: #1d4ed8; }
.pill-已完工 { background: #dcfce7; color: #15803d; }
.item-detail { color: var(--muted); font-size: 13px; margin: 8px 0; }
.item-meta { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #475569; }
.item-meta code { background: #f8fafc; padding: 1px 6px; border-radius: 4px; }
.item-meta .warn { color: #b45309; font-weight: 600; }
.card-foot { margin-top: 10px; display: flex; justify-content: flex-end; }
.btn { text-decoration: none; font-size: 13px; }
</style>
