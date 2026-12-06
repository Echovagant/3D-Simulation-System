<template>
  <section class="wb-panel" aria-label="审计流面板">
    <div class="wb-panel-head">
      <h3 class="wb-panel-title">审计流</h3>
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
    <!-- 三个筛选并排一行：面板窄时最后一个自动换到下一行 -->
    <div class="wb-panel-filters">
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
      <select
        v-model="sourceModel"
        class="wb-round-select"
        aria-label="来源过滤"
        title="只看力是谁定的某一种条目"
      >
        <option value="all">全部来源</option>
        <option
          v-for="origin in sourceOptions"
          :key="origin"
          :value="origin"
          :title="originNote(origin)"
        >
          {{ originLabel(origin) }}
        </option>
      </select>
    </div>

    <p v-if="!store.currentSessionId" class="wb-empty-line">选中会话后这里开始滚动审计流。</p>
    <template v-else>
      <!-- 共多少条是后端数出来的总数，不是已加载的行数；更早的没加载时另起一行说 -->
      <p
        class="wb-poll-line"
        :class="{ error: Boolean(store.logsError) }"
        data-testid="wb-poll-line"
      >
        <template v-if="store.logsError">{{ store.logsError }}</template>
        <template v-else-if="store.logsLoading">正在取审计流…</template>
        <template v-else-if="store.auditPaused"
          >已暂停刷新 · 停在 {{ store.logsTotal }} 条</template
        >
        <template v-else
          >每 {{ pollSeconds }} 秒轮询 · 共 {{ store.logsTotal }} 条 · 最新在最上</template
        >
      </p>
      <p v-if="olderCount > 0" class="wb-poll-line" data-testid="wb-loaded-line">
        已显示最近 {{ store.logs.length }} 条，更早的还有 {{ olderCount }} 条
      </p>
      <!-- 回看某一步时：说清在看第几步、快照取到没有、之后有没有新步，给一个显眼的「回到最新」 -->
      <p v-if="store.isReplaying" class="wb-replay-line" data-testid="wb-replay-line">
        <span>
          回看 R{{ store.viewedStep?.roundIndex }}·S{{ store.viewedStep?.stepIndex }}
          <template v-if="store.snapshotPending">· 正在取快照…</template>
          <template v-else-if="store.viewedSnapshot?.status === 'error'">· 快照没取到</template>
          <template v-else-if="store.viewedSnapshot?.status !== 'ready'">· 没有快照</template>
          <template v-else-if="store.newerStepCount > 0"
            >· 之后又有 {{ store.newerStepCount }} 步</template
          >
        </span>
        <button type="button" class="wb-mini-btn wb-resume-btn" @click="store.viewStep(null)">
          回到最新
        </button>
      </p>

      <!--
        表格按筛选结果显示，曲线画已加载的全程（更早的行没加载时在曲线下面写明）：
        筛「被拒」或「LLM」时也看得到这几步落在整局的什么位置。
        换会话时整块重建，展开行与滚动位置自然归零。
        点一行 = 选中那一步：视口画它的快照，详情停靠在视口旁边（表格窄，不在这里展开）；
        再点一次或点「回到最新」取消，自己发了新动作也会取消。
      -->
      <WorkbenchTrail
        :key="store.currentSessionId"
        :rows="visibleLogs"
        :series="store.logs"
        :expanded-id="store.viewedStepId"
        :expandable="false"
        :empty-text="emptyText"
        :note="chartNote"
        :older-count="olderCount"
        :older-loading="store.olderLogsLoading"
        :older-error="store.olderLogsError"
        @toggle="toggleRow"
        @jump="jumpToRow"
        @load-older="store.loadOlderLogs()"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useGymWorkbenchStore, AUDIT_POLL_INTERVAL_MS } from '@/stores/gymWorkbenchStore'
import type { GymStepLogItem } from '@/services/api/gymWorkbench'
import { originLabel, originNote, stepOrigin, type StepOrigin } from '@/services/gym/stepTrace'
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

