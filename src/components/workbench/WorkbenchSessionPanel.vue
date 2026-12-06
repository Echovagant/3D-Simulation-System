<template>
  <section class="wb-panel" aria-label="Gym 会话面板">
    <div class="wb-panel-head">
      <h3 class="wb-panel-title">会话</h3>
      <button
        type="button"
        class="wb-mini-btn"
        title="刷新会话列表"
        :disabled="store.creating"
        @click="onRefresh"
      >
        刷新
      </button>
    </div>

    <p v-if="store.listError" class="wb-error-line">{{ store.listError }}</p>

    <!-- 实时演练交接：成功横幅 / 无动态物体警告 / 没有交接数据 -->
    <div v-if="handoffNotices.length" class="wb-handoff-block" role="status">
      <p
        v-for="(notice, index) in handoffNotices"
        :key="index"
        class="wb-handoff-note"
        :class="notice.tone"
      >
        {{ notice.text }}
      </p>
    </div>

    <!-- 会话列表 -->
    <ul class="wb-session-list">
      <li v-if="store.sessions.length === 0" class="wb-empty-line">
        还没有会话——在下方表单建一个
      </li>
      <li v-for="item in store.sessions" :key="item.sessionId">
        <button
          type="button"
          class="wb-session-item"
          :class="{ active: item.sessionId === store.currentSessionId }"
          :title="item.sessionId"
          @click="store.selectSession(item.sessionId)"
        >
          <span class="wb-session-id">{{ shortId(item.sessionId) }}</span>
          <span class="wb-session-meta">
            第 {{ item.step }}/{{ item.maxSteps }} 步
            <template v-if="item.terminated"> · 终局</template>
            <template v-else-if="item.truncated"> · 截断</template>
          </span>
        </button>
      </li>
    </ul>

    <!-- 新建会话：填表单，发出去的是场景文档 + 会话参数（JSON 见「查看将发送的 JSON」） -->
    <div class="wb-form-block">
      <h4 class="wb-form-title">新建会话</h4>

      <div class="wb-field-row">
        <div class="wb-field wb-field-grow">
          <label class="wb-field-label" for="wb-scene-name">场景名称</label>
          <input id="wb-scene-name" v-model="draft.name" type="text" />
        </div>
        <div class="wb-field wb-field-steps">
          <label class="wb-field-label" for="wb-max-steps">回合上限</label>
          <input id="wb-max-steps" v-model="draft.maxSteps" type="text" inputmode="numeric" />
        </div>
      </div>

      <div class="wb-list-head">
        <span class="wb-field-label">
          物体
          <span class="wb-list-count">{{ draft.objects.length }}</span>
        </span>
        <button
          v-for="type in ADDABLE_TYPES"
          :key="type"
          type="button"
          class="wb-mini-btn"
          :title="`添加一个${DRAFT_TYPE_LABELS[type]}`"
          @click="addObject(type)"
        >
          + {{ DRAFT_TYPE_LABELS[type] }}
        </button>
      </div>

      <article
        v-for="(object, index) in draft.objects"
        :key="object.key"
        class="wb-object"
        :class="`wb-object--${object.role}`"
      >
        <div class="wb-object-head">
          <select
            class="wb-object-type"
            :aria-label="`第 ${index + 1} 个物体的类型`"
            :value="object.type"
            :disabled="object.type === 'model'"
            :title="object.type === 'model' ? '模型的碰撞数据来自导入，这里不能改类型' : object.uuid"
            @change="changeType(object, $event)"
          >
            <option v-for="type in TYPE_OPTIONS" :key="type" :value="type" :disabled="type === 'model'">
              {{ DRAFT_TYPE_LABELS[type] }}
            </option>
          </select>
          <input
            v-model="object.name"
            class="wb-object-name"
            type="text"
            :aria-label="`第 ${index + 1} 个物体的名称`"
            placeholder="名称（可不填）"
          />
          <button
            type="button"
            class="wb-object-remove"
            :title="`移除这个${DRAFT_TYPE_LABELS[object.type]}`"
            @click="removeObject(object.key)"
          >
            ×
          </button>
        </div>

        <label class="wb-field-label wb-role-label">
          角色
          <select v-model="object.role" class="wb-object-role">
            <option value="agent">智能体 · 受控，有目标点</option>
            <option value="dynamic">动态物体 · 会被撞动</option>
            <option value="static">障碍物 · 固定不动</option>
            <option v-if="object.role === 'keep'" value="keep">运动学 · 按导入时的原样</option>
          </select>
        </label>

        <div class="wb-num-grid">
          <label
            v-for="axis in POSITION_AXES"
            :key="`position-${axis}`"
            class="wb-num"
            :for="fieldId(`position-${axis}`, object.key)"
          >
            位置 {{ axis.toUpperCase() }}
            <input
              :id="fieldId(`position-${axis}`, object.key)"
              v-model="object.position[axis]"
              type="text"
              inputmode="decimal"
            />
          </label>
        </div>

        <div v-if="object.type === 'sphere'" class="wb-num-grid">
          <label class="wb-num" :for="fieldId('size-x', object.key)">
            直径
            <input
              :id="fieldId('size-x', object.key)"
              :value="object.scale.x"
              type="text"
              inputmode="decimal"
              @input="setDiameter(object, ($event.target as HTMLInputElement).value)"
            />
          </label>
        </div>
        <div v-else class="wb-num-grid">
          <label v-for="axis in POSITION_AXES" :key="`size-${axis}`" class="wb-num" :for="fieldId(`size-${axis}`, object.key)">
            {{ SIZE_LABELS[axis] }}
            <input
              :id="fieldId(`size-${axis}`, object.key)"
              v-model="object.scale[axis]"
              type="text"
              inputmode="decimal"
            />
          </label>
        </div>

        <div v-if="object.role === 'agent'" class="wb-num-grid">
          <label v-for="axis in TARGET_AXES" :key="`target-${axis}`" class="wb-num" :for="fieldId(`target-${axis}`, object.key)">
            目标 {{ axis.toUpperCase() }}
            <input
              :id="fieldId(`target-${axis}`, object.key)"
              v-model="object.target[axis]"
              type="text"
              inputmode="decimal"
            />
          </label>
        </div>

        <template v-if="object.role !== 'keep'">
          <div class="wb-num-grid">
            <label v-if="object.role !== 'static'" class="wb-num" :for="fieldId('mass', object.key)">
              质量 kg
              <input
                :id="fieldId('mass', object.key)"
                v-model="object.mass"
                type="text"
                inputmode="decimal"
                placeholder="按体积"
              />
            </label>
            <label class="wb-num" :for="fieldId('friction', object.key)">
              摩擦
              <input
                :id="fieldId('friction', object.key)"
                v-model="object.friction"
                type="text"
                inputmode="decimal"
                placeholder="默认"
              />
            </label>
            <label class="wb-num" :for="fieldId('restitution', object.key)">
              弹性
              <input
                :id="fieldId('restitution', object.key)"
                v-model="object.restitution"
                type="text"
                inputmode="decimal"
                placeholder="默认"
              />
            </label>
          </div>
          <p v-if="object.role === 'agent'" class="wb-object-hint">{{ forceLimitHint(object) }}</p>
        </template>
      </article>

      <p v-if="draft.inactive.length" class="wb-note-line">
        另有 {{ draft.inactive.length }} 个不参与仿真的物体，创建时原样带入。
        <span
          v-for="item in draft.inactive"
          :key="item.key"
          class="wb-inactive-item"
        >
          {{ item.label }}
          <button
            type="button"
            class="wb-object-remove"
            :title="`不带上${item.label}`"
            @click="removeInactive(item.key)"
          >
            ×
          </button>
        </span>
      </p>

      <div class="wb-list-tools">
        <button
          type="button"
          class="wb-mini-btn"
          title="换成两个 1 kg 立方体、各朝一边的双智能体示例"
          @click="fillExample('team')"
        >
          填入双智能体示例
        </button>
        <button
          type="button"
          class="wb-mini-btn"
          title="换回一个立方体智能体的默认演示"
          @click="fillExample('solo')"
        >
          单智能体演示
        </button>
        <button
          type="button"
          class="wb-mini-btn"
          :aria-expanded="importOpen"
          @click="importOpen = !importOpen"
        >
          从 JSON 导入
        </button>
      </div>

      <div v-if="importOpen" class="wb-import">
        <textarea
          v-model="importText"
          class="wb-textarea"
          rows="5"
          spellcheck="false"
          placeholder="粘贴场景文档（场景编辑器导出的 JSON），或这里「将发送的 JSON」"
          aria-label="要导入的场景 JSON"
        ></textarea>
        <p v-if="importError" class="wb-error-line">{{ importError }}</p>
        <button type="button" class="wb-mini-btn" @click="importFromJson">导入到表单</button>
      </div>

      <details class="wb-details">
        <summary>物理参数（可选，留空用默认值）</summary>
        <div class="wb-num-grid">
          <label class="wb-num">
            重力
            <input v-model="draft.params.gravityY" type="text" inputmode="decimal" placeholder="-9.81" />
          </label>
          <label class="wb-num">
            时间步长
            <input v-model="draft.params.dt" type="text" inputmode="decimal" placeholder="1/60" />
          </label>
          <label class="wb-num">
            初始竖直速度
            <input
              v-model="draft.params.initialVelocityY"
              type="text"
              inputmode="decimal"
              placeholder="0"
            />
          </label>
          <label class="wb-num">
            全局摩擦
            <input v-model="draft.params.friction" type="text" inputmode="decimal" placeholder="不覆盖" />
          </label>
          <label class="wb-num">
            全局弹性
            <input
              v-model="draft.params.restitution"
              type="text"
              inputmode="decimal"
              placeholder="不覆盖"
            />
          </label>
        </div>
      </details>

      <details class="wb-details">
        <summary>查看将发送的 JSON</summary>
        <template v-if="requestJson">
          <pre class="wb-json-preview">{{ requestJson }}</pre>
          <button type="button" class="wb-mini-btn" @click="copyJson">
            {{ copied ? '已复制' : '复制' }}
          </button>
        </template>
        <p v-else class="wb-note-line">{{ buildProblem }}——填好后这里显示将要发送的 JSON。</p>
      </details>

      <div class="wb-form-actions">
        <p v-if="formError" class="wb-error-line">{{ formError }}</p>

        <button
          type="button"
          class="wb-primary-btn"
          :disabled="store.creating"
          @click="onCreate"
        >
          {{ store.creating ? '创建中…' : '创建会话' }}
        </button>
      </div>
    </div>

    <!-- 当前会话参数回显：生效参数 / 丢键 / 回落键 / 力上限，来自 create/reset 响应 -->
    <div v-if="store.currentParams" class="wb-echo-block">
      <h4 class="wb-form-title">
        当前参数口径
        <span v-if="forceLimitText" class="wb-echo-limit">{{ forceLimitText }}</span>
      </h4>
      <dl class="wb-echo-list">
        <div v-for="row in effectiveRows" :key="row.key" class="wb-echo-row">
          <dt>{{ row.key }}</dt>
          <dd :class="{ nullable: row.value === 'null' }">{{ row.value }}</dd>
        </div>
      </dl>
      <p v-if="store.currentParams.droppedParamKeys.length" class="wb-echo-note dropped">
        丢键：{{ store.currentParams.droppedParamKeys.join('、') }}
      </p>
      <p v-if="store.currentParams.defaultedParamKeys.length" class="wb-echo-note defaulted">
        回落键：{{ store.currentParams.defaultedParamKeys.join('、') }}
      </p>
      <p v-if="!store.currentParams.droppedParamKeys.length && !store.currentParams.defaultedParamKeys.length" class="wb-echo-note ok">
        无丢键、无回落键——传什么生效什么
      </p>
    </div>

    <button
      v-if="store.currentSessionId"
      type="button"
      class="wb-danger-btn"
      :disabled="store.creating"
      @click="onDelete"
    >
      销毁当前会话
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useGymWorkbenchStore } from '@/stores/gymWorkbenchStore'
import {
  DRAFT_TYPE_LABELS,
  FORCE_PER_KG,
  buildSessionRequest,
  createObjectDraft,
  createSoloDraft,
  createTeamDraft,
  draftFromScene,
  importSessionJson,
  type DraftType,
  type SessionDraft,
  type SessionObjectDraft,
} from './sessionDraft'
import { clearAiLabHandoff, readAiLabHandoff, type AiLabHandoff } from '@/utils/aiLabHandoff'

