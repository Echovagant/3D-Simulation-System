/**
 * Agent 工作台 · Gym 会话状态 + 智能体记忆状态。
 *
 * 会话列表 / 当前会话 / 执行结果 / 审计条目的唯一真源；
 * 记忆列表（owner 维度，与会话无关）与写入/删除/审计提炼也在这里。
 * 后端是可选增强：所有动作都不抛异常，失败写进对应的错误位，
 * 界面层按「后端不在」还是业务错误分流展示。
 *
 * 审计流轮询用 setInterval（默认 3s），组件卸载时要调 `dispose()`
 * 收掉定时器——store 不随组件销毁，不收会一直打后端。
 * 审计行只取一次最新的一页，之后每次轮询只取新行；更早的行默认不取
 * （行数不多的会话会一次取齐），要看点「加载更早」。回看某一步时才取那一步的快照。
 * 记忆列表不轮询：它不随动作执行变化，手动刷新/检索即可。
 */
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ApiError, isApiUnavailable } from '@/services/api/client'
import {
  createGymSession,
  deleteGymSession,
  getGymLog,
  getGymSessionScene,
  listGymLogs,
  listGymSessions,
  resetGymSession,
  stepGymSession,
  stepGymSessionBatch,
  type GymLogPage,
  type GymLogQuery,
  type GymObservation,
  type GymParamEcho,
  type GymSessionCreateInput,
  type GymSessionSummary,
  type GymStepLogItem,
  type GymStepResponse,
  type GymStepSource,
} from '@/services/api/gymWorkbench'
import {
  consolidateMemory as consolidateMemoryApi,
  createMemory as createMemoryApi,
  deleteMemory as deleteMemoryApi,
  listMemories as listMemoriesApi,
  searchMemories as searchMemoriesApi,
  type ConsolidateResult,
  type MemoryCreateInput,
  type MemoryItem,
} from '@/services/api/memory'
import { listKnowledge } from '@/services/api/knowledge'
import {
  provenanceOfProposal,
  trailPoints,
  type StepSnapshotState,
  type TrailPoint,
} from '@/services/gym/stepTrace'
import {
  buildGymDecisionMessages,
  buildGymDecisionSnapshot,
  GYM_DEFAULT_FORCE_LIMIT,
  KNOWLEDGE_DECISION_LIMIT,
  KNOWLEDGE_DECISION_QUERY,
  proposeForceAction,
  type ForceProposalSource,
  type GymDecisionSnapshot,
  type GymKnowledgeReference,
} from '@/services/llm/gymDecision'
import { useLlmStore } from './llmStore'

/** 审计流轮询间隔（毫秒） */
export const AUDIT_POLL_INTERVAL_MS = 3000

/** 审计流一次取多少行（与后端默认页大小一致） */
export const AUDIT_PAGE_SIZE = 200

/** 范围内的行数不超过这个数时，进面板就把更早的行一次取齐——曲线一进来就是全程 */
export const AUDIT_AUTO_LOAD_LIMIT = 1000

/** 一次执行的决策来源：LLM 提议还是手动/预设输入（手动不出网） */
export type GymActionSource = 'llm' | 'rule'

/** LLM 提议的留档：提议本身、是否被安全收窄、是否已送进执行面 */
export interface GymProposalRecord {
  /** 提议的动作（已过解析层安全校验，可直接送 step） */
  action: { forceX: number; forceZ: number }
  /** 决策来源留档：哪家服务商哪个模型出的主意 */
  source: ForceProposalSource
  /** 模型原始输出（截到 200 字符，排障用） */
  raw: string
  /** 合力模长超安全上限，被解析层等比缩回 */
  clamped: boolean
  /** 收窄前的原始提议（clamped 为 true 时才有值） */
  original: { forceX: number; forceZ: number } | null
  /** 本次决策注入的领域资料（id + 标题，面板展示用）；source 区分资料条目与程序性记忆 */
  references: Array<{ id: number; title: string; source?: 'knowledge' | 'memory' }>
  /** 是否已经送进执行面（送了但 422/网络失败也算送过，executed 为 false） */
  executed: boolean
  /** 托管通道的 token 用量（自带 Key 直连时没有） */
  usage?: { promptTokens?: number; completionTokens?: number }
  /** 这次用的提示词版本（正文的内容哈希） */
  promptVersion?: string
  /** 走托管通道时，这次提议对应的调用记录行号 */
  auditIds?: number[]
}

/** 多智能体协同的一轮：每个智能体的动作 + 共享资料引用 + 是否已执行 */
export interface GymTeamRun {
  proposals: Array<{
    uuid: string
    action: { forceX: number; forceZ: number }
    /** 这个智能体那次提议的留档：模型、提示词版本、是否收窄、原话 */
    provenance: GymStepSource
  }>
  references: Array<{ id: number; title: string }>
  executed: boolean
}

/**
 * 下一次提议真正会发送的内容（预览与实际请求共用一份构造，避免漂移）。
 */
export interface GymProposalContext {
  /** 观测快照（喂给模型的全部感知数据） */
  snapshot: GymDecisionSnapshot
  /** 检索到的注入资料；检索不到时为空数组 */
  references: GymKnowledgeReference[]
  /** 由 buildGymDecisionMessages 生成，顺序固定为 system → user */
  messages: Array<{ role: 'system' | 'user'; content: string }>
  /** 当前服务商的 id（写进审计行的 providerId 就是它，显示名由界面另取） */
  provider: string
  model: string
  /** 本次生效的力上限（牛），安全线取它的 80% */
  forceLimit: number
}

export type GymProposalContextResult =
  | { ok: true; context: GymProposalContext }
  | { ok: false; error: string }

/** 视口左上角的读数：第几回合、第几步、离目标多远 */
export interface ViewportHud {
  roundIndex: number
  stepIndex: number
  distance: number | null
  /** 正在回看历史的一步，不是最新 */
  replaying: boolean
  /** 这一步的快照取到了没有（补留档之前写的行没有） */
  hasSnapshot: boolean
  /** 快照还在路上：画面先留住上一帧，读数上如实说正在取 */
  snapshotPending: boolean
  /** 快照没取到的原因（后端应答了，但这次没成功）；null = 没出错 */
  snapshotError: string | null
}

