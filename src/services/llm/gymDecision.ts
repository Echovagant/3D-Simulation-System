/**
 * Agent 工作台 · Gym 会话的 LLM 力动作提议。
 *
 * 职责链：观测快照（纯函数构造）→ 提示词（纯函数）→ 出网 → 解析收敛（纯函数，
 * 永不抛异常）→ 可执行的 `{ forceX, forceZ }`。
 *
 * ⚠️ 出网只走 llmStore.invoke（唯一出网口）：次数上限、冷却期与错误脱敏都收在
 * 那里面，这里不直接碰 fetch / callLlm。invoke 由调用方注入（生产传 llmStore.invoke，
 * 测试传替身）；缺省时动态引用 llmStore——services 不静态依赖 stores。
 *
 * 与 AI 演武场的决策（services/llm/prompts.ts）是两套动作空间：
 * 那边是 move/rotate/wait 的速度指令，这边是 step 接口的水平力（牛）。
 */
import { llmConfig } from '@/config/llm'
import { extractJsonObject } from './prompts'
import type { GymObservation } from '@/services/api/gymWorkbench'

/** 默认力上限：后端口径是 30 × 质量，默认质量 1kg → 30N */
export const GYM_DEFAULT_FORCE_LIMIT = 30

/** 提议的安全余量：合力模长最多用到力上限的 80%（越界 422 的修复成本高，留出余量） */
export const GYM_FORCE_MARGIN = 0.8

/** 决策注入：最多带几条领域资料（控制提示词体积） */
export const KNOWLEDGE_REFERENCE_MAX_ITEMS = 4

/** 决策注入：单条资料正文最多带多少字符（截断后仍能说明要点） */
export const KNOWLEDGE_REFERENCE_CONTENT_MAX_CHARS = 400

/** 决策注入：检索词与条数（资料条目打上 gym 标签即可被引用） */
export const KNOWLEDGE_DECISION_QUERY = 'gym'
export const KNOWLEDGE_DECISION_LIMIT = 3

/** 一条可注入决策的领域资料（来自资料索引检索） */
export interface GymKnowledgeReference {
  id: number
  title: string
  content: string
  /** 这条是资料库的条目，还是一条程序性记忆（审计提炼出的经验）；缺省是资料 */
  source?: 'knowledge' | 'memory'
}

/** 决策快照：喂给模型的全部输入（与 GymObservation 解耦，字段收敛到决策需要的） */
export interface GymDecisionSnapshot {
  /** 智能体当前位置（还没有智能体时为 null） */
  agentPosition: { x: number; y: number; z: number } | null
  /** 智能体当前速度（有动量时提示模型别顶满力） */
  agentVelocity: { x: number; y: number; z: number } | null
  /** 目标点（水平面） */
  target: { x: number; z: number }
  /** 到目标的水平距离（米） */
  distance: number
  /** 当前回合步数与上限（让模型知道还剩多少机会） */
  step: number
  maxSteps: number
  /** 力上限（牛）；合力模长不许超过它的 80% */
  forceLimit: number
  /** 上一步结果（还没走过步时为 null） */
  lastStep: { reward: number; terminated: boolean; truncated: boolean } | null
}

/**
 * 从执行面状态拼一份决策快照（纯函数）。
 *
 * 力上限非法（缺回显 / 非有限数 / ≤0）时回落默认值，不炸——
 * 提议这一层宁可保守，也不能把异常抛给界面。
 */
export const buildGymDecisionSnapshot = (input: {
  observation: GymObservation
  lastStep: { reward: number; terminated: boolean; truncated: boolean } | null
  forceLimit: number
}): GymDecisionSnapshot => {
  const { observation, lastStep, forceLimit } = input
  const limit =
    Number.isFinite(forceLimit) && forceLimit > 0 ? forceLimit : GYM_DEFAULT_FORCE_LIMIT
  return {
    agentPosition: observation.agent ? { ...observation.agent.position } : null,
    agentVelocity: observation.agent ? { ...observation.agent.velocity } : null,
    target: { x: observation.target.x, z: observation.target.z },
    distance: observation.distance,
    step: observation.step,
    maxSteps: observation.maxSteps,
    forceLimit: limit,
    lastStep: lastStep
      ? { reward: lastStep.reward, terminated: lastStep.terminated, truncated: lastStep.truncated }
      : null,
  }
}