const store = useGymWorkbenchStore()
// 测试与独立挂载时可能没有路由器；交接预填本身不依赖 query，缺省时按 key 是否存在决定
const route = useRoute()

/** 能新添加的类型；模型只能从导入的场景里来 */
const ADDABLE_TYPES: readonly DraftType[] = ['cube', 'sphere', 'ramp']
/** 类型下拉的选项（模型一项只为展示，选不了） */
const TYPE_OPTIONS: readonly DraftType[] = ['cube', 'sphere', 'ramp', 'model']
/** 三个轴：位置与尺寸共用 */
const POSITION_AXES = ['x', 'y', 'z'] as const
/** 尺寸三个轴的中文名 */
const SIZE_LABELS: Record<(typeof POSITION_AXES)[number], string> = { x: '宽', y: '高', z: '深' }
/** 目标点的两个轴（水平面） */
const TARGET_AXES = ['x', 'z'] as const

/** 每个物体一行的输入框 id：同一个字段在不同物体上要能分开 */
const fieldId = (name: string, key: string): string => `wb-${name}-${key}`

/** 表单内容：默认是一个立方体智能体的演示场景 */
const draft = ref<SessionDraft>(createSoloDraft())

/** 表单校验没过时的第一处错误 */
const formError = ref('')

/** 「从 JSON 导入」 */
const importOpen = ref(false)
const importText = ref('')
const importError = ref('')