/**
 * 把异常翻译成一句能直接显示的话。
 * 「后端不在」与业务错误是两回事：前者要提示部署状态，后者原样透出。
 */
const describeError = (error: unknown, fallback: string): string => {
  if (isApiUnavailable(error)) return fallback
  if (error instanceof ApiError) return error.message || fallback
  if (error instanceof Error && error.message) return error.message
  return fallback
}

/**
 * 这一行写完了没有。一步的行分两次提交：先落行（已施加，但还没有距离和快照），
 * 推完物理再回写。没写完的行之后会变，轮询时得重新取它。
 */
const isRowSettled = (row: Pick<GymStepLogItem, 'applied' | 'distance'>): boolean =>
  !(row.applied && row.distance === null)

/**
 * 把新取到的行并进已加载的行：同一个行号以新到的为准，顺序按写入先后。
 * 内容没变就返回 null——不换对象，界面不白刷一遍。
 */
const mergeLogRows = (
  current: GymStepLogItem[],
  incoming: GymStepLogItem[],
): GymStepLogItem[] | null => {
  if (incoming.length === 0) return null
  const byId = new Map(current.map((row) => [row.id, row]))
  let changed = false
  for (const row of incoming) {
    const known = byId.get(row.id)
    if (known !== undefined && JSON.stringify(known) === JSON.stringify(row)) continue
    byId.set(row.id, row)
    changed = true
  }
  if (!changed) return null
  return [...byId.values()].sort((left, right) => left.id - right.id)
}

