import { SEED_ROWS } from './seed'
import type { EntryRow, OfflineQueueItem, CrossModuleLink } from './types'
import type { HandoverEvidence, HandoverEvent, HandoverItem } from '@/domain/handover-takeover/types'

// ── IndexedDB 离线持久化层 ──
const DB_NAME = 'patrol-notes-db'
const DB_VERSION = 2
const ENTRIES_STORE = 'entries'
const QUEUE_STORE = 'offline-queue'
const LINKS_STORE = 'cross-links'
const SYNC_STORE = 'sync-meta'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// ── IndexedDB 连接 ──
let dbPromise: Promise<IDBDatabase> | null = null

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB 不可用'))
  }
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(ENTRIES_STORE)) {
        db.createObjectStore(ENTRIES_STORE, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        const queueStore = db.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
        queueStore.createIndex('createdAt', 'createdAt')
      }
      if (!db.objectStoreNames.contains(LINKS_STORE)) {
        const linksStore = db.createObjectStore(LINKS_STORE, { keyPath: 'id' })
        linksStore.createIndex('sourceModule', 'sourceModule')
        linksStore.createIndex('targetModule', 'targetModule')
      }
      if (!db.objectStoreNames.contains(SYNC_STORE)) {
        db.createObjectStore(SYNC_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = (event) => {
      resolve((event.target as IDBOpenDBRequest).result)
    }
    request.onerror = () => void reject(request.error || new Error('IndexedDB 打开失败'))
    request.onblocked = () => {
      console.warn('IndexedDB 被阻塞，关闭旧连接后重试')
      setTimeout(() => { dbPromise = null; void openDB() }, 1000)
    }
  })
  return dbPromise
}

async function idbGet(storeName: string, key: string): Promise<unknown> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const store = tx.objectStore(storeName)
    const request = store.get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const request = store.put(value)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const request = store.delete(key)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbGetAll(storeName: string): Promise<unknown[]> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const store = tx.objectStore(storeName)
    const request = store.getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// ── localStorage 回退 ──
const STORAGE_KEY = 'patrol-notes:entries'

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

// ── 内存缓存 ──
let cache: Record<string, EntryRow[]> | null = null

async function ensureCache(): Promise<Record<string, EntryRow[]>> {
  if (cache) return cache
  try {
    const stored = await idbGet(ENTRIES_STORE, 'entries') as Record<string, EntryRow[]> | undefined
    if (stored && Object.keys(stored).length > 0) {
      cache = { ...clone(SEED_ROWS), ...stored }
    } else {
      cache = readStorage()
      await persistCache()
    }
  } catch {
    cache = readStorage()
  }
  return cache
}

async function persistCache(): Promise<void> {
  if (!cache) return
  try {
    await idbPut(ENTRIES_STORE, { key: 'entries', value: cache })
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache))
    }
  } catch {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache))
    }
  }
}

export async function allRows(): Promise<Record<string, EntryRow[]>> {
  return ensureCache()
}

export function allRowsSync(): Record<string, EntryRow[]> {
  if (cache) return cache
  return readStorage()
}

export async function listRows(key: string): Promise<EntryRow[]> {
  const all = await ensureCache()
  return all[key] ?? []
}

export async function saveRows(key: string, rows: EntryRow[]): Promise<void> {
  const all = await ensureCache()
  const next = { ...all, [key]: rows }
  cache = next
  await persistCache()
}