/** 复制按钮的回执 */
const copied = ref(false)

/** 实时演练交接的提示：成功横幅、无动态物体警告、没有交接数据 */
const handoffNotices = ref<Array<{ tone: 'info' | 'warning'; text: string }>>([])

const buildResult = computed(() => buildSessionRequest(draft.value))
const requestJson = computed(() =>
  buildResult.value.ok ? JSON.stringify(buildResult.value.input, null, 2) : '',
)
const buildProblem = computed(() =>
  buildResult.value.ok ? '' : buildResult.value.error,
)

/**
 * 把交接数据填进表单——只预填，不自动创建会话。
 *
 * 用户仍要自己检查物体/目标点/回合上限后点「创建会话」：交接的是场地快照，
 * 参数口径是否合适只有看过的人能判断。
 */
const applyHandoff = (handoff: AiLabHandoff): void => {
  const { draft: imported } = draftFromScene({
    scene: handoff.scene,
    agents: handoff.agents,
    target: handoff.target,
    maxSteps: handoff.maxSteps,
  })
  draft.value = imported

  const objects = handoff.scene.objects
  const obstacleCount = objects.filter((object) => object.physics?.type === 'static').length
  const dynamicCount = objects.filter((object) => object.physics?.type === 'dynamic').length
  const agentCount = handoff.agents.length

  const notices: Array<{ tone: 'info' | 'warning'; text: string }> = [
    {
      tone: 'info',
      text: `已从实时演练载入：${obstacleCount} 个障碍 + ${agentCount} 个智能体；检查参数后点创建会话`,
    },
  ]
  if (dynamicCount === 0) {
    notices.push({
      tone: 'warning',
      text: '场景里没有动态物体，Gym 需要至少一个动态物体才能创建会话——把一个物体设成智能体，或添加一个',
    })
  }
  handoffNotices.value = notices

  // 一次有效：读完即删，下次进入评测台不重复预填
  clearAiLabHandoff()
}