export const useGymWorkbenchStore = defineStore('gymWorkbench', () => {
  const llmStore = useLlmStore()

  // ---- 状态 ----
  /** 本 owner 在场的会话摘要（列表面板用） */
  const sessions = ref<GymSessionSummary[]>([])
  /** 当前会话 id（空串 = 未选中） */
  const currentSessionId = ref('')
  /** 当前会话的参数回显（生效参数 / 丢键 / 回落键 / 力上限），来自 create/reset 响应 */
  const currentParams = ref<GymParamEcho | null>(null)
  /** 当前会话创建时提交的场景文档（3D 视口按它取几何类型与尺寸） */
  const currentScene = ref<Record<string, unknown> | null>(null)
  /** 最近一次观测（建会话 / reset / step 之后都会更新） */
  const lastObservation = ref<GymObservation | null>(null)
  /** 最近一次 step 的结果（不含观测，观测在 lastObservation 里） */
  const lastStep = ref<Omit<GymStepResponse, 'observation'> | null>(null)
  /** 最近一次动作执行失败的原因（所有失败共用一个位） */
  const stepError = ref('')
  /** 422 越界力的修复指令原文（核心卖点，单独一位好做醒目展示） */
  const repairHint = ref<{ code: string; message: string } | null>(null)
  /** 会话/列表级错误（创建、删除、列表刷新） */
  const listError = ref('')
  /**
   * 审计日志里已经加载的那一段（按写入先后）。更早的行要点「加载更早」才取，
   * 所以它不一定是从头开始的——从头到尾一共多少行看 logsTotal。
   */
  const logs = ref<GymStepLogItem[]>([])
  /** 当前范围（会话 + 回合过滤）里后端一共有多少行，不管加载没加载 */
  const logsTotal = ref(0)
  /** 比已加载的最早一行还早的行没取到 */
  const logsHasOlder = ref(false)
  /** 当前范围的第一页还在取（界面先说「正在取」，不先摆一句「还没有条目」） */
  const logsLoading = ref(false)
  /** 审计流拉取失败的原因 */
  const logsError = ref('')
  /** 正在取更早的一页 */
  const olderLogsLoading = ref(false)
  /** 取更早的一页失败的原因（与轮询失败分开：它不拦着轮询继续） */
  const olderLogsError = ref('')
  /** 审计日志的回合过滤（undefined = 全部回合） */
  const logRoundFilter = ref<number | undefined>(undefined)
  /** 审计流暂停刷新：用户要看某几行时不被轮询打断；恢复时立刻把落下的行补上 */
  const auditPaused = ref(false)
  /** 正在回看的审计行 id：视口画那一步的快照；null = 跟随最新 */
  const viewedStepId = ref<number | null>(null)
  /**
   * 回看用的快照，按行号缓存。列表不带快照——看到哪一步才取哪一步，
   * 取到的一直留着（行写完之后快照不会再变）。
   */
  const stepSnapshots = ref<Record<number, StepSnapshotState>>({})
  /** 正在提交动作 */
  const stepping = ref(false)
  /** 最近一次执行的决策来源（null = 本次选中会话还没发过动作） */
  const lastActionSource = ref<GymActionSource | null>(null)
  /** 正在请求 LLM 提议（含解析，不含 step） */
  const deciding = ref(false)
  /** LLM 提议环节的失败原因（与 stepError 分开：提议挂了不代表执行挂了） */
  const decisionError = ref('')
  /** 最近一次 LLM 提议与其处置记录（执行面板「LLM 提议动作」区用） */
  const lastProposal = ref<GymProposalRecord | null>(null)
  /** 多智能体协同：正在为每个受控物体请求提议并批量执行 */
  const teamActing = ref(false)
  /** 多智能体协同的失败原因（与单智能体 decisionError 分开） */
  const teamDecisionError = ref('')
  /** 最近一轮多智能体协同留档 */
  const lastTeamRun = ref<GymTeamRun | null>(null)
  /** 正在创建会话 */
  const creating = ref(false)
  /** 审计轮询定时器句柄（组件卸载必须收掉） */
  let auditTimer: ReturnType<typeof setInterval> | null = null
  /** 请求序号：换会话、换回合过滤之后，晚到的旧响应一律作废 */
  let logsRequestNo = 0
  /** 当前范围的第一页取到了没有：没取到之前轮询也走「先取最新一页」 */
  let logsLoaded = false
  /** 视口最近一次画过的观测：取下一张快照的路上先留着它，不闪成空场 */
  let lastShownObservation: GymObservation | null = null
  /** 轮询是否在跑：单独一个 ref——定时器句柄本身不需要响应式 */
  const auditPollingActive = ref(false)

  // ---- 记忆状态（owner 维度，与会话无关，不随选会话切换清空） ----
  /** 当前 owner 的记忆列表（最近访问优先；检索时为命中结果） */
  const memories = ref<MemoryItem[]>([])
  /** 记忆列表/检索失败的原因 */
  const memoriesError = ref('')
  /** 记忆写入/删除/提炼失败的原因（与列表失败分开，避免互相盖文案） */
  const memoryActionError = ref('')
  /** 正在写入一条记忆 */
  const memoryWriting = ref(false)
  /** 正在被删除的记忆 id（删完摘除；多条同时删时各自独立） */
  const memoryDeletingIds = ref<number[]>([])
  /** 正在跑审计提炼 */
  const consolidating = ref(false)
  /** 最近一次提炼的结果（面板行内展示；null = 还没跑过） */
  const consolidateResult = ref<ConsolidateResult | null>(null)

  // ---- 派生 ----
  /** 当前会话的摘要（列表里找得到才给） */
  const currentSession = computed<GymSessionSummary | null>(
    () => sessions.value.find((item) => item.sessionId === currentSessionId.value) ?? null,
  )
  /** 回看的那一行；日志刷新后它不在列表里了（换过滤、换会话）就当没在回看 */
  const viewedStep = computed<GymStepLogItem | null>(
    () => logs.value.find((item) => item.id === viewedStepId.value) ?? null,
  )
  const isReplaying = computed(() => viewedStep.value !== null)
  /** 回看的那一行快照取到哪一步了；没在回看是 undefined */
  const viewedSnapshot = computed<StepSnapshotState | undefined>(() =>
    viewedStepId.value === null ? undefined : stepSnapshots.value[viewedStepId.value],
  )
  /** 快照还在路上（正在取，或者这一行有快照但还没开始取） */
  const snapshotPending = computed(() => {
    const viewed = viewedStep.value
    if (!viewed) return false
    const state = viewedSnapshot.value
    return state?.status === 'loading' || (state === undefined && viewed.hasSnapshot)
  })
  /**
   * 视口该画的观测：回看时是那一步的快照。快照在路上、或者没取到，先留住上一帧
   * （读数上写着正在取 / 没取到，不冒充）；这一步没有快照就给 null，不拿最新观测充数。
   */
  const viewportObservation = computed<GymObservation | null>(() => {
    const viewed = viewedStep.value
    if (!viewed) return lastObservation.value
    const state = viewedSnapshot.value
    if (state?.status === 'ready') return state.snapshot
    const none = state?.status === 'missing' || (state === undefined && !viewed.hasSnapshot)
    return none ? null : lastShownObservation
  })
  // 同步盯着：视口每画过一帧就记下来。等下一次渲染再记的话，
  // 「刚来了一步、紧接着点开历史的一步」会来不及留住上一帧
  watch(
    viewportObservation,
    (value) => {
      if (value) lastShownObservation = value
    },
    { immediate: true, flush: 'sync' },
  )
  /**
   * 回看期间比它新的步数（多智能体一步有好几行，按步算不按行算）；
   * 来了新步也不打断回看，只提示。比已加载的行更新的行都在（取的是最新一头），
   * 所以数出来的就是真实的步数。
   */
  const newerStepCount = computed(() => {
    const viewed = viewedStep.value
    if (!viewed) return 0
    const viewedKey = `${viewed.roundIndex}:${viewed.stepIndex}`
    const newer = new Set<string>()
    for (const row of logs.value) {
      if (row.id <= viewed.id) continue
      const key = `${row.roundIndex}:${row.stepIndex}`
      if (key !== viewedKey) newer.add(key)
    }
    return newer.size
  })
  const viewportHud = computed<ViewportHud | null>(() => {
    const viewed = viewedStep.value
    if (viewed) {
      return {
        roundIndex: viewed.roundIndex,
        stepIndex: viewed.stepIndex,
        distance: viewed.distance,
        replaying: true,
        hasSnapshot: viewedSnapshot.value?.status === 'ready',
        snapshotPending: snapshotPending.value,
        snapshotError: viewedSnapshot.value?.status === 'error' ? viewedSnapshot.value.error : null,
      }
    }
    const observation = lastObservation.value
    if (!observation) return null
    return {
      roundIndex: logs.value.at(-1)?.roundIndex ?? 0,
      stepIndex: observation.step,
      distance: observation.distance,
      replaying: false,
      hasSnapshot: true,
      snapshotPending: false,
      snapshotError: null,
    }
  })
  /** 轨迹线画谁的：回看时是那一行的智能体，否则是主智能体 */
  const trailAgentUuid = computed<string | null>(
    () =>
      viewedStep.value?.agentUuid ??
      currentSession.value?.agentUuid ??
      lastObservation.value?.agent?.uuid ??
      null,
  )
  /** 轨迹线的点：从已加载的最早一行走到正在看的那一步；没有快照的行跳过 */
  const viewportTrail = computed<TrailPoint[]>(() =>
    trailPoints(logs.value, trailAgentUuid.value, viewedStepId.value),
  )
  /** 轮询是否在跑（组件冒烟测试用它断言卸载清理） */
  // ---- 内部 ----
  /** 清掉已加载的审计行与回看用的快照；晚到的旧响应一并作废 */
  const resetLogs = (): void => {
    logsRequestNo += 1
    logsLoaded = false
    logs.value = []
    logsTotal.value = 0
    logsHasOlder.value = false
    logsLoading.value = false
    logsError.value = ''
    olderLogsError.value = ''
    olderLogsLoading.value = false
    stepSnapshots.value = {}
    viewedStepId.value = null
  }

  /**
   * 审计游标：已加载的行里最后一条写完了的行号。它之后的行每次都重新取——
   * 刚落库的行可能还没写完（没有距离、没有快照），下次取到的是写完的样子。
   */
  const settledCursor = (): number => {
    for (let index = logs.value.length - 1; index >= 0; index -= 1) {
      const row = logs.value[index]
      if (isRowSettled(row)) return row.id
    }
    return 0
  }

  /** 接住一页：总数照单收，行并进已加载的里。「两头还有没有」由调用方按这次取的方向决定信哪个 */
  const takePage = (page: GymLogPage): void => {
    logsTotal.value = page.total
    const merged = mergeLogRows(logs.value, page.items)
    if (merged) logs.value = merged
  }

  /**
   * 拉审计日志（当前会话）。暂停刷新时轮询不拉（用户主动换过滤除外）；失败不中断轮询，
   * 错误写进 logsError。
   *
   * 换会话 / 换回合过滤之后的第一次取最新的一页，行数不多就把更早的一次取齐；
   * 之后每次只取游标之后的新行，一次没取完就接着取。
   */
  const fetchLogs = async (options: { force?: boolean } = {}): Promise<void> => {
    const sessionId = currentSessionId.value
    if (!sessionId || (auditPaused.value && !options.force)) return
    const no = logsRequestNo
    const round = logRoundFilter.value
    const scope: GymLogQuery = round !== undefined ? { round } : {}
    try {
      if (!logsLoaded) {
        logsLoading.value = true
        const first = await listGymLogs(llmStore.ownerToken, sessionId, {
          ...scope,
          limit: AUDIT_PAGE_SIZE,
        })
        if (no !== logsRequestNo) return
        logs.value = first.items
        logsTotal.value = first.total
        logsHasOlder.value = first.hasOlder
        // 行数不多的会话一次取齐：曲线一进来就是全程，不用先点一下「加载更早」
        if (first.hasOlder && first.items.length > 0 && first.total <= AUDIT_AUTO_LOAD_LIMIT) {
          const older = await listGymLogs(llmStore.ownerToken, sessionId, {
            ...scope,
            limit: AUDIT_AUTO_LOAD_LIMIT,
            beforeId: first.items[0].id,
          })
          if (no !== logsRequestNo) return
          logs.value = [...older.items, ...first.items]
          logsTotal.value = older.total
          logsHasOlder.value = older.hasOlder
        }
        logsLoaded = true
        logsLoading.value = false
        logsError.value = ''
        return
      }
      let catching = true
      while (catching) {
        const cursor = settledCursor()
        const page = await listGymLogs(llmStore.ownerToken, sessionId, {
          ...scope,
          ...(cursor > 0 ? { afterId: cursor } : {}),
        })
        if (no !== logsRequestNo) return
        takePage(page)
        // 一行都没加载过（或者加载的全没写完）时走的还是「最新一页」，两头的话都可信
        if (cursor === 0) logsHasOlder.value = page.hasOlder
        catching = page.hasNewer
      }
      logsError.value = ''
    } catch (error) {
      if (no !== logsRequestNo) return
      logsLoading.value = false
      logsError.value = describeError(error, '后端不可达，审计流暂时拉不到')
    }
  }

  /** 取更早的一页，接在已加载的行前面；失败原因单独记，不打断轮询 */
  const loadOlderLogs = async (): Promise<boolean> => {
    const sessionId = currentSessionId.value
    const oldest = logs.value[0]
    if (!sessionId || !oldest || olderLogsLoading.value) return false
    const no = logsRequestNo
    const round = logRoundFilter.value
    olderLogsLoading.value = true
    olderLogsError.value = ''
    try {
      const page = await listGymLogs(llmStore.ownerToken, sessionId, {
        ...(round !== undefined ? { round } : {}),
        limit: AUDIT_AUTO_LOAD_LIMIT,
        beforeId: oldest.id,
      })
      if (no !== logsRequestNo) return false
      logsTotal.value = page.total
      logsHasOlder.value = page.hasOlder
      const merged = mergeLogRows(logs.value, page.items)
      if (merged) logs.value = merged
      return true
    } catch (error) {
      if (no === logsRequestNo) {
        olderLogsError.value = describeError(error, '后端不可达，更早的条目没取到')
      }
      return false
    } finally {
      if (no === logsRequestNo) olderLogsLoading.value = false
    }
  }

  /**
   * 取某一行的快照（回放用），结果记进 stepSnapshots。
   * 列表不带快照：看到哪一步才取哪一步，取到的按行号留着。
   * 这一行没留下快照就直接记「没有」；上一次记了「没有」而这一行现在说有
   * （取的时候它还没写完），就再取一次。
   */
  const loadStepSnapshot = async (sessionId: string, row: GymStepLogItem): Promise<void> => {
    const cached = stepSnapshots.value[row.id]
    if (!row.hasSnapshot) {
      if (cached?.status !== 'missing') stepSnapshots.value[row.id] = { status: 'missing' }
      return
    }
    if (cached && cached.status !== 'missing') return
    stepSnapshots.value[row.id] = { status: 'loading' }
    try {
      const detail = await getGymLog(llmStore.ownerToken, sessionId, row.id)
      stepSnapshots.value[row.id] = detail.snapshot
        ? { status: 'ready', snapshot: detail.snapshot }
        : { status: 'missing' }
    } catch (error) {
      stepSnapshots.value[row.id] = {
        status: 'error',
        error: describeError(error, '后端不可达，这一步的快照没取到'),
      }
    }
  }

  /** 快照没取到之后再试一次 */
  const retryStepSnapshot = async (sessionId: string, row: GymStepLogItem): Promise<void> => {
    delete stepSnapshots.value[row.id]
    await loadStepSnapshot(sessionId, row)
  }

  /** 某一行的快照取到哪一步了（评测弹窗里展开某一行时用）；没取过是 undefined */
  const stepSnapshotState = (rowId: number): StepSnapshotState | undefined =>
    stepSnapshots.value[rowId]

  // 回看哪一行就取哪一行的快照；那一行从「没写完」变成写完之后会再触发一次
  watch([currentSessionId, viewedStep], ([sessionId, row]) => {
    if (sessionId && row) void loadStepSnapshot(sessionId, row)
  })

  // ---- 动作 ----
  /** 刷新会话列表；后端缺席时只记错误，不清空已有列表 */
  const refreshSessions = async (): Promise<boolean> => {
    try {
      sessions.value = await listGymSessions(llmStore.ownerToken)
      listError.value = ''
      // 当前会话可能已被别人销毁（后端进程重启会清空全部会话）：如实摘除
      if (
        currentSessionId.value &&
        !sessions.value.some((item) => item.sessionId === currentSessionId.value)
      ) {
        clearCurrent()
      }
      return true
    } catch (error) {
      listError.value = describeError(error, '后端不可达，会话列表暂时刷新不了')
      return false
    }
  }

  /** 清掉当前会话的所有痕迹（销毁 / 后端重启清空时用） */
  const clearCurrent = (): void => {
    stopAuditPolling()
    currentSessionId.value = ''
    currentParams.value = null
    currentScene.value = null
    lastObservation.value = null
    lastStep.value = null
    stepError.value = ''
    repairHint.value = null
    lastActionSource.value = null
    lastProposal.value = null
    decisionError.value = ''
    lastTeamRun.value = null
    teamDecisionError.value = ''
    resetLogs()
  }

  /**
   * 选中会话后把场地与最新观测取回来。
   *
   * 页面以前只在「从本页建会话 / 发动作」时才有场景与观测：选中一个外部程序建的、
   * 后端重启后的、或评测跑完就销毁的会话，视口只能是空场。现在场地走后端的留档，
   * 最新观测取最新一条带快照的审计行；都取不到就保持空，不拿别的会话的观测冒充。
   */
  const loadSessionContext = async (sessionId: string): Promise<void> => {
    const no = logsRequestNo
    const stale = (): boolean => no !== logsRequestNo || currentSessionId.value !== sessionId
    // 第一页审计先发出去（与「选中就取一页」的原有节奏一致），场地并行取
    const firstPage = fetchLogs()
    try {
      const sceneInfo = await getGymSessionScene(llmStore.ownerToken, sessionId)
      if (!stale()) currentScene.value = sceneInfo.scene
    } catch {
      // 旧会话没有场地留档：不编一个场景，保持现状（几何类型按默认画）
    }
    // 第一页落地后最新一行就在手边，不必为「最新观测」再多发一次列表请求
    await firstPage
    if (stale() || lastObservation.value !== null) return
    const latest = logs.value.at(-1)
    if (!latest?.hasSnapshot) return
    try {
      const detail = await getGymLog(llmStore.ownerToken, sessionId, latest.id)
      if (!stale()) lastObservation.value = detail.snapshot
    } catch {
      // 观测取不到就保持空：视口如实显示「等待会话」，不拿旧观测冒充
    }
  }

  /** 选中一个会话：清掉上一场的执行痕迹，立刻取一页审计流并开始轮询 */
  const selectSession = (sessionId: string): void => {
    stopAuditPolling()
    // 暂停是针对「正在看的那份列表」的；换会话就恢复自动刷新
    auditPaused.value = false
    currentSessionId.value = sessionId
    // 参数回显来自 create/reset 响应，列表里没有——切会话（含取消选中）时
    // 把旧回显摘掉，等下一次 create/reset 再补上，不拿旧会话的口径冒充当前会话的
    currentParams.value = null
    // 观测跟着会话走：旧会话的观测留着，LLM 提议会拿错场地的数据出主意
    currentScene.value = null
    lastObservation.value = null
    lastStep.value = null
    stepError.value = ''
    repairHint.value = null
    lastActionSource.value = null
    lastProposal.value = null
    decisionError.value = ''
    lastTeamRun.value = null
    teamDecisionError.value = ''
    resetLogs()
    if (!sessionId) return
    // 场地、第一页审计与最新观测一起取（内部完成 fetchLogs，不重复发列表请求）
    void loadSessionContext(sessionId)
    startAuditPolling()
  }

  /**
   * 创建会话。成功后自动选中新会话（含审计轮询）并刷新列表。
   * 返回是否成功；失败原因在 listError。
   */
  const createSession = async (input: GymSessionCreateInput): Promise<boolean> => {
    creating.value = true
    listError.value = ''
    try {
      const created = await createGymSession(llmStore.ownerToken, input)
      selectSession(created.sessionId)
      currentScene.value = input.scene
      currentParams.value = {
        effectiveParams: created.effectiveParams,
        droppedParamKeys: created.droppedParamKeys,
        defaultedParamKeys: created.defaultedParamKeys,
        forceLimit: created.forceLimit,
        forceLimits: created.forceLimits ?? {},
      }
      lastObservation.value = created.observation
      lastStep.value = {
        reward: created.reward,
        terminated: created.terminated,
        truncated: created.truncated,
        info: {},
      }
      void refreshSessions()
      return true
    } catch (error) {
      listError.value = describeError(error, '后端不可达，会话没建起来')
      return false
    } finally {
      creating.value = false
    }
  }

  /** 成功一步的公共落位：结果、来源、观测、审计刷新（单/多智能体共用） */
  const applyStepSuccess = (result: GymStepResponse, source: GymActionSource): void => {
    lastStep.value = {
      reward: result.reward,
      terminated: result.terminated,
      truncated: result.truncated,
      info: result.info,
    }
    // 来源与「最近一步」绑定：失败的一步不改写它的口径
    lastActionSource.value = source
    // 自己发了动作，要看的就是这一步的结果：结束回看，回到跟随最新
    viewedStepId.value = null
    lastObservation.value = result.observation
    // 审计流不等下一次轮询：step 完立刻刷新，动作与日志的因果关系不脱节
    void fetchLogs()
  }

  /** 失败一步的公共分流：422 越界力单独拆出修复指令，其余进 stepError */
  const applyStepFailure = (error: unknown): void => {
    viewedStepId.value = null
    if (
      error instanceof ApiError &&
      error.status === 422 &&
      (error.code === 'gym_force_out_of_range' || error.code === 'gym_agent_invalid_mass')
    ) {
      repairHint.value = { code: error.code, message: error.message }
      stepError.value = error.message
      // 被拒的这一步后端也记了审计行：立刻拉一次，动作与「被拒」的因果关系当场可见
      void fetchLogs()
    } else {
      stepError.value = describeError(error, '后端不可达，这一步没送出去')
    }
  }

  /**
   * 对当前会话推进一步。
   *
   * source 是这次动作的决策来源（LLM 提议自动发送 / 手动输入）：界面按它显示，
   * 也写进审计行——手动记人工，LLM 提议带上模型、提示词版本、是否收窄、用量与原话。
   * 422 越界力单独拆成 repairHint（修复指令原文），其余失败进 stepError；
   * 两种失败都不清掉上一次成功的执行结果——界面能对照着看。
   */
  const stepCurrent = async (
    forceX: number,
    forceZ: number,
    source: GymActionSource = 'rule',
  ): Promise<boolean> => {
    const sessionId = currentSessionId.value
    if (!sessionId) {
      stepError.value = '还没有选中会话——先在会话面板建一个或选一个'
      return false
    }
    stepping.value = true
    stepError.value = ''
    repairHint.value = null
    try {
      const provenance: GymStepSource =
        source === 'llm' && lastProposal.value
          ? provenanceOfProposal(lastProposal.value)
          : { kind: 'manual' }
      const result = await stepGymSession(
        llmStore.ownerToken,
        sessionId,
        { forceX, forceZ },
        provenance,
      )
      applyStepSuccess(result, source)
      return true
    } catch (error) {
      applyStepFailure(error)
      return false
    } finally {
      stepping.value = false
    }
  }

  /**
   * 检索用于决策注入的资料（带 gym 标签或正文含 gym）。
   *
   * 资料索引是增强，不是前置依赖：后端不在或检索失败都返回空数组，
   * 决策照常出网——不能让「资料库没拉起来」变成「LLM 不能用」。
   */
  const fetchDecisionReferences = async (): Promise<GymKnowledgeReference[]> => {
    // 资料索引与程序性记忆（审计提炼出的经验）都是增强，不是前置依赖：
    // 任一检索失败都返回空，决策照常出网——不能让「资料库没拉起来」变成「LLM 不能用」
    const [knowledge, memories] = await Promise.all([
      listKnowledge(llmStore.ownerToken, {
        query: KNOWLEDGE_DECISION_QUERY,
        limit: KNOWLEDGE_DECISION_LIMIT,
      }).catch(() => null),
      searchMemoriesApi(llmStore.ownerToken, KNOWLEDGE_DECISION_QUERY, KNOWLEDGE_DECISION_LIMIT).catch(
        () => null,
      ),
    ])
    const references: GymKnowledgeReference[] = []
    for (const item of knowledge?.items ?? []) {
      references.push({
        id: item.id,
        title: item.title,
        content: item.content,
        source: 'knowledge',
      })
    }
    for (const item of memories?.items ?? []) {
      references.push({
        id: item.id,
        title: `记忆#${item.id}（${item.kind}）`,
        content: item.content,
        source: 'memory',
      })
    }
    return references.slice(0, KNOWLEDGE_DECISION_LIMIT * 2)
  }

  /**
   * 构造下一次提议真正会发送的上下文（预览与 autoDecide 共用）。
   *
   * 只读：会检索资料索引，但不调用 LLM、不发 step。没有会话 / 观测时
   * 返回可读原因，界面据此给提示。
   */
  const buildProposalContext = async (): Promise<GymProposalContextResult> => {
    if (!currentSessionId.value) {
      return { ok: false, error: '还没有选中会话——先在会话面板建一个或选一个' }
    }
    const observation = lastObservation.value
    if (!observation) {
      return { ok: false, error: '当前会话还没有观测——先建会话或重置回合，再预览上下文' }
    }

    const forceLimit = currentParams.value?.forceLimit ?? GYM_DEFAULT_FORCE_LIMIT
    const snapshot = buildGymDecisionSnapshot({
      observation,
      lastStep: lastStep.value,
      forceLimit,
    })
    const references = await fetchDecisionReferences()
    return {
      ok: true,
      context: {
        snapshot,
        references,
        messages: buildGymDecisionMessages(snapshot, references),
        provider: llmStore.providerId,
        model: llmStore.model,
        forceLimit: snapshot.forceLimit,
      },
    }
  }

  /**
   * LLM 自动决策：把当前观测交给模型提议一个力动作，提议成功就自动发 step。
   *
   * 失败链路（未配 key / 冷却 / 次数上限 / 畸形输出）如实写进 decisionError，
   * **不静默降级执行**——没有提议就没有动作；step 环节的失败照旧走
   * stepError / repairHint（422 修复指令原样透传），两处错误互不覆盖。
   * 提议成功与否都留档在 lastProposal 里，执行面板据此展示预览与状态。
   *
   * 上下文统一由 buildProposalContext 构造：预览看到什么，这里就发什么；
   * 出网前先检索资料索引（gym 标签），检索失败不拦决策，只是这次没有参考资料。
   */
  const autoDecide = async (): Promise<boolean> => {
    deciding.value = true
    decisionError.value = ''
    try {
      const built = await buildProposalContext()
      if (!built.ok) {
        decisionError.value = built.error
        return false
      }
      const { context } = built
      const proposal = await proposeForceAction(context.snapshot, {
        invoke: llmStore.invoke,
        provider: context.provider,
        model: context.model,
        baseUrl: llmStore.baseUrl,
        references: context.references,
      })
      if (!proposal.ok) {
        decisionError.value = proposal.error
        return false
      }
      lastProposal.value = {
        action: proposal.action,
        source: proposal.source,
        raw: proposal.raw,
        clamped: proposal.clamped,
        original: proposal.original,
        references: context.references.map(({ id, title, source }) => ({ id, title, source })),
        executed: false,
        ...(proposal.usage ? { usage: proposal.usage } : {}),
        ...(proposal.promptVersion ? { promptVersion: proposal.promptVersion } : {}),
        ...(proposal.auditIds ? { auditIds: proposal.auditIds } : {}),
      }
      const ok = await stepCurrent(proposal.action.forceX, proposal.action.forceZ, 'llm')
      if (lastProposal.value) {
        lastProposal.value = { ...lastProposal.value, executed: ok }
      }
      return ok
    } finally {
      deciding.value = false
    }
  }

  /**
   * 多智能体协同：给每个未完成的受控物体各请求一次 LLM 提议，再批量推进同一步。
   *
   * 与单智能体的区别只在「动作空间」：每个物体按自己的目标与力上限出主意，
   * 全部冲量在同一物理步内施加（后端 actions 批量接口），不是轮流各走一步。
   * **全有或全无**：任一智能体的提议失败就不发动作，避免半队前进半步。
   */
  const autoDecideTeam = async (): Promise<boolean> => {
    const sessionId = currentSessionId.value
    if (!sessionId) {
      teamDecisionError.value = '还没有选中会话——先在会话面板建一个或选一个'
      return false
    }
    const observation = lastObservation.value
    if (!observation) {
      teamDecisionError.value = '当前会话还没有观测——先建会话或重置回合'
      return false
    }
    const agents = observation.agents ?? []
    if (agents.length < 2) {
      teamDecisionError.value = '当前会话不是多智能体会话——用「双智能体示例」建一个'
      return false
    }
    const active = agents.filter((agent) => !agent.done)
    if (active.length === 0) {
      teamDecisionError.value = '全部智能体已完成（进圈或坠落）——先重置回合'
      return false
    }

    teamActing.value = true
    teamDecisionError.value = ''
    stepError.value = ''
    repairHint.value = null
    try {
      const references = await fetchDecisionReferences()
      const proposals: GymTeamRun['proposals'] = []
      for (const agent of active) {
        const perAgentObservation: GymObservation = {
          ...observation,
          agent: {
            uuid: agent.uuid,
            position: agent.position,
            velocity: agent.velocity,
          },
          target: agent.target,
          distance: agent.distance,
        }
        const snapshot = buildGymDecisionSnapshot({
          observation: perAgentObservation,
          lastStep: lastStep.value,
          forceLimit:
            currentParams.value?.forceLimits?.[agent.uuid] ??
            currentParams.value?.forceLimit ??
            GYM_DEFAULT_FORCE_LIMIT,
        })
        const proposal = await proposeForceAction(snapshot, {
          invoke: llmStore.invoke,
          provider: llmStore.providerId,
          model: llmStore.model,
          baseUrl: llmStore.baseUrl,
          references,
        })
        if (!proposal.ok) {
          teamDecisionError.value = `${agent.uuid}：${proposal.error}`
          return false
        }
        proposals.push({
          uuid: agent.uuid,
          action: proposal.action,
          provenance: provenanceOfProposal({
            action: proposal.action,
            source: proposal.source,
            raw: proposal.raw,
            clamped: proposal.clamped,
            original: proposal.original,
            references,
            usage: proposal.usage,
            promptVersion: proposal.promptVersion,
            auditIds: proposal.auditIds,
          }),
        })
      }

      lastTeamRun.value = {
        proposals,
        references: references.map(({ id, title }) => ({ id, title })),
        executed: false,
      }
      stepping.value = true
      try {
        // 共享层只写「都是同一家模型在同一轮出的主意」；逐个智能体的原话、收窄、
        // 用量与调用记录行号按 agentUuid 写进 source.agents，后端拆到各自的审计行上，
        // 不再只留在面板内存里。每个智能体各问了一次模型，这一步对应它们全部的调用记录
        const lead = proposals[0]?.provenance
        const callAuditIds = [
          ...new Set(proposals.flatMap((item) => item.provenance.callAuditIds ?? [])),
        ]
        const teamSource: GymStepSource = {
          kind: 'llm',
          ...(lead?.model ? { model: lead.model } : {}),
          ...(lead?.providerId ? { providerId: lead.providerId } : {}),
          ...(lead?.promptVersion ? { promptVersion: lead.promptVersion } : {}),
          clamped: proposals.some((item) => item.provenance.clamped),
          ...(callAuditIds.length > 0 ? { callAuditIds } : {}),
          agents: Object.fromEntries(
            proposals.map((item) => [
              item.uuid,
              // 明细里不带 kind：每一行的类别由共享层统一给（llm）
              Object.fromEntries(
                Object.entries(item.provenance).filter(([key]) => key !== 'kind'),
              ),
            ]),
          ),
        }
        const result = await stepGymSessionBatch(
          llmStore.ownerToken,
          sessionId,
          proposals.map((item) => ({
            agentUuid: item.uuid,
            forceX: item.action.forceX,
            forceZ: item.action.forceZ,
          })),
          teamSource,
        )
        applyStepSuccess(result, 'llm')
        if (lastTeamRun.value) lastTeamRun.value = { ...lastTeamRun.value, executed: true }
        return true
      } catch (error) {
        applyStepFailure(error)
        return false
      } finally {
        stepping.value = false
      }
    } finally {
      teamActing.value = false
    }
  }

  /**
   * 重建世界回到初始状态。成功后刷新参数回显与观测，清掉上一步的结果。
   */
  const resetCurrent = async (): Promise<boolean> => {
    const sessionId = currentSessionId.value
    if (!sessionId) {
      stepError.value = '还没有选中会话——先在会话面板建一个或选一个'
      return false
    }
    stepError.value = ''
    repairHint.value = null
    try {
      const result = await resetGymSession(llmStore.ownerToken, sessionId)
      currentParams.value = {
        effectiveParams: result.effectiveParams,
        droppedParamKeys: result.droppedParamKeys,
        defaultedParamKeys: result.defaultedParamKeys,
        forceLimit: result.forceLimit,
        forceLimits: result.forceLimits ?? {},
      }
      // 新回合从头开始：回到跟随最新
      viewedStepId.value = null
      lastObservation.value = result.observation
      lastStep.value = {
        reward: result.reward,
        terminated: result.terminated,
        truncated: result.truncated,
        info: {},
      }
      void fetchLogs()
      return true
    } catch (error) {
      stepError.value = describeError(error, '后端不可达，回合没重置成')
      return false
    }
  }

  /** 删除当前会话（没有选中时不动）；成功后清掉当前状态并刷新列表 */
  const deleteCurrent = async (): Promise<boolean> => {
    const sessionId = currentSessionId.value
    if (!sessionId) return false
    listError.value = ''
    try {
      await deleteGymSession(llmStore.ownerToken, sessionId)
      clearCurrent()
      await refreshSessions()
      return true
    } catch (error) {
      listError.value = describeError(error, '后端不可达，会话没删掉')
      return false
    }
  }

  /** 改回合过滤：换了一个范围，已加载的行清掉重新取（暂停刷新时也取——是用户主动换的） */
  const setLogRoundFilter = (round: number | undefined): void => {
    if (logRoundFilter.value === round) return
    logRoundFilter.value = round
    resetLogs()
    void fetchLogs({ force: true })
  }

  /** 回看某一步（视口画那一步的快照）；传 null 回到跟随最新 */
  const viewStep = (id: number | null): void => {
    viewedStepId.value = id
  }

  /** 暂停 / 恢复审计流刷新；恢复时立刻把暂停期间落下的行补上（轮询本身没停，只是暂停期间不拉） */
  const setAuditPaused = (paused: boolean): void => {
    if (auditPaused.value === paused) return
    auditPaused.value = paused
    if (!paused) void fetchLogs()
  }

  // ---- 记忆动作 ----
  /**
   * 拉记忆列表（owner 维度）；有关键词走检索（后端按衰减打分），否则最近优先。
   * 返回是否成功；失败不清空已有列表——界面还能看旧数据。
   */
  const fetchMemories = async (query?: string): Promise<boolean> => {
    const keyword = (query ?? '').trim()
    try {
      const result = keyword
        ? await searchMemoriesApi(llmStore.ownerToken, keyword)
        : await listMemoriesApi(llmStore.ownerToken)
      memories.value = result.items
      memoriesError.value = ''
      return true
    } catch (error) {
      memoriesError.value = describeError(error, '后端不可达，记忆列表暂时拉不到')
      return false
    }
  }

  /** 写一条记忆；成功后把新条目插到列表最前（后端列表本来就是最近优先） */
  const createMemory = async (input: MemoryCreateInput): Promise<boolean> => {
    memoryWriting.value = true
    memoryActionError.value = ''
    try {
      const created = await createMemoryApi(llmStore.ownerToken, input)
      memories.value = [created, ...memories.value.filter((item) => item.id !== created.id)]
      return true
    } catch (error) {
      memoryActionError.value = describeError(error, '后端不可达，记忆没写进去')
      return false
    } finally {
      memoryWriting.value = false
    }
  }

  /** 删除一条记忆；后端成功才动本地列表（404 也算删成了——目标已经不在） */
  const deleteMemory = async (id: number): Promise<boolean> => {
    memoryActionError.value = ''
    memoryDeletingIds.value = [...memoryDeletingIds.value, id]
    try {
      await deleteMemoryApi(llmStore.ownerToken, id)
      memories.value = memories.value.filter((item) => item.id !== id)
      return true
    } catch (error) {
      // 越权/不存在统一 404：条目已经不在了，本地同步摘掉，不算失败
      if (error instanceof ApiError && error.status === 404) {
        memories.value = memories.value.filter((item) => item.id !== id)
        return true
      }
      memoryActionError.value = describeError(error, '后端不可达，记忆没删掉')
      return false
    } finally {
      memoryDeletingIds.value = memoryDeletingIds.value.filter((busyId) => busyId !== id)
    }
  }

  /**
   * 从当前 owner 的 gym 审计提炼失败模式为程序性记忆。
   * 成功后**等列表刷新完**再返回（提炼会新建/更新记忆，调用方拿到结果时
   * 列表已是最新，不用自己再刷一次），结果留在 consolidateResult 供面板展示。
   */
  const consolidate = async (): Promise<boolean> => {
    consolidating.value = true
    memoryActionError.value = ''
    try {
      consolidateResult.value = await consolidateMemoryApi(llmStore.ownerToken)
      await fetchMemories()
      return true
    } catch (error) {
      memoryActionError.value = describeError(error, '后端不可达，审计提炼没跑成')
      return false
    } finally {
      consolidating.value = false
    }
  }

  /** 启动审计流轮询；已有定时器先收掉，避免叠着多个 */
  const startAuditPolling = (intervalMs: number = AUDIT_POLL_INTERVAL_MS): void => {
    stopAuditPolling()
    if (!currentSessionId.value) return
    auditTimer = setInterval(() => {
      void fetchLogs()
    }, intervalMs)
    auditPollingActive.value = true
  }

  /** 收掉审计流轮询 */
  const stopAuditPolling = (): void => {
    if (auditTimer !== null) {
      clearInterval(auditTimer)
      auditTimer = null
    }
    auditPollingActive.value = false
  }

  /** 组件卸载时的统一清理入口：目前只有轮询定时器 */
  const dispose = (): void => {
    stopAuditPolling()
  }

  return {
    // 状态
    sessions,
    currentSessionId,
    currentSession,
    currentParams,
    currentScene,
    lastObservation,
    lastStep,
    stepError,
    repairHint,
    listError,
    logs,
    logsTotal,
    logsHasOlder,
    logsLoading,
    logsError,
    olderLogsLoading,
    olderLogsError,
    logRoundFilter,
    auditPaused,
    stepping,
    creating,
    auditPollingActive,
    lastActionSource,
    deciding,
    decisionError,
    lastProposal,
    teamActing,
    teamDecisionError,
    lastTeamRun,
    viewedStepId,
    viewedStep,
    isReplaying,
    viewedSnapshot,
    snapshotPending,
    newerStepCount,
    viewportObservation,
    viewportHud,
    viewportTrail,
    memories,
    memoriesError,
    memoryActionError,
    memoryWriting,
    memoryDeletingIds,
    consolidating,
    consolidateResult,
    // 动作
    refreshSessions,
    createSession,
    selectSession,
    stepCurrent,
    buildProposalContext,
    autoDecide,
    autoDecideTeam,
    resetCurrent,
    deleteCurrent,
    setLogRoundFilter,
    setAuditPaused,
    viewStep,
    loadOlderLogs,
    loadStepSnapshot,
    retryStepSnapshot,
    stepSnapshotState,
    fetchMemories,
    createMemory,
    deleteMemory,
    consolidate,
    startAuditPolling,
    stopAuditPolling,
    dispose,
  }
})
