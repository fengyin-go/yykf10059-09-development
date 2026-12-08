import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import PatrolDashboard from '@/views/PatrolDashboard.vue'
import OfflineSyncView from '@/views/OfflineSyncView.vue'
import TakeoverListView from '@/views/TakeoverListView.vue'
import HandoverTakeoverDetail from '@/views/HandoverTakeoverDetail.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/dashboard', name: 'dashboard', component: PatrolDashboard },
    { path: '/sync', name: 'sync', component: OfflineSyncView },
    { path: '/handover-takeover', name: 'takeover-list', component: TakeoverListView },
    { path: '/handover-takeover/sheet/:sheetId', name: 'takeover-detail', component: HandoverTakeoverDetail },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router