onMounted(() => {
  const fromPlayground = route?.query?.from === 'playground'
  const handoff = readAiLabHandoff()
  if (!handoff) {
    if (fromPlayground) {
      handoffNotices.value = [
        {
          tone: 'warning',
          text: '没有找到可用的实时演练交接数据，请回到实时演练重新点「去评测台」',
        },
      ]
    }
    return
  }
  applyHandoff(handoff)
})

const addObject = (type: DraftType): void => {
  const used = new Set(draft.value.objects.map((object) => object.uuid))
  draft.value.objects.push(createObjectDraft(type, used))
  formError.value = ''
}

const removeObject = (key: string): void => {
  draft.value.objects = draft.value.objects.filter((object) => object.key !== key)
  formError.value = ''
}

const removeInactive = (key: string): void => {
  draft.value.inactive = draft.value.inactive.filter((item) => item.key !== key)
}

/** 换类型：新添加的物体可以在三种基础体之间换；模型只能保持原样 */
const changeType = (object: SessionObjectDraft, event: Event): void => {
  const next = (event.target as HTMLSelectElement).value as DraftType
  if (next === 'model' || object.type === 'model') return
  object.type = next
}

/** 球体只有一个尺寸：直径同时写进三个轴 */
const setDiameter = (object: SessionObjectDraft, value: string): void => {
  object.scale = { x: value, y: value, z: value }
}

