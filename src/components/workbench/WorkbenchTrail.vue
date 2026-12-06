<template>
  <div class="wb-trail">
    <!-- 距离曲线 + reward 柱：横轴是步数，被拒的步在最下面打一道红杠；点一下跳到那一步 -->
    <div
      class="wb-spark"
      :class="{ clickable: spark.clickable }"
      :title="spark.clickable ? '点一下跳到那一步' : undefined"
      @click="onChartClick"
    >
      <svg
        v-if="spark.line"
        class="wb-spark-svg"
        viewBox="0 0 300 56"
        preserveAspectRatio="none"
        :aria-label="sparkTitle"
      >
        <polyline :points="spark.area" class="wb-spark-area" />
        <polyline :points="spark.line" class="wb-spark-line" />
        <line
          v-if="spark.targetY !== null"
          :x1="0"
          :x2="300"
          :y1="spark.targetY"
          :y2="spark.targetY"
          class="wb-spark-target"
        />
        <line
          v-for="tick in spark.rejected"
          :key="tick"
          :x1="tick"
          :x2="tick"
          y1="48"
          y2="54"
          class="wb-spark-reject"
        />
      </svg>
      <p v-else class="wb-spark-empty">发几个动作后，这里画出智能体离目标还有多远</p>
      <svg v-if="spark.bars.length" class="wb-reward-svg" viewBox="0 0 300 20" preserveAspectRatio="none" aria-label="每一步的 reward">
        <line :x1="0" :x2="300" :y1="10" :y2="10" class="wb-reward-base" />
        <rect
          v-for="bar in spark.bars"
          :key="bar.key"
          :x="bar.x"
          :y="bar.y"
          :width="bar.width"
          :height="bar.height"
          class="wb-reward-bar"
        />
      </svg>
      <div class="wb-spark-axis">
        <span>{{ spark.line ? spark.maxLabel : '' }}</span>
        <span>距目标（m）{{ spark.line ? `· 目标线 ${TARGET_DISTANCE} m` : '· 横轴是步数' }}</span>
        <span>{{ spark.line ? spark.minLabel : '' }}</span>
      </div>
      <p v-if="spark.bars.length" class="wb-reward-caption">
        reward · 柱子向上为正、向下为负{{ spark.bucketed ? ' · 步数多，每根是连续几步的平均' : '' }}
      </p>
      <!-- 曲线只有后半段时（更早的行没加载）如实说从哪一步画起 -->
      <p v-if="note" class="wb-reward-caption" data-testid="wb-trail-note">{{ note }}</p>
    </div>

    <div class="wb-log-scroll">
      <table class="wb-log-table">
        <colgroup>
          <col class="wb-col-step" />
          <col class="wb-col-state" />
          <col class="wb-col-force" />
          <col class="wb-col-distance" />
          <col class="wb-col-reward" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">步</th>
            <th scope="col" title="被拒 / 终局 / 截断写结果，其余写这一步的力是谁定的">结果/来源</th>
            <th scope="col" class="wb-num-col" title="这一步施加的力：X 方向, Z 方向，单位牛">力 (X, Z)</th>
            <th scope="col" class="wb-num-col">距离 m</th>
            <th scope="col" class="wb-num-col">reward</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="rows.length === 0">
            <td colspan="5" class="wb-log-empty">{{ emptyText }}</td>
          </tr>
          <template v-for="item in rows" :key="item.id">
            <tr
              :id="rowDomId(item.id)"
              class="wb-log-row"
              :class="[stateOf(item), { open: expandedId === item.id }]"
              :title="expandedId === item.id ? '收起详情' : '看这一步的详情'"
              @click="emit('toggle', item.id)"
            >
              <td>
                <span class="wb-step">R{{ item.roundIndex }}·S{{ item.stepIndex }}</span>
              </td>
              <td class="wb-state-cell">
                <span class="wb-dot" :class="stateOf(item)"></span>
                <span v-if="stateText(item)" class="wb-state-text" :class="stateOf(item)">
                  {{ stateText(item) }}
                </span>
                <!--
                  正常施加的行写这一步的力是谁定的：人工 / LLM / LLM 沿用 / LLM 旧值 / 规则顶上 / 规则 / 外部；
                  旧行没记。这一栏窄，只放得下短叫法，完整的一句话放在悬停提示里
                -->
                <span v-else class="wb-source-text" :title="sourceNote(item)">
                  {{ sourceLabel(item) }}
                </span>
              </td>
              <td class="wb-num-col">{{ formatForce(item.forceX) }}, {{ formatForce(item.forceZ) }}</td>
              <td class="wb-num-col">{{ item.distance === null ? '—' : formatNum(item.distance) }}</td>
              <td class="wb-num-col">{{ item.reward === null ? '—' : formatNum(item.reward) }}</td>
            </tr>
            <tr v-if="expandable && expandedId === item.id" class="wb-log-detail">
              <td colspan="5">
                <WorkbenchStepDetail
                  :row="item"
                  :snapshot-state="snapshotStateOf?.(item)"
                  @retry-snapshot="emit('retrySnapshot', item.id)"
                />
              </td>
            </tr>
          </template>
          <!-- 更早的行没加载时，表格末尾给一个入口（表格最新在上，更早的行接在下面） -->
          <tr v-if="olderCount > 0 || olderError" class="wb-log-older">
            <td colspan="5">
              <button
                type="button"
                class="wb-load-older"
                :disabled="olderLoading"
                @click="emit('loadOlder')"
              >
                {{ olderLoading ? '正在取更早的条目…' : `加载更早的 ${olderCount} 条` }}
              </button>
              <span v-if="olderError" class="wb-load-older-error">{{ olderError }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { GymStepLogItem } from '@/services/api/gymWorkbench'
import { sourceLabel, sourceNote, type StepSnapshotState } from '@/services/gym/stepTrace'
import WorkbenchStepDetail from './WorkbenchStepDetail.vue'

/**
 * 一步动作的轨迹：距离曲线 + reward 柱 + 审计表格。
 *
 * 只负责显示，不拉数据、不轮询——数据从哪来、要不要暂停刷新，由用它的地方决定
 * （评测台的审计流面板，或批量评测结果里某一次 run 的回看）。
 * 行的顺序照传入的样子渲染；曲线按时间先后画。
 * 选中的行下面可以内嵌这一步的只读详情（WorkbenchStepDetail）；不要内嵌时关掉 expandable。
 * 更早的行没加载时由调用方告诉它还剩多少，表格末尾出「加载更早」，点了交给调用方去取。
 */
// 布尔入参不传时 Vue 会把它当成 false，所以默认值必须写在 withDefaults 里，不能用 ?? 兜
const props = withDefaults(
  defineProps<{
    /** 表格里的行（调用方决定最新在上还是在下） */
    rows: GymStepLogItem[]
    /** 画曲线用的完整序列，按时间先后；不给就按 rows 画 */
    series?: GymStepLogItem[]
    /** 选中的那一行（高亮；内嵌详情展开的也是它）；null = 没有选中 */
    expandedId: number | null
    /** 一行都没有时的话 */
    emptyText?: string
    /**
     * 选中的行下面要不要内嵌展开详情。默认展开；调用方自己另有地方显示详情时关掉
     * （评测台把它停靠在视口旁边，右栏表格窄，展开会被挤到折叠线以下）
     */
    expandable?: boolean
    /** 曲线下方的一句说明（比如曲线只画了后半段时） */
    note?: string
    /** 比传入的行更早、还没加载的行数；0 = 都加载了，不出「加载更早」 */
    olderCount?: number
    /** 正在取更早的行 */
    olderLoading?: boolean
    /** 取更早的行失败的原因 */
    olderError?: string
    /** 某一行的快照取到哪一步了（内嵌详情要画这一步之后的场地）；不展开详情时不用给 */
    snapshotStateOf?: (row: GymStepLogItem) => StepSnapshotState | undefined
  }>(),
  { expandable: true, olderCount: 0, olderLoading: false },
)

const emit = defineEmits<{
  /** 点了某一行：展开 / 收起由调用方决定 */
  toggle: [id: number]
  /** 点了曲线：按横向位置找到最近的一步 */
  jump: [id: number]
  /** 点了「加载更早」 */
  loadOlder: []
  /** 内嵌详情里快照没取到，用户点了重试 */
  retrySnapshot: [id: number]
}>()

/** 成功判据：最终距离不超过这个数（与批量评测同一口径） */
const TARGET_DISTANCE = 0.5

const rowDomId = (id: number): string => `wb-log-row-${id}`

type RowState = 'ok' | 'rejected' | 'done' | 'truncated'
type RowLike = { applied: boolean; terminated: boolean; truncated: boolean }

/** 一行的状态：被拒 > 终局 > 截断 > 已施加 */
const stateOf = (item: RowLike): RowState => {
  if (!item.applied) return 'rejected'
  if (item.terminated) return 'done'
  if (item.truncated) return 'truncated'
  return 'ok'
}

/** 只有需要人看一眼的状态才写文字，正常施加的只留一个点 */
const stateText = (item: RowLike): string => {
  const state = stateOf(item)
  if (state === 'rejected') return '被拒'
  if (state === 'done') return '终局'
  if (state === 'truncated') return '截断'
  return ''
}

const formatNum = (value: number): string =>
  Number.isFinite(value) ? value.toFixed(2) : String(value)

/** 力是整数或半牛级别的数：最多留两位小数，不补零（15 而不是 15.00） */
const formatForce = (value: number): string =>
  Number.isFinite(value) ? String(Number(value.toFixed(2))) : String(value)

/** 图表画布：上面一段画距离曲线，最下面一条留给「被拒」的红杠；reward 柱单独一条 */
const SPARK = { width: 300, top: 4, bottom: 44, rewardBase: 10, rewardMax: 8 } as const

/** reward 柱最多画这么多根；步数更多时每根代表连续几步的平均值 */
const MAX_REWARD_BARS = 360

interface RewardBar {
  key: string
  x: number
  y: number
  width: number
  height: number
}

const spark = computed(() => {
  const rows = props.series ?? props.rows
  const last = rows.length - 1
  const xAt = (index: number): number => (index / Math.max(last, 1)) * SPARK.width
  const applied = rows
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.applied && item.distance !== null)

  const rejected = rows
    .map((item, index) => (item.applied ? null : +xAt(index).toFixed(1)))
    .filter((tick): tick is number => tick !== null)

  const base = {
    line: '',
    area: '',
    targetY: null as number | null,
    rejected,
    bars: [] as RewardBar[],
    bucketed: false,
    maxLabel: '',
    minLabel: '',
    clickable: last >= 1,
  }
  if (applied.length < 2) return base

  const distances = applied.map(({ item }) => item.distance as number)
  // 目标线要画得出来：纵轴的下端至少压到 0.5 m
  const max = Math.max(...distances)
  const min = Math.min(...distances, TARGET_DISTANCE)
  const span = max - min || 1
  const x = (index: number): number => +xAt(index).toFixed(1)
  const y = (value: number): number =>
    +(SPARK.top + (1 - (value - min) / span) * (SPARK.bottom - SPARK.top)).toFixed(1)
  const line = applied.map(({ item, index }) => `${x(index)},${y(item.distance as number)}`).join(' ')
  const area = `0,${SPARK.bottom} ${line} ${SPARK.width},${SPARK.bottom}`

  const rewards = applied
    .map(({ item, index }) => ({ item, index, value: item.reward }))
    .filter(
      (entry): entry is { item: GymStepLogItem; index: number; value: number } =>
        entry.value !== null && Number.isFinite(entry.value),
    )
  const rewardScale = Math.max(...rewards.map((entry) => Math.abs(entry.value)), 1e-9)
  const slot = SPARK.width / Math.max(last, 1)
  // 步数多于一根柱子能分到的像素时，每根代表连续几步的平均值——上万步也不铺上万个节点
  const bucketSize = Math.ceil(rewards.length / MAX_REWARD_BARS)
  const bars: RewardBar[] = []
  for (let start = 0; start < rewards.length; start += bucketSize) {
    const group = rewards.slice(start, start + bucketSize)
    const value = group.reduce((sum, entry) => sum + entry.value, 0) / group.length
    const height = Math.max((Math.abs(value) / rewardScale) * SPARK.rewardMax, 0.5)
    const width = Math.max(slot * bucketSize * 0.6, 0.4)
    const center = (x(group[0].index) + x(group[group.length - 1].index)) / 2
    bars.push({
      key: String(group[0].item.id),
      x: +(center - width / 2).toFixed(1),
      y: value >= 0 ? SPARK.rewardBase - height : SPARK.rewardBase,
      width: +width.toFixed(1),
      height: +height.toFixed(1),
    })
  }

  return {
    ...base,
    line,
    area,
    targetY: y(TARGET_DISTANCE),
    bars,
    bucketed: bucketSize > 1,
    maxLabel: max.toFixed(2),
    minLabel: Math.min(...distances).toFixed(2),
  }
})

