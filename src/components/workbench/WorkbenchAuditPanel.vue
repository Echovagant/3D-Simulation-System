<template>
  <section class="wb-panel" aria-label="审计流面板">
    <div class="wb-panel-head">
      <h3 class="wb-panel-title">审计流</h3>
      <select
        v-model.number="roundModel"
        class="wb-round-select"
        aria-label="回合过滤"
        title="只看某一回合的审计（归属过滤 = 当前会话）"
      >
        <option :value="EMPTY_ROUND">全部回合</option>
        <option v-for="round in roundOptions" :key="round" :value="round">第 {{ round }} 回合</option>
      </select>
      <select v-model="statusModel" class="wb-round-select" aria-label="结果过滤" title="只看某一种结果的条目">
        <option value="all">全部结果</option>
        <option value="applied">已施加</option>
        <option value="rejected">被拒</option>
        <option value="ended">终局 / 截断</option>
      </select>
      <button
        type="button"
        class="wb-mini-btn wb-pause-btn"
        :class="{ active: store.auditPaused }"
        :title="store.auditPaused ? '恢复自动刷新，并拉一次最新' : '先不刷新，方便慢慢看'"
        @click="togglePause"
      >
        {{ store.auditPaused ? '继续刷新' : '暂停刷新' }}
      </button>
    </div>

    <p v-if="!store.currentSessionId" class="wb-empty-line">选中会话后这里开始滚动审计流。</p>
    <template v-else>
      <p class="wb-poll-line" :class="{ error: Boolean(store.logsError) }">
        <template v-if="store.logsError">{{ store.logsError }}</template>
        <template v-else-if="store.auditPaused">已暂停刷新 · 停在 {{ store.logs.length }} 条</template>
        <template v-else>每 {{ pollSeconds }} 秒轮询 · 共 {{ store.logs.length }} 条 · 最新在最上</template>
      </p>

      <!--
        表格按筛选结果显示，曲线始终画全程：筛「被拒」时也看得到这几步落在整局的什么位置。
        换会话时整块重建，展开行与滚动位置自然归零。
      -->
      <WorkbenchTrail
        :key="store.currentSessionId"
        :rows="visibleLogs"
        :series="store.logs"
        :expanded-id="expandedId"
        :empty-text="store.logs.length === 0 ? '还没有审计条目——发一个动作试试。' : '这个筛选下没有条目。'"
        @toggle="toggleRow"
        @jump="jumpToRow"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useGymWorkbenchStore, AUDIT_POLL_INTERVAL_MS } from '@/stores/gymWorkbenchStore'
import WorkbenchTrail from './WorkbenchTrail.vue'

/** 回合过滤下拉里「全部」的哨兵值（select 的 value 只能是字符串，用 NaN 当哨兵不稳） */
const EMPTY_ROUND = -1

const store = useGymWorkbenchStore()

const pollSeconds = Math.round(AUDIT_POLL_INTERVAL_MS / 1000)

/**
 * 回合过滤的双向绑定。
 * select 值与 store 的 number | undefined 之间换一层：EMPTY_ROUND = 全部回合。
 */
const roundModel = computed<number>({
  get: () => store.logRoundFilter ?? EMPTY_ROUND,
  set: (value) => {
    store.setLogRoundFilter(value === EMPTY_ROUND ? undefined : value)
  },
})

/** 结果过滤只在界面上做：一屏最多两百条，不用再打后端 */
type StatusFilter = 'all' | 'applied' | 'rejected' | 'ended'
const statusModel = ref<StatusFilter>('all')

/** 展开详情的那一行（一次只展开一行） */
const expandedId = ref<number | null>(null)

/** 回合选项从当前日志里取，避免枚举到不存在的回合 */
const roundOptions = computed<number[]>(() =>
  [...new Set(store.logs.map((item) => item.roundIndex))].sort((a, b) => a - b),
)

type RowLike = { applied: boolean; terminated: boolean; truncated: boolean }

const matchesStatus = (item: RowLike, status: StatusFilter): boolean => {
  if (status === 'all') return true
  if (status === 'applied') return item.applied
  if (status === 'rejected') return !item.applied
  return item.terminated || item.truncated
}

/** 按筛选后的日志，最新在最上 */
const visibleLogs = computed(() =>
  [...store.logs].filter((item) => matchesStatus(item, statusModel.value)).reverse(),
)

/** 切换会话时把过滤重置：旧会话的回合号对不上新会话 */
watch(
  () => store.currentSessionId,
  () => {
    if (roundModel.value !== EMPTY_ROUND) roundModel.value = EMPTY_ROUND
    statusModel.value = 'all'
    expandedId.value = null
  },
)

const toggleRow = (id: number): void => {
  expandedId.value = expandedId.value === id ? null : id
}

/** 点了曲线上的某一步：被筛掉的先放回表格，再展开并滚到那一行 */
const jumpToRow = async (id: number): Promise<void> => {
  if (statusModel.value !== 'all' && !visibleLogs.value.some((item) => item.id === id)) {
    statusModel.value = 'all'
  }
  expandedId.value = id
  await nextTick()
  document.getElementById(`wb-log-row-${id}`)?.scrollIntoView?.({ block: 'nearest' })
}

const togglePause = (): void => {
  store.setAuditPaused(!store.auditPaused)
}
</script>

<style scoped>
.wb-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 0;
}

.wb-panel-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wb-panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
  white-space: nowrap;
}

.wb-round-select {
  min-width: 0;
  padding: 4px 6px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
  color-scheme: dark;
}

.wb-mini-btn {
  flex: 0 0 auto;
  padding: 3px 8px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.wb-mini-btn:hover {
  color: var(--text-1);
  border-color: var(--border-strong);
}

.wb-mini-btn.active {
  color: var(--accent);
  border-color: rgba(var(--accent-rgb), 0.5);
}

.wb-empty-line {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

.wb-poll-line {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

.wb-poll-line.error {
  color: var(--danger);
}
</style>