const FORCE_DECISION_SYSTEM_PROMPT = `你是 3D 仿真场地里的推力控制器。场地是水平地面，一个刚体智能体放在地面上，你只能通过施加水平方向的力影响它的运动，不能直接改坐标。

坐标里 x 与 z 是水平方向，y 是竖直方向。力的单位是牛（N）。

你只能输出一个 JSON 对象，字段名必须原样使用：
{"forceX": <数字>, "forceZ": <数字>}

要求：
1. 只输出 JSON 本身，不要解释文字，不要 Markdown 代码块。
2. forceX 与 forceZ 都是有限数字；两个力的合力模长不能超过输入里的 safe_force_limit。
3. 根据观测选择合适的推力：离目标越远可以用越大的力，接近目标时减小力度，避免冲过头。
4. 上一步 reward 为正说明方向合适，可以延续当前方向；回合已结束（terminated 或 truncated 为 true）时输出 {"forceX": 0, "forceZ": 0}。`

/** 有参考资料时的追加规则：资料只是参考，观测数据永远优先 */
const REFERENCES_RULE = `

5. 输入里的 references 是领域资料摘录，与当前决策相关时可以参考；如果资料与观测数据冲突，以观测数据为准。`

/** 提示词版本的名字前缀：后面跟正文的内容哈希 */
const PROMPT_VERSION_NAME = 'force-decision'