const sparkTitle = computed(() =>
  spark.value.line
    ? `距目标最远 ${spark.value.maxLabel} m，最近 ${spark.value.minLabel} m`
    : '还没有距离数据',
)

/** 点图表：按横向位置找到最近的一步，交给调用方去展开、滚动 */
const onChartClick = (event: MouseEvent): void => {
  const rows = props.series ?? props.rows
  if (rows.length < 2) return
  const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (bounds.width <= 0) return
  const ratio = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
  emit('jump', rows[Math.round(ratio * (rows.length - 1))].id)
}
</script>

<style scoped>
.wb-trail {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}

/* 距离曲线 + reward 柱 */
.wb-spark {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px 6px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.wb-spark.clickable {
  cursor: pointer;
}

.wb-spark.clickable:hover {
  border-color: var(--border-strong);
}

.wb-spark-svg {
  display: block;
  width: 100%;
  height: 56px;
  overflow: visible;
}

.wb-spark-line {
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.5;
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
}

.wb-spark-area {
  fill: rgba(var(--accent-rgb), 0.1);
  stroke: none;
}

.wb-spark-target {
  stroke: rgba(var(--accent-rgb), 0.55);
  stroke-width: 1;
  stroke-dasharray: 4 3;
  vector-effect: non-scaling-stroke;
}

.wb-spark-reject {
  stroke: var(--danger);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}

.wb-spark-empty {
  margin: 0;
  height: 56px;
  display: flex;
  align-items: center;
  font-size: 12px;
  color: var(--text-3);
}

.wb-spark-axis {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-3);
}

