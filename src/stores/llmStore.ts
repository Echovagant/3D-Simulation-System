/**
 * LLM 接入中枢：提供商选择、key 状态、两种托管模式与统一的出网口。
 *
 * 出网只走 `invoke`（自带 Key 直连厂商）或 `invokeHosted`（经后端），
 * 次数上限、冷却期与错误脱敏都收在出网口里——旁路调用（解释、测试连接）绕不过去。
 * key 本体不在这里：直连在 `services/llm/secret.ts` 的内存槽位，托管在后端密钥库。
 */
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { llmConfig } from '@/config/llm'
import { findProvider, llmProviders, type LlmProvider } from '@/config/llmProviders'
import { ApiError, isApiUnavailable } from '@/services/api/client'
import type { SceneCamera, ScenePrimitiveSpec } from '@/types'
import {
  buildSceneGenerationMessages,
  parseGeneratedScene,
} from '@/services/llm/sceneGeneration'
import {
  auditIdsOfError,
  completeLlm,
  deleteLlmKey,
  getLlmQuota,
  listLlmKeys,
  saveLlmKey,
  type LlmKeyStatus,
  type LlmQuota,
} from '@/services/api/llm'
import { callLlm, fetchModels } from '@/services/llm/client'
import {
  buildDecisionMessages,
  buildExplainMessages,
  parseLlmAction,
  type AgentSnapshot,
  type LlmAction,
} from '@/services/llm/prompts'
import { clearApiKey, getApiKey, hasApiKey, redactSecrets, setApiKey } from '@/services/llm/secret'

/** 控制器模式：规则式（默认，不出网）还是 LLM */
export type LlmControllerMode = 'rule' | 'llm'

/**
 * 密钥托管模式。
 *
 * - `direct`（默认）：自带 Key——key 只在浏览器内存里，请求直接打厂商
 * - `hosted`：托管——key 存在服务端加密保管，请求改走后端（配额、审计、故障转移在后端做）
 *
 * ⚠️ 两种模式并存，用户自己选；`direct` 的既有行为一个字都不能改。
 */
export type LlmHostingMode = 'direct' | 'hosted'

/** 归一化的 token 用量（后端已把两种拼法统一成驼峰） */
export interface LlmUsage {
  promptTokens?: number
  completionTokens?: number
}

/** 一条归一化消息 */
export type LlmMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/** 批量评测通道的出网结果（与托管调用同一套形状，额外透传 usage） */
export interface EvaluationInvokeResult {
  ok: boolean
  content: string
  error?: string
  emptyReason?: 'truncated' | 'empty'
  usage?: LlmUsage
  /** 实际答上那家：后端可能故障转移过，不一定是请求里点名的那家（托管通道才有） */
  providerId?: string
  model?: string
  /** 托管通道为这次请求写下的调用记录行号，成败都带着（托管通道才有） */
  auditIds?: number[]
}

/** 批量评测通道的出网口签名（runner 注入，不碰交互计数） */
export type EvaluationInvokeFn = (
  messages: LlmMessage[],
  maxCompletionTokens: number,
  options?: { timeoutMs?: number },
) => Promise<EvaluationInvokeResult>

/** owner token 在 localStorage 里的键名 */
const OWNER_TOKEN_KEY = 'llm-owner-token'