/** 力上限只跟质量有关（30 × 质量）：填了质量就能提前告诉用户，省得发了才被拒 */
const forceLimitHint = (object: SessionObjectDraft): string => {
  const mass = Number(object.mass.trim())
  if (object.mass.trim() === '' || !Number.isFinite(mass) || mass <= 0) {
    return '力上限 = 30 × 质量；质量留空时按体积估，创建后显示'
  }
  return `力上限 ${(FORCE_PER_KG * mass).toFixed(2)} N（30 × 质量 ${mass} kg）`
}

/** 一键换成示例（单智能体演示 / 双智能体示例） */
const fillExample = (which: 'solo' | 'team'): void => {
  draft.value = which === 'team' ? createTeamDraft() : createSoloDraft()
  formError.value = ''
  store.listError = ''
}

const importFromJson = (): void => {
  const imported = importSessionJson(importText.value)
  if (!imported.ok) {
    importError.value = imported.error
    return
  }
  draft.value = imported.result.draft
  importError.value = ''
  importText.value = ''
  importOpen.value = false
  formError.value = ''
  const warnings = imported.result.warnings
  if (warnings.length) {
    handoffNotices.value = warnings.map((text) => ({ tone: 'warning', text }))
  }
}

const copyJson = async (): Promise<void> => {
  try {
    await navigator.clipboard.writeText(requestJson.value)
    copied.value = true
  } catch {
    // 剪贴板不可用（非安全上下文 / 权限被拒）：文本就在上面，手动选中复制
    copied.value = false
  }
}

/** 会话 id 只留前 8 位，完整 id 放 title */
const shortId = (id: string): string => id.slice(0, 8)

/** 生效参数的展示行（保持固定顺序，friction/restitution 缺省时如实写 null） */
const effectiveRows = computed(() => {
  const params = store.currentParams?.effectiveParams
  if (!params) return []
  const entries: Array<[string, string | number | boolean | null]> = [
    ['重力 gravityY', params.gravityY],
    ['摩擦 friction', params.friction],
    ['弹性 restitution', params.restitution],
    ['步长 dt', params.dt],
    ['步数 steps', params.steps],
    ['轨迹 trace', params.trace],
    ['初速 initialVelocityY', params.initialVelocityY],
  ]
  return entries.map(([key, value]) => ({
    key,
    value: value === null ? 'null' : typeof value === 'boolean' ? (value ? '开' : '关') : String(value),
  }))
})

const forceLimitText = computed(() => {
  const limit = store.currentParams?.forceLimit
  return typeof limit === 'number' ? `力上限 ${limit.toFixed(2)}N` : ''
})

const onCreate = async (): Promise<void> => {
  const result = buildSessionRequest(draft.value)
  if (!result.ok) {
    formError.value = result.error
    return
  }
  formError.value = ''
  await store.createSession(result.input)
}

const onDelete = async (): Promise<void> => {
  await store.deleteCurrent()
}

const onRefresh = async (): Promise<void> => {
  await store.refreshSessions()
}
</script>

<style scoped>
.wb-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  overflow-y: auto;
}

.wb-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.wb-panel-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-1);
}

.wb-mini-btn {
  padding: 3px 10px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-mini-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--text-1);
}

.wb-error-line {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}

/* 实时演练交接提示：成功一条，缺动态物体时再加一条警告 */
.wb-handoff-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.wb-handoff-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.wb-handoff-note.info {
  color: var(--text-2);
}

.wb-handoff-note.warning {
  color: var(--accent-2);
}

.wb-empty-line {
  font-size: 12px;
  color: var(--text-3);
  padding: 6px 0;
}

.wb-session-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wb-session-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 6px 10px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
}

.wb-session-item:hover {
  background: var(--bg-hover);
}

.wb-session-item.active {
  border-color: rgba(var(--accent-rgb), 0.5);
  background: var(--accent-soft);
}

.wb-session-id {
  font-family: var(--font-mono);
  font-size: 12px;
}

.wb-session-meta {
  font-size: 11px;
  color: var(--text-3);
}