.wb-spark-axis span {
  font-variant-numeric: tabular-nums;
}

.wb-reward-svg {
  display: block;
  width: 100%;
  height: 20px;
  overflow: visible;
}

.wb-reward-base {
  stroke: var(--border-strong);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
}

.wb-reward-bar {
  fill: rgba(var(--accent-rgb), 0.75);
}

.wb-reward-caption {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}

/* 审计表格 */
.wb-log-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
}

.wb-log-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  table-layout: fixed;
}

.wb-log-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 4px;
  background-color: var(--bg-panel);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-3);
  text-align: left;
  white-space: nowrap;
}

/* 数值列的列头跟着数字一起右对齐 */
.wb-log-table th.wb-num-col {
  text-align: right;
}

.wb-col-step {
  width: 60px;
}

.wb-col-state {
  width: 62px;
}

/* 力这一列吃剩余宽度；两列数值列按 12px 等宽字体的最长内容定 */
.wb-col-distance {
  width: 54px;
}

.wb-col-reward {
  width: 52px;
}

.wb-log-table td {
  padding: 5px 4px;
  border-bottom: 1px solid var(--border-subtle);
  color: var(--text-2);
  white-space: nowrap;
}

.wb-log-row {
  cursor: pointer;
}

/*
 * 状态写在行左侧的 2px 色条上；悬停与展开也只用色条表示，不改底色——
 * 警示红落在更亮的底色上会掉到 4.5:1 以下，而「被拒」两个字用的就是它。
 */
