<template>
  <div class="wb-step-detail">
    <div class="wb-step-head">
      <span class="wb-step-title">R{{ row.roundIndex }} · S{{ row.stepIndex }}</span>
      <button v-if="closable" type="button" class="wb-step-close" @click="emit('close')">收起</button>
    </div>
    <p class="wb-step-outcome" :class="outcome">{{ outcomeText }}</p>

    <!-- 这一步之后场地是什么样。列表不带快照：取到了才画，在路上、没有、没取到各有一句实话 -->
    <h4 class="wb-detail-title">这一步之后</h4>
    <dl v-if="observationLines(row, snapshotState).length" class="wb-detail-list">
      <div
        v-for="line in observationLines(row, snapshotState)"
        :key="line.label"
        class="wb-detail-row"
      >
        <dt>{{ line.label }}</dt>
        <dd>{{ line.value }}</dd>
      </div>
    </dl>
    <p
      v-else-if="snapshotState?.status === 'loading'"
      class="wb-step-muted"
      data-testid="wb-step-snapshot"
    >
      正在取这一步的快照…
    </p>
    <p
      v-else-if="snapshotState?.status === 'error'"
      class="wb-step-muted"
      data-testid="wb-step-snapshot"
    >
      快照没取到：{{ snapshotState.error }}
      <button type="button" class="wb-step-retry" @click="emit('retrySnapshot')">重试</button>
    </p>
    <p v-else class="wb-step-muted" data-testid="wb-step-snapshot">
      {{
        snapshotState === undefined && row.hasSnapshot
          ? '这一步的快照还没取'
          : '这一步没有留下观测快照，回放不了'
      }}
    </p>

    <h4 class="wb-detail-title">动作</h4>
    <dl class="wb-detail-list">
      <div class="wb-detail-row">
        <dt>力 (X, Z)</dt>
        <dd>{{ formatForce(row.forceX) }}, {{ formatForce(row.forceZ) }} N</dd>
      </div>
      <div class="wb-detail-row">
        <dt>力上限</dt>
        <dd>{{ formatForce(row.forceLimit) }} N</dd>
      </div>
      <div v-if="row.agentUuid" class="wb-detail-row">
        <dt>智能体</dt>
        <dd>{{ shortAgent(row.agentUuid) }}</dd>
      </div>
      <div class="wb-detail-row">
        <dt>距离</dt>
        <dd>{{ row.distance === null ? '—' : `${row.distance.toFixed(2)} m` }}</dd>
      </div>
      <div class="wb-detail-row">
        <dt>reward</dt>
        <dd>{{ row.reward === null ? '—' : row.reward.toFixed(2) }}</dd>
      </div>
      <div class="wb-detail-row">
        <dt>后端耗时</dt>
        <dd>{{ row.latencyMs }} ms</dd>
      </div>
      <div class="wb-detail-row">
        <dt>时间</dt>
        <dd>{{ formatTime(row.ts) }}</dd>
      </div>
    </dl>

    <!-- 这一步的力是谁定的：短叫法，后面跟一句说明（规则顶上的不标成 LLM） -->
    <h4 class="wb-detail-title">动作来源</h4>
    <p class="wb-step-source">
      <span>{{ sourceLabel(row) }}</span>
      <span v-if="sourceHeadlineNote(row)" class="wb-step-source-note" data-testid="wb-step-source-note">
        · {{ sourceHeadlineNote(row) }}
      </span>
    </p>
    <dl v-if="sourceDetailLines(row).length" class="wb-detail-list">
      <div v-for="line in sourceDetailLines(row)" :key="line.label" class="wb-detail-row">
        <dt>{{ line.label }}</dt>
        <!-- 提示词版本号在窄停靠栏里会折成三行：改成只在 @ 之后换行，两行读得完整 -->
        <dd v-if="line.label === '提示词'" class="wb-prompt-version" data-testid="wb-prompt-version">
          <template v-for="(part, index) in line.value.split('@')" :key="index">
            <span v-if="index > 0">@</span><wbr v-if="index > 0" />{{ part }}
          </template>
        </dd>
        <dd v-else>{{ line.value }}</dd>
      </div>
    </dl>
    <p v-else-if="row.source === null" class="wb-step-muted">
      这一行写在补留档之前，没有记录来源
    </p>
    <!-- 走托管通道的，把每一次对厂商的尝试按行号列出来 -->
    <WorkbenchCallRecords
      v-if="callRecordIds(row).length > 0"
      class="wb-step-calls"
      :ids="callRecordIds(row)"
    />

    <p v-if="row.errorCode" class="wb-step-error">
      <span class="wb-step-code">{{ row.errorCode }}</span>
      {{ explainErrorCode(row.errorCode) }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import WorkbenchCallRecords from '@/components/workbench/WorkbenchCallRecords.vue'
import type { GymStepLogItem } from '@/services/api/gymWorkbench'
import {
  callRecordIds,
  explainErrorCode,
  observationLines,
  sourceDetailLines,
  sourceHeadlineNote,
  sourceLabel,
  type StepSnapshotState,
} from '@/services/gym/stepTrace'

/**
 * 一步的只读详情：结果、这一步之后的观测、动作、来源（模型、提示词版本、是否收窄）。
 *
 * 只负责显示一行审计留档、不管选中状态；自己拉数据的地方只有
 * WorkbenchCallRecords（走托管通道的行按行号列出每次对厂商的尝试）。
 * 审计列表不带快照，所以这一步的场地由调用方按行号取好了通过 snapshotState 交进来。
 * 两个地方用它：评测台回看时停靠在视口旁边（带「收起」），
 * 批量评测结果里展开在某一行下面。
 */
const props = defineProps<{
  row: GymStepLogItem
  /** 这一行快照取到哪一步了；不给就只显示「还没取」 */
  snapshotState?: StepSnapshotState
  /** 右上角给一个「收起」（停靠在视口旁边时用） */
  closable?: boolean
}>()

const emit = defineEmits<{
  close: []
  /** 快照没取到，用户点了重试 */
  retrySnapshot: []
}>()

type Outcome = 'applied' | 'rejected' | 'done' | 'truncated'

/** 被拒 > 终局 > 截断 > 已施加 */
const outcome = computed<Outcome>(() => {
  if (!props.row.applied) return 'rejected'
  if (props.row.terminated) return 'done'
  if (props.row.truncated) return 'truncated'
  return 'applied'
})

const OUTCOME_TEXT: Record<Outcome, string> = {
  applied: '已施加',
  rejected: '被拒，物理没有推进',
  done: '已施加，回合到此结束',
  truncated: '已施加，步数用完',
}

const outcomeText = computed(() => OUTCOME_TEXT[outcome.value])

const formatTime = (ts: string): string => {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ts
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const shortAgent = (uuid: string): string => (uuid.length > 12 ? `${uuid.slice(0, 12)}…` : uuid)

/** 力最多留两位小数，不补零（15 而不是 15.00） */
const formatForce = (value: number): string =>
  Number.isFinite(value) ? String(Number(value.toFixed(2))) : String(value)
</script>

<style scoped>
.wb-step-detail {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-2);
}

.wb-step-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.wb-step-title {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}

.wb-step-close {
  padding: 2px 8px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-step-close:hover {
  color: var(--text-1);
  border-color: var(--border-strong);
}

.wb-step-outcome {
  margin: 0;
  font-size: 12px;
}

/* 结果的文字色只用落在面板底色上还够对比度的两个：警示红只在这里出现 */
.wb-step-outcome.rejected {
  color: var(--danger);
}

.wb-step-outcome.done,
.wb-step-outcome.truncated {
  color: var(--accent);
}

.wb-detail-title {
  margin: 10px 0 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
}

.wb-step-muted {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

/* 快照没取到时那句实话旁边的重试：不打断段落，贴着文字 */
.wb-step-retry {
  margin-left: 6px;
  padding: 0 6px;
  background: transparent;
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.5);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-step-retry:hover {
  border-color: var(--accent);
}

.wb-step-source {
  margin: 0;
  font-size: 12px;
  color: var(--text-1);
}

/* 叫法后面的那一句说明（沿用 / 旧值 / 规则顶上）：跟正文同色，换行了也读得清 */
.wb-step-source-note {
  margin-left: 8px;
  color: var(--text-2);
}

.wb-detail-list {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 10px;
}

.wb-detail-row {
  display: contents;
}

.wb-detail-row dt {
  color: var(--text-3);
}

.wb-detail-row dd {
  margin: 0;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
  overflow-wrap: anywhere;
}

.wb-step-calls {
  margin-top: 6px;
}

/* 提示词版本号：只在 @ 之后换行（wbr），不把内容哈希拆成三行 */
.wb-prompt-version {
  overflow-wrap: normal;
  word-break: normal;
}

.wb-step-error {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
}

.wb-step-code {
  margin-right: 6px;
  font-family: var(--font-mono);
  color: var(--danger);
}
</style>