/** FNV-1a 32 位：没有 Web Crypto 的环境用它兜底（只求「改了就变」，不求抗碰撞） */
const fnv1a = (text: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** SHA-256 取前 12 位十六进制；环境里没有 subtle（非安全上下文）或算不了时返回 null */
const sha256Prefix = async (text: string): Promise<string | null> => {
  try {
    const subtle = globalThis.crypto?.subtle
    if (!subtle) return null
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
      .slice(0, 12)
  } catch {
    return null
  }
}

const promptVersionCache = new Map<string, Promise<string>>()

/**
 * 这次决策用的提示词版本：系统提示词正文的内容哈希，改了提示词它自己就变，
 * 不靠人记得去改版本号。带不带参考资料是两版提示词（带时追加一条规则），各算各的。
 * 结果缓存；没有 SHA-256 的环境退到 FNV-1a，并用算法名区分，两种哈希不会撞成同一个版本号。
 */
export const gymDecisionPromptVersion = (withReferences: boolean): Promise<string> => {
  const text = withReferences
    ? `${FORCE_DECISION_SYSTEM_PROMPT}${REFERENCES_RULE}`
    : FORCE_DECISION_SYSTEM_PROMPT
  let pending = promptVersionCache.get(text)
  if (!pending) {
    pending = sha256Prefix(text).then((sha) =>
      sha ? `${PROMPT_VERSION_NAME}@${sha}` : `${PROMPT_VERSION_NAME}@fnv1a-${fnv1a(text)}`,
    )
    promptVersionCache.set(text, pending)
  }
  return pending
}

/** 截断长文本，超出时补省略号（不把整篇资料塞进提示词） */
const clipText = (value: string, maxChars: number): string =>
  value.length > maxChars ? `${value.slice(0, maxChars)}…` : value

/** 快照 → 给模型看的 JSON（字段名英文下划线，语义在系统提示词里讲清楚） */
const snapshotToPayload = (
  snapshot: GymDecisionSnapshot,
  references: GymKnowledgeReference[],
): Record<string, unknown> => {
  const payload: Record<string, unknown> = {
    agent_position: snapshot.agentPosition,
    agent_velocity: snapshot.agentVelocity,
    target: snapshot.target,
    distance: snapshot.distance,
    force_limit: snapshot.forceLimit,
    safe_force_limit: round4(snapshot.forceLimit * GYM_FORCE_MARGIN),
    step: snapshot.step,
    max_steps: snapshot.maxSteps,
    last_step: snapshot.lastStep,
  }
  if (references.length > 0) {
    payload.references = references
      .slice(0, KNOWLEDGE_REFERENCE_MAX_ITEMS)
      .map((item) => ({
        title: clipText(item.title, 80),
        content: clipText(item.content, KNOWLEDGE_REFERENCE_CONTENT_MAX_CHARS),
      }))
  }
  return payload
}

/** 构造力决策的消息（纯函数，单测直接断言提示词带了感知数据与参考资料） */
export const buildGymDecisionMessages = (
  snapshot: GymDecisionSnapshot,
  references: GymKnowledgeReference[] = [],
): Array<{ role: 'system' | 'user'; content: string }> => [
  {
    role: 'system',
    content:
      references.length > 0
        ? `${FORCE_DECISION_SYSTEM_PROMPT}${REFERENCES_RULE}`
        : FORCE_DECISION_SYSTEM_PROMPT,
  },
  { role: 'user', content: JSON.stringify(snapshotToPayload(snapshot, references)) },
]

/** 一条 LLM 消息的最小形状（与 llmStore.invoke 的入参对齐） */
export type GymDecisionMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/** 出网口的最小形状（与 llmStore.invoke 的返回对齐；多余字段不影响赋值） */
export interface GymInvokeResult {
  ok: boolean
  content: string
  error?: string
  emptyReason?: 'truncated' | 'empty'
  /** 托管通道的 token 用量（自带 Key 直连没有时为 undefined） */
  usage?: { promptTokens?: number; completionTokens?: number }
  /** 实际答上那家：托管通道故障转移后可能不是请求里点名的那家（自带 Key 直连时没有） */
  providerId?: string
  model?: string
  /** 托管通道为这次请求写下的调用记录行号，成败都带着（自带 Key 直连时没有） */
  auditIds?: number[]
}

export type GymInvokeFn = (
  messages: GymDecisionMessage[],
  maxCompletionTokens: number,
) => Promise<GymInvokeResult>

/** 缺省出网口：llmStore.invoke（唯一出网口）。动态引用——services 不静态依赖 stores */
const defaultInvoke: GymInvokeFn = async (messages, maxCompletionTokens) => {
  const { useLlmStore } = await import('@/stores/llmStore')
  return useLlmStore().invoke(messages, maxCompletionTokens)
}

/** 提议的动作（已过安全校验，可直接送 step） */
export interface GymForceAction {
  forceX: number
  forceZ: number
}

/** 决策来源留档：哪家服务商哪个模型出的主意（显示与排障用） */
export interface ForceProposalSource {
  provider?: string
  model?: string
  baseUrl?: string
}

/** 托管通道为这次请求写下的调用记录行号（成败不论）；自带 Key 直连时没有 */
export type ProposalAuditIds = { auditIds?: number[] }

export type ForceProposalResult =
  | ({
      ok: true
      action: GymForceAction
      /** 合力模长超安全上限，被解析层等比缩回 */
      clamped: boolean
      /** 收窄前的原始提议（clamped 为 true 时才有值） */
      original: GymForceAction | null
      /** 模型原始输出（截到 200 字符，排障用） */
      raw: string
      source: ForceProposalSource
      /** 托管通道返回的 token 用量（原样带回，评测指标用） */
      usage?: { promptTokens?: number; completionTokens?: number }
      /** 这次提议从发出到解析完的耗时（毫秒） */
      latencyMs?: number
      /** 这次用的提示词版本（正文的内容哈希），写进审计行用 */
      promptVersion?: string
    } & ProposalAuditIds)
  | ({ ok: false; error: string; raw: string } & ProposalAuditIds)

const round4 = (value: number): number => Number(value.toFixed(4))

/**
 * 字符串 → 有限数字。只认 number 与非空数字字符串——
 * `Number(null)` / `Number('')` 都会静默变 0，不能放进来。
 */
const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * 解析模型输出的力提议。
 *
 * ⚠️ 这是模型与物理之间**唯一**的闸门，且**永不抛异常**：模型输出不可信，
 * 一切畸形都转成 `{ ok: false, error }`。合力模长超过力上限的 80% 时
 * 等比缩回到安全线（方向不变），原始值留在 original 里如实呈现。
 */
export const parseForceProposal = (
  content: string,
  forceLimit: number,
  source: ForceProposalSource = {},
): ForceProposalResult => {
  const raw = content.slice(0, 200)
  const limit = Number(forceLimit)
  if (!Number.isFinite(limit) || limit <= 0) {
    return { ok: false, error: '力上限非法，提议没法校验', raw }
  }

  // 模型常在 JSON 外面裹一段话或 ```json 代码块——先抠出第一个完整对象
  const json = extractJsonObject(content)
  if (!json) {
    return { ok: false, error: '模型没有返回 JSON（找不到对象）', raw }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { ok: false, error: '模型返回的 JSON 无法解析', raw }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '提议要是一个 JSON 对象：{ "forceX": 数字, "forceZ": 数字 }', raw }
  }

  const record = parsed as Record<string, unknown>
  const forceX = toFiniteNumber(record.forceX)
  const forceZ = toFiniteNumber(record.forceZ)
  if (forceX === null || forceZ === null) {
    return { ok: false, error: 'forceX 与 forceZ 都要给，且必须是有限数字', raw }
  }

  const safeLimit = limit * GYM_FORCE_MARGIN
  const magnitude = Math.hypot(forceX, forceZ)
  if (magnitude > safeLimit) {
    const scale = safeLimit / magnitude
    return {
      ok: true,
      action: { forceX: round4(forceX * scale), forceZ: round4(forceZ * scale) },
      clamped: true,
      original: { forceX: round4(forceX), forceZ: round4(forceZ) },
      raw,
      source,
    }
  }
  return {
    ok: true,
    action: { forceX: round4(forceX), forceZ: round4(forceZ) },
    clamped: false,
    original: null,
    raw,
    source,
  }
}