.wb-log-row td:first-child {
  box-shadow: inset 2px 0 0 var(--border-strong);
}

.wb-log-row.rejected td:first-child {
  box-shadow: inset 2px 0 0 var(--danger);
}

.wb-log-row.done td:first-child {
  box-shadow: inset 2px 0 0 var(--accent);
}

.wb-log-row.truncated td:first-child {
  box-shadow: inset 2px 0 0 var(--accent-2);
}

.wb-log-row:hover td:first-child {
  box-shadow: inset 3px 0 0 var(--border-strong);
}

.wb-log-row.rejected:hover td:first-child {
  box-shadow: inset 3px 0 0 var(--danger);
}

.wb-log-row.open td {
  color: var(--text-1);
  font-weight: 500;
}

.wb-log-row.open td:first-child {
  box-shadow: inset 3px 0 0 var(--accent);
}

.wb-num-col {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.wb-step {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}

.wb-state-cell {
  display: flex;
  align-items: center;
  gap: 4px;
}

.wb-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.wb-dot.ok {
  background-color: var(--success);
}

.wb-dot.rejected {
  background-color: var(--danger);
}

.wb-dot.done {
  background-color: var(--accent);
}

.wb-dot.truncated {
  background-color: var(--accent-2);
}

.wb-state-text {
  font-size: 12px;
  font-weight: 400;
}

.wb-state-text.rejected {
  color: var(--danger);
}

.wb-state-text.done {
  color: var(--accent);
}

.wb-state-text.truncated {
  color: var(--accent-2);
}

.wb-source-text {
  font-size: 12px;
  color: var(--text-3);
}

.wb-log-empty {
  padding: 10px 4px;
  color: var(--text-3);
}

/* 「加载更早」：表格末尾的一行，只有一个按钮和一句失败原因 */
.wb-log-older td {
  padding: 8px 4px;
  text-align: center;
  white-space: normal;
}

.wb-load-older {
  padding: 3px 10px;
  background: transparent;
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.4);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-load-older:hover:not(:disabled) {
  background: var(--accent-soft);
  border-color: var(--accent);
}

.wb-load-older:disabled {
  color: var(--text-3);
  border-color: var(--border-subtle);
  cursor: default;
}

.wb-load-older-error {
  margin-left: 8px;
  font-size: 12px;
  color: var(--danger);
}

/* 详情行：点一行才展开。底色用面板色，不用更亮的嵌入区色（见上面的对比度说明） */
.wb-log-detail td {
  padding: 8px 10px 10px;
  background-color: var(--bg-panel);
  border-left: 3px solid var(--accent);
  white-space: normal;
}
</style>