.wb-form-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.wb-form-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.wb-field-label {
  font-size: 12px;
  color: var(--text-2);
}

.wb-field-row {
  display: flex;
  gap: 8px;
}

.wb-field {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wb-field-grow {
  flex: 1 1 0;
}

.wb-field-steps {
  flex: 0 0 96px;
}

/* 表单里的输入框：数字用文本框自己校验（留空、非数字都要能分清） */
.wb-field input,
.wb-num input,
.wb-import .wb-textarea {
  width: 100%;
  padding: 4px 8px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 12px;
  color-scheme: dark;
}

.wb-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wb-list-head .wb-field-label {
  margin-right: auto;
}

.wb-list-count {
  font-family: var(--font-mono);
  color: var(--text-3);
}

.wb-list-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 物体卡片：左边一条角色色，一眼分得清谁受控、谁是障碍 */
.wb-object {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-left: 2px solid var(--border-strong);
  border-radius: var(--radius-sm);
}

.wb-object--agent {
  border-left-color: var(--accent);
}

.wb-object--dynamic {
  border-left-color: var(--accent-2);
}

.wb-object-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wb-object-type,
.wb-object-role {
  padding: 3px 6px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
  color-scheme: dark;
}

.wb-object-type {
  flex: 0 0 auto;
  font-family: var(--font-mono);
}

.wb-object-type:disabled {
  color: var(--text-3);
  cursor: not-allowed;
}

.wb-object-name {
  flex: 1 1 0;
  min-width: 0;
  padding: 3px 8px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color-scheme: dark;
}

.wb-object-remove {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  background: transparent;
  color: var(--text-3);
  border: none;
  border-radius: var(--radius-sm);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.wb-object-remove:hover {
  color: var(--danger);
  background: var(--bg-hover);
}

.wb-role-label {
  display: flex;
  align-items: center;
  gap: 8px;
}

.wb-object-role {
  flex: 1 1 0;
  min-width: 0;
}

.wb-num-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.wb-num {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
}

.wb-object-hint,
.wb-note-line {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}

.wb-inactive-item {
  margin-left: 6px;
  white-space: nowrap;
}

.wb-inactive-item .wb-object-remove {
  width: 16px;
  height: 16px;
  font-size: 12px;
  vertical-align: middle;
}

.wb-import {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wb-textarea {
  width: 100%;
  padding: 6px 8px;
  background: var(--bg-inset);
  color: var(--text-1);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  resize: vertical;
  color-scheme: dark;
}

.wb-details {
  padding: 6px 10px;
  background: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.wb-details summary {
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}

.wb-details[open] summary {
  margin-bottom: 8px;
}

.wb-json-preview {
  margin: 0 0 8px;
  max-height: 260px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-2);
  white-space: pre;
}

/* 主按钮贴在滚动区底部：物体多、表单变长时，不用滚到底也能点「创建会话」 */
.wb-form-actions {
  position: sticky;
  bottom: -1px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: auto;
  padding: 8px 0 2px;
  background-color: var(--bg-panel);
}

.wb-primary-btn {
  padding: 8px 12px;
  background-color: var(--accent-strong);
  color: var(--accent-on);
  border: none;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.wb-primary-btn:hover:not(:disabled) {
  background-color: var(--accent-strong-hover);
}

.wb-primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.wb-danger-btn {
  padding: 6px 12px;
  background: transparent;
  color: var(--danger);
  border: 1px solid var(--danger);
  border-radius: var(--radius-sm);
  font-size: 12px;
  cursor: pointer;
}

.wb-danger-btn:hover:not(:disabled) {
  background: rgba(240, 97, 106, 0.12);
}

/* 参数回显区 */
.wb-echo-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--bg-inset);
  border-radius: var(--radius-sm);
}

.wb-echo-limit {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--accent);
}

.wb-echo-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.wb-echo-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.wb-echo-row dt {
  color: var(--text-3);
}

.wb-echo-row dd {
  margin: 0;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-1);
}

.wb-echo-row dd.nullable {
  color: var(--text-3);
}

.wb-echo-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
}

.wb-echo-note.dropped {
  color: var(--danger);
}

.wb-echo-note.defaulted {
  color: var(--accent-2);
}

.wb-echo-note.ok {
  color: var(--text-3);
}
</style>