export interface GymDecisionOptions {
  /**
   * 出网口：生产传 llmStore.invoke（唯一出网口，冷却 / 次数上限 / 脱敏都在里面）；
   * 测试注入替身。缺省走 llmStore.invoke 的动态引用。
   */
  invoke?: GymInvokeFn
  /** 决策来源留档（ok 结果里原样带回） */
  provider?: string
  model?: string
  baseUrl?: string
  /** 领域资料摘录（调用方先检索再传进来；空数组 = 不注入） */
  references?: GymKnowledgeReference[]
}

/**
 * 请求一次力动作提议：快照 → 提示词 → 出网 → 解析。
 *
 * 永不抛异常，也永不返回"拿不准"的动作——要么给一个过了安全校验的
 * `{ forceX, forceZ }`，要么给一句能直接显示的失败原因。
 */
export const proposeForceAction = async (
  snapshot: GymDecisionSnapshot,
  options: GymDecisionOptions = {},
): Promise<ForceProposalResult> => {
  const invoke = options.invoke ?? defaultInvoke
  const startedAt = Date.now()

  let result: GymInvokeResult
  try {
    // 出网口按约定不抛异常；真抛了也不能把这层炸穿——兜成一句可读的失败
    result = await invoke(
      buildGymDecisionMessages(snapshot, options.references ?? []),
      llmConfig.controllerMaxTokens,
    )
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : String(error)
    return { ok: false, error: `LLM 调用异常：${message}`, raw: '' }
  }

  // 问过模型就有对应的调用记录，成败不论；出网口自己抛了异常的那种连记录都还没有
  const auditIds: ProposalAuditIds =
    result.auditIds && result.auditIds.length > 0 ? { auditIds: result.auditIds } : {}

  if (!result.ok) {
    return { ok: false, error: result.error || 'LLM 调用失败', raw: '', ...auditIds }
  }

  // 「正文为空」分两种：被输出预算截断（可重试）与模型真没给（调大也没用）
  if (!result.content) {
    return {
      ok: false,
      error:
        result.emptyReason === 'truncated'
          ? '模型输出被长度上限截断（推理占用了输出预算），可稍后重试'
          : '模型返回了空内容，可稍后重试',
      raw: '',
      ...auditIds,
    }
  }

  // 托管通道故障转移后，实际出主意的不一定是请求里点名的那家：以出网口报回来的为准。
  // 报了实际应答方，请求里那个端点地址就对不上了，不再带着
  const source: ForceProposalSource = {
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.baseUrl && !result.providerId ? { baseUrl: options.baseUrl } : {}),
    ...(result.providerId ? { provider: result.providerId } : {}),
    ...(result.model ? { model: result.model } : {}),
  }

  const parsed = parseForceProposal(result.content, snapshot.forceLimit, source)
  if (!parsed.ok) return { ...parsed, ...auditIds }

  // usage / 耗时 / 提示词版本不属于解析层的职责，由这一层在 ok 结果上原样附回
  return {
    ...parsed,
    ...(result.usage ? { usage: result.usage } : {}),
    latencyMs: Date.now() - startedAt,
    promptVersion: await gymDecisionPromptVersion((options.references ?? []).length > 0),
    ...auditIds,
  }
}