/**
 * 结果过滤只在界面上做，筛的是已加载的行。行数不多的会话一进来就取齐了；
 * 更早的行没加载时筛不到它们，空结果里会写明还有多少条没加载。
 */
type StatusFilter = 'all' | 'applied' | 'rejected' | 'ended'
const statusModel = ref<StatusFilter>('all')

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

/**
 * 来源筛选同样只在界面上做；「这一步的力是谁定的」。
 * LLM 路线上分四种：模型这次出的 / 沿用上一次的 / 没答上用了更早一次模型出的力 / 没答上规则顶上的。
 */
type SourceFilter = 'all' | StepOrigin
const sourceModel = ref<SourceFilter>('all')

/** 来源的固定顺序：下拉里按这个次序列，叫法与表格、步详情是同一套 */
const SOURCE_ORDER: StepOrigin[] = [
  'manual',
  'llm',
  'llm-reused',
  'llm-stale',
  'rule-fallback',
  'rule',
  'client',
  'none',
]

/** 只列这个会话里出现过的来源，免得选到一个空结果 */
const sourceOptions = computed(() =>
  SOURCE_ORDER.filter((origin) => store.logs.some((item) => stepOrigin(item) === origin)),
)

const matchesSource = (
  item: Pick<GymStepLogItem, 'source' | 'sourceMeta'>,
  filter: SourceFilter,
): boolean => filter === 'all' || stepOrigin(item) === filter

/** 按筛选后的日志，最新在最上 */
const visibleLogs = computed(() =>
  [...store.logs]
    .filter((item) => matchesStatus(item, statusModel.value) && matchesSource(item, sourceModel.value))
    .reverse(),
)

/** 比已加载的行更早、还没取的行数（总数是后端数的，已加载的行不一定从头开始） */
const olderCount = computed(() => Math.max(store.logsTotal - store.logs.length, 0))

/** 曲线只有后半段时如实说从哪一步画起；行都加载了就不说 */
const chartNote = computed(() => {
  const first = store.logs[0]
  if (!first || olderCount.value === 0) return ''
  return `曲线从 R${first.roundIndex}·S${first.stepIndex} 画起（更早的 ${olderCount.value} 条没加载）`
})

/** 一行都没有时的话：在取、没取到、真的没有、被筛选筛光了，各说各的 */
const emptyText = computed(() => {
  if (store.logs.length > 0) {
    return olderCount.value > 0
      ? `已加载的条目里没有符合筛选的（更早的还有 ${olderCount.value} 条没加载）。`
      : '这个筛选下没有条目。'
  }
  if (store.logsLoading) return '正在取审计流…'
  if (store.logsError) return '审计流没取到，上面写了原因。'
  return '还没有审计条目——发一个动作试试。'
})

/** 切换会话时把过滤重置：旧会话的回合号对不上新会话 */
watch(
  () => store.currentSessionId,
  () => {
    if (roundModel.value !== EMPTY_ROUND) roundModel.value = EMPTY_ROUND
    statusModel.value = 'all'
    sourceModel.value = 'all'
  },
)

/** 选中的那一行就是视口正在回看的那一步（状态在 store 里，视口与停靠的详情共用） */
const toggleRow = (id: number): void => {
  store.viewStep(store.viewedStep?.id === id ? null : id)
}

/** 点了曲线上的某一步：被筛掉的先放回表格（只放开把它挡掉的那一个筛选），再选中并滚到那一行 */
const jumpToRow = async (id: number): Promise<void> => {
  const target = store.logs.find((item) => item.id === id)
  if (target) {
    if (!matchesStatus(target, statusModel.value)) statusModel.value = 'all'
    if (!matchesSource(target, sourceModel.value)) sourceModel.value = 'all'
  }
  store.viewStep(id)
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
  justify-content: space-between;
  gap: 6px;
}

.wb-panel-filters {
  display: flex;
  flex-wrap: wrap;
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
  flex: 1 1 auto;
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

.wb-replay-line {
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.wb-resume-btn {
  color: var(--accent);
  border-color: rgba(var(--accent-rgb), 0.5);
}

.wb-poll-line.error {
  color: var(--danger);
}
</style>