export async function resetRows(key: string): Promise<EntryRow[]> {
  const rows = clone(SEED_ROWS[key] ?? [])
  await saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

// ── 接班办理（逐项签收）专用集合 ──
// 与业务模块的 EntryRow 分开存储，避免污染通用工作台列表。
const HANDOVER_TAKEOVER_KEY = 'patrol-notes:handover-takeover'

export type HandoverTakeoverState = {
  items: HandoverItem[]
  evidences: HandoverEvidence[]
  events: HandoverEvent[]
}

import { HANDOVER_TAKEOVER_SEED } from './handover-seed'

function readTakeoverStorage(): HandoverTakeoverState {
  const fallback: HandoverTakeoverState = {
    items: HANDOVER_TAKEOVER_SEED.items.map(clone),
    evidences: HANDOVER_TAKEOVER_SEED.evidences.map(clone),
    events: HANDOVER_TAKEOVER_SEED.events.map(clone),
  }
  if (typeof window === 'undefined' || !window.localStorage) return fallback
  const raw = window.localStorage.getItem(HANDOVER_TAKEOVER_KEY)
  if (!raw) {
    window.localStorage.setItem(HANDOVER_TAKEOVER_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Partial<HandoverTakeoverState>
    return {
      items: Array.isArray(parsed.items) && parsed.items.length ? parsed.items : fallback.items,
      evidences: Array.isArray(parsed.evidences) ? parsed.evidences : fallback.evidences,
      events: Array.isArray(parsed.events) ? parsed.events : fallback.events,
    }
  } catch {
    window.localStorage.setItem(HANDOVER_TAKEOVER_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let takeoverCache: HandoverTakeoverState | null = null

function persistTakeover(): void {
  if (!takeoverCache) return
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(HANDOVER_TAKEOVER_KEY, JSON.stringify(takeoverCache))
  }
}

export function getTakeoverStateSync(): HandoverTakeoverState {
  if (!takeoverCache) takeoverCache = readTakeoverStorage()
  return takeoverCache
}

export function saveTakeoverState(state: HandoverTakeoverState): void {
  takeoverCache = state
  persistTakeover()
}

export async function getTakeoverState(): Promise<HandoverTakeoverState> {
  return getTakeoverStateSync()
}

export function resetTakeoverState(): HandoverTakeoverState {
  const fresh: HandoverTakeoverState = {
    items: HANDOVER_TAKEOVER_SEED.items.map(clone),
    evidences: HANDOVER_TAKEOVER_SEED.evidences.map(clone),
    events: HANDOVER_TAKEOVER_SEED.events.map(clone),
  }
  saveTakeoverState(fresh)
  return fresh
}

// ── 离线队列管理 ──
export async function enqueueOffline(item: Omit<OfflineQueueItem, 'id' | 'createdAt' | 'retryCount'>): Promise<string> {
  const id = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  const queueItem: OfflineQueueItem = { ...item, id, createdAt: Date.now(), retryCount: 0 }
  try {
    await idbPut(QUEUE_STORE, queueItem)
  } catch {
    // localStorage fallback
  }
  return id
}

export async function getPendingQueue(): Promise<OfflineQueueItem[]> {
  try {
    const items = await idbGetAll(QUEUE_STORE) as OfflineQueueItem[]
    return items.sort((a, b) => a.createdAt - b.createdAt)
  } catch {
    return []
  }
}

export async function updateQueueItem(id: string, updates: Partial<OfflineQueueItem>): Promise<void> {
  try {
    const existing = await idbGet(QUEUE_STORE, id) as OfflineQueueItem | undefined
    if (existing) {
      await idbPut(QUEUE_STORE, { ...existing, ...updates })
    }
  } catch {
    // ignore
  }
}

export async function removeQueueItem(id: string): Promise<void> {
  try {
    await idbDelete(QUEUE_STORE, id)
  } catch {
    // ignore
  }
}

export async function clearQueue(): Promise<void> {
  // clearing not needed currently
}

// ── 跨模块关联 ──
export async function createLink(link: Omit<CrossModuleLink, 'id' | 'createdAt'>): Promise<string> {
  const id = `link-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  const fullLink: CrossModuleLink = { ...link, id, createdAt: Date.now() }
  try {
    await idbPut(LINKS_STORE, fullLink)
  } catch {
    // ignore
  }
  return id
}

export async function getLinksBySource(sourceModule: string, sourceId: number): Promise<CrossModuleLink[]> {
  try {
    const all = await idbGetAll(LINKS_STORE) as CrossModuleLink[]
    return all.filter(l => l.sourceModule === sourceModule && l.sourceId === sourceId)
  } catch {
    return []
  }
}

export async function getLinksByTarget(targetModule: string, targetId: number): Promise<CrossModuleLink[]> {
  try {
    const all = await idbGetAll(LINKS_STORE) as CrossModuleLink[]
    return all.filter(l => l.targetModule === targetModule && l.targetId === targetId)
  } catch {
    return []
  }
}

// ── 同步元数据 ──
export async function getSyncMeta(key: string): Promise<number> {
  try {
    const meta = await idbGet(SYNC_STORE, key) as { key: string; lastSynced: number } | undefined
    return meta?.lastSynced ?? 0
  } catch {
    return 0
  }
}

export async function setSyncMeta(key: string, lastSynced: number): Promise<void> {
  try {
    await idbPut(SYNC_STORE, { key, lastSynced })
  } catch {
    // ignore
  }
}