/** 生成一个软身份 token */
const createOwnerToken = (): string => {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  // 极老的环境没有 randomUUID：软身份不需要密码学强度，但要**稳定**
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * 取（或生成）软身份 token。
 *
 * ⚠️ 它不是密码：只用来给后端的配额、审计与密钥库分区。
 * 但它必须**稳定**——刷新页面后还是同一个，否则后端会当成换了个人，
 * 之前存在服务端的 key 就再也找不回来了。
 */
export const resolveOwnerToken = (): string => {
  let stored: string | null = null
  try {
    stored = globalThis.localStorage?.getItem(OWNER_TOKEN_KEY) ?? null
  } catch {
    // 隐私模式下 localStorage 可能直接抛错：退化成"本次会话一个新身份"
  }
  if (stored) return stored
  const created = createOwnerToken()
  try {
    globalThis.localStorage?.setItem(OWNER_TOKEN_KEY, created)
  } catch {
    // 存不进去就算了：本次会话内至少还能用同一个 token
  }
  return created
}

/** 把异常翻译成一句能直接显示的话（脱敏，不泄露内部细节） */
const describeError = (error: unknown, fallback: string): string => {
  if (isApiUnavailable(error)) return fallback
  if (error instanceof ApiError) return redactSecrets(error.message || fallback)
  if (error instanceof Error && error.message) return redactSecrets(error.message)
  return fallback
}

/**
 * LLM 接入状态。
 *
 * ⚠️ 这里**没有** API key 字段：key 放在 `services/llm/secret.ts` 的模块作用域里，
 * 刻意不进响应式（否则 DevTools 会把它整个列出来）。本 store 只暴露"配没配"这个布尔值。
 */
export const useLlmStore = defineStore('llm', () => {
  /** 当前选中的提供商 id */
  const providerId = ref(llmProviders[0].id)
  /** 每个提供商的模型 id 覆盖（没覆盖就用清单里的默认值） */
  const modelOverrides = ref<Record<string, string>>({})
  /** 每个提供商的 base_url 覆盖 */
  const baseUrlOverrides = ref<Record<string, string>>({})
  /** 当前提供商是否已配置 API key */
  const configured = ref(false)
  /** 决策来源 */
  const mode = ref<LlmControllerMode>('rule')
  /** 最近一次解释 */
  const explanation = ref('')
  /** 解释请求进行中 */
  const explaining = ref(false)
  /** 最近一次错误（已脱敏） */
  const lastError = ref('')
  /**
   * 最近一次**真实失败**的原因（已脱敏）。
   *
   * 冷却期拦截会覆盖 lastError——只报「冷却中」会把根因盖掉，
   * 用户只能看到「稍后再试」，看不到第一次到底为什么挂（实测踩过）。
   * 失败原因单独存一份，冷却文案里带上。
   */
  const lastFailure = ref('')
  /** LLM 控制器是否已降级回规则式 */
  const degraded = ref(false)
  /** 本次会话已发出的 LLM 调用次数 */
  const callCount = ref(0)
  /**
   * 批量评测通道的调用次数（与交互计数完全分开）。
   *
   * ⚠️ 它只是前端护栏，后端配额才是权威；评测跑多少不挤占交互的 60 次。
   */
  const evaluationCallCount = ref(0)
  /** 上一次调用的时间戳（毫秒） */
  const lastCallAt = ref(0)
  /** 密钥托管模式：自带 Key（默认）还是服务端托管 */
  const hostingMode = ref<LlmHostingMode>('direct')
  /** 软身份 token：后端靠它给配额、审计与密钥库分区 */
  const ownerToken = ref<string>(resolveOwnerToken())
  /** 服务端密钥库里各厂商的配置状态（只有「配没配」，没有明文） */
  const hostedKeys = ref<LlmKeyStatus[]>([])
  /** 托管通道是否可用：后端缺席时为 false，界面安静降级 */
  const hostedAvailable = ref(true)
  /** 托管通道上一次失败的原因（已脱敏） */
  const hostedError = ref('')
  /** 今日配额 */
  const quota = ref<LlmQuota | null>(null)
  /** 上一次托管调用实际由哪家厂商答上（后端可能故障转移过） */
  const lastHostedProvider = ref('')
  /**
   * 托管模式的口令（只留在内存里，不持久化）。
   *
   * 后端把派生出来的密钥缓存在自己内存里；服务器一重启，缓存就没了，
   * 这时后端要靠口令重新派生。留着它，托管模式就能自己恢复，
   * 不用用户重新提交一遍 key。
   */
  const hostedPassphrase = ref('')

  // ------------------------------------------------------------------------
  // 提供商选择持久化（**不含 key**——key 仍然只在内存里）
  //
  // 不持久化的代价：刷新会把「MiniMax（国内版 · 订阅）」这类选择静默重置回
  // 清单第一项，用户以为 key 还配着，实际连线路都换了（实测踩过的坑）。
  // 持久化的只有：选中哪条线、托管/直连、模型与 base_url 覆盖。
  // ------------------------------------------------------------------------
  const LLM_PREFS_KEY = 'llm-prefs'

  const restorePrefs = (): void => {
    try {
      const raw = globalThis.localStorage?.getItem(LLM_PREFS_KEY)
      if (!raw) return
      const prefs = JSON.parse(raw) as {
        providerId?: string
        hostingMode?: 'hosted' | 'direct'
        modelOverrides?: Record<string, string>
        baseUrlOverrides?: Record<string, string>
      }
      if (prefs.providerId && llmProviders.some((item) => item.id === prefs.providerId)) {
        providerId.value = prefs.providerId
      }
      if (prefs.hostingMode === 'hosted' || prefs.hostingMode === 'direct') {
        hostingMode.value = prefs.hostingMode
      }
      if (prefs.modelOverrides) modelOverrides.value = { ...prefs.modelOverrides }
      if (prefs.baseUrlOverrides) baseUrlOverrides.value = { ...prefs.baseUrlOverrides }
    } catch {
      // 坏数据不响应用户：按默认值走
    }
  }

  restorePrefs()

  watch(
    [providerId, hostingMode, modelOverrides, baseUrlOverrides],
    () => {
      try {
        globalThis.localStorage?.setItem(
          LLM_PREFS_KEY,
          JSON.stringify({
            providerId: providerId.value,
            hostingMode: hostingMode.value,
            modelOverrides: modelOverrides.value,
            baseUrlOverrides: baseUrlOverrides.value,
          }),
        )
      } catch {
        // 隐私模式下写不进 localStorage：跳过，本次会话内选择仍有效
      }
    },
    { deep: true },
  )

  /** 冷却截止时间戳：失败后这段时间内不再重试 */
  let cooldownUntil = 0
  /** 托管通道自己的冷却：别让后端的故障拖累自带 Key 那条路 */
  let hostedCooldownUntil = 0
  /** 评测通道的 UI 上限（可通过 resetEvaluationBudget 调整） */
  let evaluationCallLimit = llmConfig.evaluationCallsPerSession
  /** 解释请求的序号：只有序号最新的那次请求才允许写状态 */
  let explainSeq = 0
  /** 在途的解释请求：并发调用共享它，不重复发请求 */
  let explainPending: { promise: Promise<string>; seq: number } | null = null

  /** 当前提供商 */
  const provider = computed<LlmProvider>(() => findProvider(providerId.value) ?? llmProviders[0])
  /** 当前使用的模型 id */
  const model = computed<string>(
    () => modelOverrides.value[providerId.value] ?? provider.value.model,
  )
  /** 当前使用的 base_url（覆盖值为空串时回退清单默认——?? 放行空串是坑） */
  const baseUrl = computed<string>(
    () => baseUrlOverrides.value[providerId.value] || provider.value.baseUrl,
  )
  /** 服务端是否至少有一家配了 key（托管通道能不能用） */
  const hostedAnyConfigured = computed<boolean>(() =>
    hostedKeys.value.some((item) => item.configured),
  )
  /** 当前选中的厂商在服务端有没有 key */
  const hostedProviderConfigured = computed<boolean>(() =>
    hostedKeys.value.some((item) => item.providerId === providerId.value && item.configured),
  )
  /** 当前模式生效的冷却截止时间：两种模式各算各的 */
  const currentCooldownUntil = (): number =>
    hostingMode.value === 'hosted' ? hostedCooldownUntil : cooldownUntil

  /**
   * 冷却期拦截文案：**必须带上一次失败的真实原因**。
   * 只报「冷却中」等于把根因藏起来——用户重试一次看到的还是同一句话，
   * 却永远不知道第一次为什么挂（密钥被拒？超时？模型没订阅？）。
   */
  const cooldownBlockError = (): string => {
    const remain = Math.max(0, Math.ceil((currentCooldownUntil() - Date.now()) / 1000))
    return lastFailure.value
      ? `上一次调用失败后仍在冷却期（还需 ${remain} 秒）· 失败原因：${lastFailure.value}`
      : `上一次调用失败后仍在冷却期（还需 ${remain} 秒）`
  }

  const syncConfigured = (): void => {
    configured.value =
      hostingMode.value === 'hosted' ? hostedAnyConfigured.value : hasApiKey(providerId.value)
  }

  /** 切换提供商：换 key 槽位，也载入它自己的默认模型与端点 */
  const selectProvider = (id: string): void => {
    if (!findProvider(id)) return
    // 换厂商了：在途的解释属于上一家，回来时不能再写进状态
    invalidateExplanation()
    providerId.value = id
    syncConfigured()
    lastError.value = ''
  }

  /** 改模型 id（模型迭代很快、还常常与账号绑定，所以让它可以随手改） */
  const setModel = (value: string): void => {
    modelOverrides.value = { ...modelOverrides.value, [providerId.value]: value.trim() }
  }

  /** 改 base_url（换代理网关、自建服务时用得到）；空串 = 删掉覆盖、回到清单默认 */
  const setBaseUrl = (value: string): void => {
    const next = { ...baseUrlOverrides.value }
    const trimmed = value.trim().replace(/\/+$/, '')
    if (trimmed) next[providerId.value] = trimmed
    else delete next[providerId.value]
    baseUrlOverrides.value = next
  }

  /** 写入 key（只进内存，按提供商分槽） */
  const applyKey = (value: string): void => {
    setApiKey(providerId.value, value)
    syncConfigured()
    // 换了 key 就作废上一次的模型列表——那是上一把 key 的能力边界
    availableModels.value = []
    modelsLoaded.value = false
    modelsError.value = ''
    if (configured.value) {
      lastError.value = ''
      degraded.value = false
    }
  }

  /**
   * 认出用户贴的是哪一种凭证。
   *
   * ⚠️ 厂商常发好几种凭证，彼此不通用。贴错了的报错完全指不到真正原因上
   * （401 看着像 key 错了，「模型不存在」看着像模型名错了），
   * 所以在用户填的时候就告诉他「你这把是哪一种」。
   *
   * ⚠️ **必须按前缀长度从长到短匹配**：百炼的按量 Key 是 `sk-` 开头、
   * 套餐 Key 是 `sk-sp-` 开头——短的 `sk-` 是长的 `sk-sp-` 的前缀，
   * 先匹配短的会把套餐 key 误判成按量 key。
   *
   * ⚠️ 只在**同一厂商内**比对：拿别家厂商的 key 贴进来是「贴错了厂商」，
   * 不是「凭证类型不对」，两回事。
   *
   * @returns 认出来是哪种；认不出返回 null（不该拦——前缀规则可能过时）
   */
  const detectKeyKind = (value: string): 'standard' | 'subscription' | null => {
    const trimmed = value.trim()
    if (!trimmed) return null
    const family = provider.value.keyFamily
    if (!family) return null
    // 同一厂商里，声明了前缀的接入线；按前缀长度倒序（长的先试）
    const siblings = llmProviders
      .filter((item) => item.keyFamily === family && item.keyPrefix)
      .sort((a, b) => (b.keyPrefix?.length ?? 0) - (a.keyPrefix?.length ?? 0))
    for (const sibling of siblings) {
      if (trimmed.startsWith(sibling.keyPrefix as string)) {
        return sibling.keyKind ?? null
      }
    }
    return null
  }

  /** 用户贴的 key 属于别家厂商吗（提示语与「凭证类型不对」不同） */
  const keyFamilyMismatch = computed<string>(() => {
    const trimmed = getApiKey(providerId.value).trim()
    if (!trimmed) return ''
    const family = provider.value.keyFamily
    if (!family) return ''
    // 别家有前缀、且这把 key 命中了别家的前缀 → 是别家的 key
    const others = llmProviders.filter((item) => item.keyFamily !== family && item.keyPrefix)
    const hit = others.find((item) => trimmed.startsWith(item.keyPrefix as string))
    if (!hit) return ''
    const name = llmProviders.find((item) => item.id === providerId.value)?.name ?? '当前服务商'
    return `这把 key 看起来是 ${hit.keyFamily} 的，不是 ${name} 的——key 按厂商分槽存放，换厂商要重新粘贴。`
  })

  /** 用户贴的 key 与当前条目期望的是否一致 */
  const keyKindMismatch = computed<string>(() => {
    const expected = provider.value.keyKind
    if (!expected) return ''
    const current = detectKeyKind(getApiKey(providerId.value))
    if (!current) return ''
    return current === expected ? '' : expected === 'subscription'
      ? '这把是按量计费的 Key，当前条目要的是订阅 Key——两者不通用，请换条目或换 Key。'
      : '这把是订阅 Key，当前条目要的是按量计费的 Key——两者不通用。订阅 Key 请按区域选条目：国内用「MiniMax（国内版 · 订阅）」，海外用「MiniMax（订阅）」。'
  })

  /** 清掉当前提供商的 key */
  const clearKey = (): void => {
    clearApiKey(providerId.value)
    syncConfigured()
    if (providerId.value === llmProviders[0].id) explanation.value = ''
    lastError.value = ''
  }

  /**
   * 切换密钥托管模式。
   *
   * ⚠️ 这里只改「请求走哪条路」：自带 Key 那条路的内存 key、
   * 直连厂商的拼包逻辑都一个字不动。
   */
  const setHostingMode = async (next: LlmHostingMode): Promise<void> => {
    if (next !== 'direct' && next !== 'hosted') return
    hostingMode.value = next
    hostedError.value = ''
    syncConfigured()
    if (next === 'hosted') await refreshHostedKeys()
  }

  /**
   * 拉取服务端密钥库的状态。
   *
   * 后端缺席是**正常状态**：这里只把它记成「不可用」，不抛错、不打断界面。
   */
  const refreshHostedKeys = async (): Promise<boolean> => {
    try {
      hostedKeys.value = await listLlmKeys(ownerToken.value)
      hostedAvailable.value = true
      hostedError.value = ''
      syncConfigured()
      return true
    } catch (error) {
      hostedAvailable.value = false
      hostedKeys.value = []
      hostedError.value = describeError(error, '后端不可达，托管功能暂时不可用')
      syncConfigured()
      return false
    }
  }

  /**
   * 把 key 交给后端保管。
   *
   * ⚠️ 明文 key 只在这一次请求体里出现：后端加密存下，
   * 前端**不留存**（刷新、DevTools、响应式状态里都没有它）。
   */
  const submitHostedKey = async (
    provider: string,
    apiKey: string,
    passphrase?: string,
  ): Promise<boolean> => {
    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      hostedError.value = 'API Key 不能为空'
      return false
    }
    try {
      await saveLlmKey(ownerToken.value, {
        providerId: provider,
        apiKey: trimmedKey,
        ...(passphrase && passphrase.trim() ? { passphrase: passphrase.trim() } : {}),
      })
      hostedAvailable.value = true
      hostedError.value = ''
      // 留住口令：后端重启后要靠它重新派生密钥
      hostedPassphrase.value = passphrase?.trim() ?? ''
      await refreshHostedKeys()
      return true
    } catch (error) {
      hostedAvailable.value = !isApiUnavailable(error)
      hostedError.value = describeError(error, '后端不可达，key 没能存进去')
      return false
    }
  }

  /** 删掉服务端某个厂商的 key */
  const removeHostedKey = async (provider: string): Promise<boolean> => {
    try {
      await deleteLlmKey(ownerToken.value, provider)
      hostedError.value = ''
      await refreshHostedKeys()
      return true
    } catch (error) {
      hostedAvailable.value = !isApiUnavailable(error)
      hostedError.value = describeError(error, '后端不可达，key 没能删掉')
      return false
    }
  }

  /** 读今日配额 */
  const refreshQuota = async (): Promise<boolean> => {
    try {
      quota.value = await getLlmQuota(ownerToken.value)
      return true
    } catch (error) {
      // ⚠️ 配额是辅助信息，读不到不代表托管通道坏了——不能因此把通道判成不可用
      hostedError.value = describeError(error, '后端不可达，配额暂时读不到')
      return false
    }
  }

  /** 还能不能发请求：没配 key、超了次数上限、还在冷却里，都不行 */
  const canCall = (): boolean => {
    if (!configured.value) return false
    if (callCount.value >= llmConfig.maxCallsPerSession) return false
    if (Date.now() < currentCooldownUntil()) return false
    return true
  }

  /**
   * 发一次托管请求（两条通道共用的一小段网络逻辑）。
   *
   * 只负责拼归一化请求与归一化回执；计数、冷却与错误位由调用方决定，
   * 避免评测通道复制一份网络代码后与交互通道悄悄漂移。
   *
   * 回执里带着实际答上那家与这次请求的调用记录行号：故障转移后出主意的不一定是
   * 请求里点名的那家，调用方留档时以这里报回来的为准。
   */
  const requestHostedCompletion = async (
    messages: LlmMessage[],
    maxCompletionTokens: number,
  ) => {
    const result = await completeLlm(ownerToken.value, {
      // 当前厂商在服务端没存 key 时不指定厂商：让后端按自己的顺序挑
      ...(hostedProviderConfigured.value
        ? { providerId: providerId.value, model: model.value }
        : {}),
      messages,
      maxTokens: maxCompletionTokens,
      // 后端重启后内存里的派生密钥没了，带上口令让它自己恢复
      ...(hostedPassphrase.value ? { passphrase: hostedPassphrase.value } : {}),
    })
    lastHostedProvider.value = result.providerId
    const emptyReason: 'truncated' | 'empty' =
      result.finishReason === 'length' ? 'truncated' : 'empty'
    return {
      ok: true as const,
      content: result.content,
      error: '',
      // 正文空时把「被截断」与「真空」区分开，与自带 Key 那条路保持同一套口径
      ...(result.content ? {} : { emptyReason }),
      ...(result.finishReason ? { finishReason: result.finishReason } : {}),
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.providerId ? { providerId: result.providerId } : {}),
      ...(result.model ? { model: result.model } : {}),
      ...(result.auditIds ? { auditIds: result.auditIds } : {}),
    }
  }

  /**
   * 托管模式的出网口：请求交给后端，后端再打厂商。
   *
   * ⚠️ 前端在这里**不再按协议拼请求**——只发归一化的形状，
   * 三族协议的差别、故障转移与审计都由后端负责。
   *
   * 这个函数**永不抛异常**：后端缺席也只是失败，界面照常。
   */
  const invokeHosted = async (
    messages: LlmMessage[],
    maxCompletionTokens: number,
    isCurrent: () => boolean = () => true,
  ) => {
    if (!hostedAvailable.value) {
      const error = hostedError.value || '后端不可达，托管模式暂时不可用'
      if (isCurrent()) lastError.value = error
      return { ok: false as const, content: '', error }
    }
    if (!hostedAnyConfigured.value) {
      const error = '未配置任何厂商的 API Key（托管模式下先在服务端存一个）'
      if (isCurrent()) lastError.value = error
      return { ok: false as const, content: '', error }
    }
    if (callCount.value >= llmConfig.maxCallsPerSession) {
      const error = `已达本次会话的调用上限（${llmConfig.maxCallsPerSession} 次）`
      if (isCurrent()) lastError.value = error
      return { ok: false as const, content: '', error }
    }
    // 冷却期：失败后这段时间内一律不再出网（被拦下的请求也不计数）
    if (Date.now() < hostedCooldownUntil) {
      const error = cooldownBlockError()
      if (isCurrent()) lastError.value = error
      return { ok: false as const, content: '', error }
    }

    callCount.value += 1
    lastCallAt.value = Date.now()

    try {
      const result = await requestHostedCompletion(messages, maxCompletionTokens)
      if (isCurrent()) lastError.value = ''
      return result
    } catch (error) {
      const unavailable = isApiUnavailable(error)
      if (unavailable) hostedAvailable.value = false
      const message = describeError(error, '后端不可达，托管调用失败')
      hostedError.value = message
      if (isCurrent()) {
        lastError.value = message
        lastFailure.value = message
        hostedCooldownUntil = Date.now() + llmConfig.cooldownMs
      }
      // 厂商没答上时，失败的几次尝试也写下了调用记录：行号留给调用方去对
      const auditIds = auditIdsOfError(error)
      return {
        ok: false as const,
        content: '',
        error: message,
        ...(auditIds.length > 0 ? { auditIds } : {}),
      }
    }
  }

  /**
   * 批量评测通道的出网口：**只走托管**，独立计数。
   *
   * 与 `invoke` 的区别就三点：不读写交互的 `callCount`、直连模式直接拒绝
   * （不偷偷用浏览器 key）、成功时把 usage 原样透传。冷却 / 配额 / 后端缺席
   * 一律转成可读失败，runner 据此回落 proportional，不重试、不等待。
   */
  const invokeForEvaluation: EvaluationInvokeFn = async (messages, maxCompletionTokens) => {
    if (hostingMode.value !== 'hosted') {
      return {
        ok: false,
        content: '',
        error: '批量评测的 LLM 策略只支持托管模式：请先切到托管并在服务端配置 Key（加密保存，刷新不用重填）',
      }
    }
    // 冷却期先拦：哪怕上一次把通道判成不可用，这一步也只报「冷却中」，
    // 让 runner 当步回落，而不是把同一个根因重复刷进结果
    if (Date.now() < hostedCooldownUntil) {
      const remain = Math.max(0, Math.ceil((hostedCooldownUntil - Date.now()) / 1000))
      return { ok: false, content: '', error: `冷却中（还需 ${remain} 秒）` }
    }
    if (!hostedAvailable.value) {
      return {
        ok: false,
        content: '',
        error: hostedError.value || '后端不可达，托管模式暂时不可用',
      }
    }
    if (!hostedAnyConfigured.value) {
      return {
        ok: false,
        content: '',
        error: '未配置任何厂商的 API Key（托管模式下先在服务端存一个）',
      }
    }
    if (evaluationCallCount.value >= evaluationCallLimit) {
      return {
        ok: false,
        content: '',
        error: `已达本次评测的调用上限（${evaluationCallLimit} 次）`,
      }
    }

    evaluationCallCount.value += 1
    try {
      return await requestHostedCompletion(messages, maxCompletionTokens)
    } catch (error) {
      const unavailable = isApiUnavailable(error)
      if (unavailable) hostedAvailable.value = false
      const message = describeError(error, '后端不可达，托管调用失败')
      hostedError.value = message
      // 评测失败也进托管冷却：后端在抖时别让下一批请求继续砸它
      hostedCooldownUntil = Date.now() + llmConfig.cooldownMs
      const auditIds = auditIdsOfError(error)
      return { ok: false, content: '', error: message, ...(auditIds.length > 0 ? { auditIds } : {}) }
    }
  }

  /** 重置评测通道的计数；给了合法上限就一并改掉 UI 护栏 */
  const resetEvaluationBudget = (limit?: number): void => {
    evaluationCallCount.value = 0
    evaluationCallLimit =
      typeof limit === 'number' && Number.isFinite(limit) && limit > 0
        ? Math.floor(limit)
        : llmConfig.evaluationCallsPerSession
  }

  /**
   * 统一的发请求入口：记账、错误脱敏、失败进冷却。
   *
   * 这是**唯一的出网口**，冷却期必须拦在这里——
   * 只在调用方（requestAction）检查的话，"解释"与"测试连接"这些旁路会绕过它直接发出去。
   *
   * `isCurrent` 是过期守卫：返回 false 时这次请求的结果不再写进共享状态
   * （错误、冷却都不写），免得过期的失败把后来的状态盖掉。
   */
  const invoke = async (
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
    maxCompletionTokens: number,
    isCurrent: () => boolean = () => true,
    /** 单次调用可覆盖的超时：场景生成这类大 JSON 输出比聊天慢得多 */
    timeoutMs?: number,
  ) => {
    // 托管模式改走后端；自带 Key 那条路（下面这段）一个字都不动
    if (hostingMode.value === 'hosted') {
      return invokeHosted(messages, maxCompletionTokens, isCurrent)
    }
    if (!configured.value) {
      lastError.value = `未配置 ${provider.value.name} 的 API Key`
      return { ok: false as const, content: '', error: lastError.value }
    }
    if (callCount.value >= llmConfig.maxCallsPerSession) {
      lastError.value = `已达本次会话的调用上限（${llmConfig.maxCallsPerSession} 次）`
      return { ok: false as const, content: '', error: lastError.value }
    }
    // 冷却期：失败后这段时间内一律不再出网（被拦下的请求也不计数）
    if (Date.now() < cooldownUntil) {
      const error = cooldownBlockError()
      if (isCurrent()) lastError.value = error
      return { ok: false as const, content: '', error }
    }

    callCount.value += 1
    lastCallAt.value = Date.now()

    const result = await callLlm({
      provider: provider.value,
      model: model.value,
      baseUrl: baseUrl.value,
      messages,
      maxCompletionTokens,
      ...(timeoutMs ? { timeoutMs } : {}),
    })
    if (!result.ok) {
      const error = result.error ?? '调用失败'
      if (isCurrent()) {
        lastError.value = error
        lastFailure.value = error
        cooldownUntil = Date.now() + llmConfig.cooldownMs
      }
      return { ok: false as const, content: '', error }
    }
    if (isCurrent()) lastError.value = ''
    return { ok: true as const, content: result.content, error: '' }
  }

  /** 连通性测试：发一个极短的请求 */
  const testConnection = async (): Promise<boolean> => {
    const result = await invoke([{ role: 'user', content: '回复两个字：可用' }], 32)
    return result.ok
  }

  // ------------------------------------------------------------------------
  // 模型列表
  // ------------------------------------------------------------------------

  /** 这把 key 实际能用的模型 id */
  const availableModels = ref<string[]>([])
  /** 正在拉模型列表 */
  const loadingModels = ref(false)
  /** 拉模型列表失败的原因 */
  const modelsError = ref('')
  /** 已经拉过一次（避免重复点按钮重复发请求） */
  const modelsLoaded = ref(false)

  /**
   * 拉一把 key 实际能用的模型列表。
   *
   * ⚠️ 模型 id 跟账号绑定：订阅 Key 与按量计费 Key 能调的模型不是一套。
   * 拉一次就能看到这把 key 的能力边界，比手填模型名再撞 404 划算。
   */
  const loadModels = async (): Promise<boolean> => {
    if (loadingModels.value) return false
    // 这条线没有模型列表接口（百炼 Coding Plan 就是）——直接跳过，
    // 不发一个必然失败的请求。
    if (provider.value.models === false) {
      modelsError.value = '这条接入线没有开放模型列表接口，模型名需要手填'
      return false
    }
    loadingModels.value = true
    modelsError.value = ''
    try {
      const result = await fetchModels({
        provider: provider.value,
        baseUrl: baseUrl.value,
      })
      if (!result.ok) {
        availableModels.value = []
        modelsError.value = result.error ?? '查询模型列表失败'
        modelsLoaded.value = true
        return false
      }
      availableModels.value = result.models
      modelsLoaded.value = true
      return true
    } finally {
      loadingModels.value = false
    }
  }

  /** 换模型（从拉到的列表里选） */
  const applyModel = (value: string): void => {
    setModel(value)
  }

  /**
   * 让在途的解释请求作废。
   *
   * 换了提供商或重置了会话之后，在途请求的结果已经不对应当前的语境，
   * 回来时必须丢掉——否则界面会显示上一家的解释。
   */
  const invalidateExplanation = (): void => {
    if (!explainPending) return
    explainSeq += 1
    explainPending = null
    explaining.value = false
  }

  /**
   * 请求一次解释（按需触发，不自动调用）。
   *
   * 并发调用共享**同一次**请求：后来的调用等到的是这一次的网络结果，
   * 不是上一次遗留的旧文本；已经在途的请求也不会被重复发出。
   */
  const requestExplanation = (snapshot: AgentSnapshot): Promise<string> => {
    if (explainPending) return explainPending.promise
    const seq = ++explainSeq
    explaining.value = true
    const request = (async (): Promise<string> => {
      const result = await invoke(
        buildExplainMessages(snapshot),
        llmConfig.explainMaxTokens,
        () => seq === explainSeq,
      )
      // 过期结果直接丢弃：不写解释、不覆盖错误
      if (seq !== explainSeq) return ''
      if (!result.ok) {
        explanation.value = ''
        return ''
      }
      explanation.value = result.content
      return result.content
    })()
    const tracked = request.finally(() => {
      if (explainPending?.seq === seq) explainPending = null
      if (seq === explainSeq) explaining.value = false
    })
    explainPending = { promise: tracked, seq }
    return tracked
  }

  /**
   * 请求一个动作。
   *
   * 返回 `null` 表示"这次没有可用动作"——调用方必须回落规则式控制器。
   */
  const requestAction = async (snapshot: AgentSnapshot): Promise<LlmAction | null> => {
    if (!configured.value) {
      if (hostingMode.value === 'hosted') {
        // 托管通道不可用有两种原因，别混为一谈：后端不在 vs 一个 key 都没存
        lastError.value = hostedAvailable.value
          ? '未配置任何厂商的 API Key（托管模式下先在服务端存一个，LLM 控制器未启用）'
          : hostedError.value || '后端不可达，托管模式暂时不可用'
      } else {
        lastError.value = `未配置 ${provider.value.name} 的 API Key（LLM 控制器未启用）`
      }
      return null
    }
    if (!canCall()) {
      if (callCount.value >= llmConfig.maxCallsPerSession) {
        lastError.value = `已达本次会话的调用上限（${llmConfig.maxCallsPerSession} 次），控制器已回落到规则式`
      } else if (Date.now() < currentCooldownUntil()) {
        lastError.value = `${cooldownBlockError()}，控制器已回落到规则式`
      }
      return null
    }
    const result = await invoke(buildDecisionMessages(snapshot), llmConfig.controllerMaxTokens)
    if (!result.ok) return null

    // 正文空要先说清是哪一种空：
    // 「被输出预算截断」调大上限就能救，「模型真没给」调大也没用——
    // 两者都报「无法解析」的话，用户既不知道怎么修，也无从判断该不该重试。
    if (!result.content) {
      lastError.value =
        result.emptyReason === 'truncated'
          ? '模型输出被长度上限截断（推理占用了输出预算），已回落到规则式'
          : '模型返回了空内容，已回落到规则式'
      return null
    }

    const action = parseLlmAction(result.content, snapshot.maxSpeed)
    if (!action) {
      lastError.value = '模型返回的动作无法解析，已回落到规则式'
      return null
    }
    return action
  }

  /**
   * 场景生成：用户一句话描述 → 基础体清单。
   *
   * 守卫口径与决策动作一致（上限/冷却/降级都如实报错）；
   * 解析层（parseGeneratedScene）永不抛异常，畸形输出逐条转成 skipped。
   */
  const requestSceneGeneration = async (
    userPrompt: string,
  ): Promise<
    | { ok: true; objects: ScenePrimitiveSpec[]; skipped: string[]; camera?: SceneCamera }
    | { ok: false; error: string }
  > => {
    if (degraded.value) {
      return { ok: false, error: lastError.value || 'LLM 控制器已降级' }
    }
    if (!canCall()) {
      const reason =
        callCount.value >= llmConfig.maxCallsPerSession
          ? `已达本次会话的调用上限（${llmConfig.maxCallsPerSession} 次）`
          : Date.now() < currentCooldownUntil()
            ? cooldownBlockError()
            : `未配置 ${provider.value.name} 的 API Key`
      return { ok: false, error: reason }
    }
    const result = await invoke(
      buildSceneGenerationMessages(userPrompt),
      llmConfig.controllerMaxTokens * 2,
      () => true,
      llmConfig.sceneGenTimeoutMs,
    )
    if (!result.ok) {
      return { ok: false, error: lastError.value || 'LLM 调用失败' }
    }
    if (!result.content) {
      return {
        ok: false,
        error:
          result.emptyReason === 'truncated' ? '模型输出被长度上限截断' : '模型返回了空内容',
      }
    }
    const parsed = parseGeneratedScene(result.content)
    if (!parsed.ok) {
      return { ok: false, error: parsed.error }
    }
    return {
      ok: true,
      objects: parsed.objects,
      skipped: parsed.skipped,
      ...(parsed.camera ? { camera: parsed.camera } : {}),
    }
  }

  /** 标记降级（LLM 控制器用不了） */
  const markDegraded = (reason: string): void => {
    degraded.value = true
    if (reason) lastError.value = reason
  }

  /** 解除降级标记（LLM 恢复可用） */
  const clearDegraded = (): void => {
    degraded.value = false
  }

  /** 外部设置一条错误提示（已脱敏的短消息） */
  const setError = (message: string): void => {
    lastError.value = message
  }

  /** 重置本次会话的计数 */
  const resetSession = (): void => {
    // 会话重置了：在途的解释属于上一段会话，回来时不能再写进状态
    invalidateExplanation()
    callCount.value = 0
    lastCallAt.value = 0
    cooldownUntil = 0
    hostedCooldownUntil = 0
    degraded.value = false
    lastError.value = ''
  }

  syncConfigured()

  return {
    providerId,
    modelOverrides,
    baseUrlOverrides,
    configured,
    mode,
    explanation,
    explaining,
    lastError,
    degraded,
    callCount,
    lastCallAt,
    evaluationCallCount,
    provider,
    model,
    baseUrl,
    hostingMode,
    ownerToken,
    hostedKeys,
    hostedAvailable,
    hostedError,
    hostedAnyConfigured,
    hostedProviderConfigured,
    quota,
    lastHostedProvider,
    selectProvider,
    setModel,
    setBaseUrl,
    applyKey,
    clearKey,
    setHostingMode,
    refreshHostedKeys,
    submitHostedKey,
    removeHostedKey,
    hostedPassphrase,
    refreshQuota,
    canCall,
    testConnection,
    availableModels,
    loadingModels,
    modelsError,
    modelsLoaded,
    loadModels,
    applyModel,
    detectKeyKind,
    keyKindMismatch,
    keyFamilyMismatch,
    invoke,
    invokeForEvaluation,
    resetEvaluationBudget,
    requestExplanation,
    requestAction,
    requestSceneGeneration,
    markDegraded,
    clearDegraded,
    setError,
    resetSession,
  }
})
