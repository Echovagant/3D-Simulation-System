/**
 * Agent 评测台 · LLM 策略适配器。
 *
 * 把「每 N 步决策一次」拆成状态机：非决策步复用上一次的力；决策步才出网；
 * 预算耗尽、连续失败 3 次、命中冷却任一 → 该 run 余下全部回落 proportional。
 *
 * ⚠️ 出网口由调用方注入（生产传 llmStore.invokeForEvaluation，测试传替身）；
 * 这里**永不抛异常**，失败一律转成可读错误并就地回落。
 * `computeGymEvalForce` 从 evaluate 引入会形成模块环，但两边的顶层互不调用
 * 对方的值（只在函数体里用），ESM 的延迟绑定足以覆盖；这样回落的公式与
 * 规则策略逐位一致，避免两份实现漂移。
 */
import {
  computeGymEvalForce,
  type GymEvalForce,
  type GymEvalForceInput,
} from './evaluate'
import {
  buildGymDecisionSnapshot,
  proposeForceAction,
  type GymForceAction,
} from '@/services/llm/gymDecision'
import type { GymObservation } from '@/services/api/gymWorkbench'
import type { EvaluationInvokeFn } from '@/stores/llmStore'

/** 默认每 N 步决策一次 */
export const LLM_POLICY_DEFAULT_INTERVAL = 5

/** 决策间隔范围（1..20） */
export const LLM_POLICY_MIN_INTERVAL = 1
export const LLM_POLICY_MAX_INTERVAL = 20

/** 单 run 默认调用上限（任务书：硬上限 60） */
export const LLM_POLICY_DEFAULT_MAX_CALLS = 60

/** 连续失败多少次后降级 */
export const LLM_POLICY_MAX_FAILURES = 3

export interface LlmPolicyConfig {
  /** 每多少步决策一次（1..20） */
  decisionInterval: number
  /** 单 run 调用硬上限（默认 60） */
  maxCallsPerRun: number
  /** 出网口：托管评测通道 */
  invoke: EvaluationInvokeFn
  /** 决策来源留档（透传给 proposeForceAction） */
  provider?: string
  model?: string
  baseUrl?: string
}

export interface LlmPolicyState {
  /** 最近一次成功决策的动作（非决策步复用它） */
  lastAction: GymForceAction | null
  /** 最近一次决策发生在第几步（-1 = 还没决策过） */
  lastDecisionStep: number
  /** 最近一次成功决策是哪家服务商、哪个模型出的：沿用它的力时，审计行写得出「这个力是谁定的」 */
  lastProvider: string | null
  lastModel: string | null
  llmCalls: number
  promptTokens: number
  completionTokens: number
  fallbackSteps: number
  clampedActions: number
  consecutiveFailures: number
  degradedAtStep: number | null
  budgetExhausted: boolean
}

/** 一次 decideLlmForce 的结果 */
export interface LlmForceDecision {
  action: GymForceAction
  /** 这一步的动作是否来自 LLM（非决策步复用时为 false） */
  usedLlm: boolean
  /** 这一步是否回落到了 proportional */
  fallback: boolean
  state: LlmPolicyState
  /**
   * 下面这些是写进审计行用的留档。provider / model 只在这一步的力出自模型时才有
   * （问模型的那一步，或沿用它的力的一步）；其余几项只在 usedLlm 为真时有值。
   * auditIds 例外：这一步只要问过模型（成败不论）就带着对应的托管调用记录行号。
   */
  provider?: string
  model?: string
  /** 合力超出安全线，被解析层等比缩回 */
  clamped?: boolean
  /** 收窄之前的力（clamped 为真时才有） */
  original?: GymForceAction
  promptTokens?: number
  completionTokens?: number
  /** 模型原话（截断），排障用 */
  raw?: string
  /** 这次用的提示词版本（正文的内容哈希） */
  promptVersion?: string
  /** 走托管通道时，这一步问模型对应的调用记录行号；没问模型的那几步没有 */
  auditIds?: number[]
}

export const createLlmPolicyState = (): LlmPolicyState => ({
  lastAction: null,
  lastDecisionStep: -1,
  lastProvider: null,
  lastModel: null,
  llmCalls: 0,
  promptTokens: 0,
  completionTokens: 0,
  fallbackSteps: 0,
  clampedActions: 0,
  consecutiveFailures: 0,
  degradedAtStep: null,
  budgetExhausted: false,
})

const clampInterval = (interval: number): number => {
  if (!Number.isFinite(interval)) return LLM_POLICY_DEFAULT_INTERVAL
  return Math.min(LLM_POLICY_MAX_INTERVAL, Math.max(LLM_POLICY_MIN_INTERVAL, Math.round(interval)))
}

/**
 * 这一步要不要重新问模型。
 *
 * 第 0 步必须决策；之后每 N 步一次。已经降级 / 预算耗尽时返回 true——
 * 让 decideLlmForce 每一步都走 proportional 分支，而不是复用 LLM 的旧动作。
 */
export const shouldDecideWithLlm = (
  step: number,
  interval: number,
  state: LlmPolicyState,
): boolean => {
  if (state.degradedAtStep !== null || state.budgetExhausted) return true
  if (!Number.isFinite(step) || step <= 0) return true
  if (state.lastDecisionStep < 0) return true
  return step - state.lastDecisionStep >= clampInterval(interval)
}

/** 一个 run 的 LLM 调用预算 = ceil(maxSteps / N)，封顶 hardCap（默认 60） */
export const llmCallBudget = (maxSteps: number, interval: number, hardCap = 60): number => {
  const steps =
    Number.isFinite(maxSteps) && maxSteps > 0 ? Math.floor(maxSteps) : 0
  if (steps <= 0) return 0
  const cap =
    Number.isFinite(hardCap) && hardCap > 0 ? Math.floor(hardCap) : LLM_POLICY_DEFAULT_MAX_CALLS
  return Math.min(cap, Math.max(1, Math.ceil(steps / clampInterval(interval))))
}

const fallbackForce = (
  observation: GymObservation,
  forceLimit: number,
): GymForceAction => {
  const input: GymEvalForceInput = {
    policy: 'proportional',
    observation,
    forceLimit,
  }
  const force: GymEvalForce = computeGymEvalForce(input)
  return { forceX: force.forceX, forceZ: force.forceZ }
}

const degradedState = (
  state: LlmPolicyState,
  step: number,
  extra: Partial<LlmPolicyState> = {},
): LlmPolicyState => ({
  ...state,
  ...extra,
  lastDecisionStep: step,
  fallbackSteps: state.fallbackSteps + 1,
  degradedAtStep: state.degradedAtStep ?? step,
})

/**
 * 算这一步的力。
 *
 * 顺序：已降级 → 非决策步复用 → 预算检查 → 出网 → 失败计数 / 冷却降级。
 * 返回的 `state` 是**新对象**；调用方每步用返回值覆盖自己的状态即可。
 */
export const decideLlmForce = async (input: {
  observation: GymObservation
  forceLimit: number
  step: number
  maxSteps: number
  lastStep: { reward: number; terminated: boolean; truncated: boolean } | null
  config: LlmPolicyConfig
  state: LlmPolicyState
}): Promise<LlmForceDecision> => {
  const { observation, forceLimit, step, maxSteps, lastStep, config, state } = input
  const interval = clampInterval(config.decisionInterval)

  // 已经降级：余下每一步都用 proportional，不再碰 LLM
  if (state.degradedAtStep !== null) {
    return {
      action: fallbackForce(observation, forceLimit),
      usedLlm: false,
      fallback: true,
      state: {
        ...state,
        lastDecisionStep: step,
        fallbackSteps: state.fallbackSteps + 1,
      },
    }
  }

  // 非决策步：复用上一次成功决策的力；还没有动作可复用时用 proportional 顶上
  if (!shouldDecideWithLlm(step, interval, state)) {
    if (state.lastAction) {
      return {
        action: state.lastAction,
        usedLlm: false,
        fallback: false,
        state,
        // 沿用的是上一次模型出的力：写得出是哪个模型出的
        ...(state.lastProvider ? { provider: state.lastProvider } : {}),
        ...(state.lastModel ? { model: state.lastModel } : {}),
      }
    }
    return {
      action: fallbackForce(observation, forceLimit),
      usedLlm: false,
      fallback: true,
      state: { ...state, fallbackSteps: state.fallbackSteps + 1 },
    }
  }

  const budget = Math.min(
    Number.isFinite(config.maxCallsPerRun) && config.maxCallsPerRun > 0
      ? Math.floor(config.maxCallsPerRun)
      : LLM_POLICY_DEFAULT_MAX_CALLS,
    llmCallBudget(maxSteps, interval),
  )

  if (state.llmCalls >= budget) {
    return {
      action: fallbackForce(observation, forceLimit),
      usedLlm: false,
      fallback: true,
      state: degradedState(state, step, { budgetExhausted: true }),
    }
  }

  let proposal: Awaited<ReturnType<typeof proposeForceAction>>
  try {
    const snapshot = buildGymDecisionSnapshot({ observation, lastStep, forceLimit })
    proposal = await proposeForceAction(snapshot, {
      invoke: config.invoke,
      ...(config.provider ? { provider: config.provider } : {}),
      ...(config.model ? { model: config.model } : {}),
      ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    })
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : 'LLM 调用异常'
    proposal = { ok: false, error: message, raw: '' }
  }

  if (!proposal.ok) {
    const consecutiveFailures = state.consecutiveFailures + 1
    // 冷却期属于「现在就没法问」，立刻降级；其余按连续失败计数
    const cooldown = proposal.error.includes('冷却')
    // 冷却拦截没有真的出网，不占调用预算；真实失败尝试要计入额度/成本
    const callIncrement = cooldown ? 0 : 1
    if (cooldown || consecutiveFailures >= LLM_POLICY_MAX_FAILURES) {
      return {
        action: fallbackForce(observation, forceLimit),
        usedLlm: false,
        fallback: true,
        state: degradedState(state, step, {
          consecutiveFailures,
          llmCalls: state.llmCalls + callIncrement,
        }),
        // 问是问过了：失败的几次尝试也留得下调用记录行号
        ...(proposal.auditIds ? { auditIds: proposal.auditIds } : {}),
      }
    }
    // 沿用的是上一次模型出的力，就写那一次的模型；换规则顶上则没有模型可写
    const lastAction = state.lastAction
    return {
      action: lastAction ?? fallbackForce(observation, forceLimit),
      usedLlm: false,
      fallback: true,
      state: {
        ...state,
        consecutiveFailures,
        lastDecisionStep: step,
        fallbackSteps: state.fallbackSteps + 1,
        llmCalls: state.llmCalls + callIncrement,
      },
      ...(lastAction && state.lastProvider ? { provider: state.lastProvider } : {}),
      ...(lastAction && state.lastModel ? { model: state.lastModel } : {}),
      ...(proposal.auditIds ? { auditIds: proposal.auditIds } : {}),
    }
  }

  const usage = proposal.usage
  const provider = proposal.source.provider
  const model = proposal.source.model
  return {
    action: proposal.action,
    usedLlm: true,
    fallback: false,
    state: {
      ...state,
      lastAction: proposal.action,
      lastDecisionStep: step,
      lastProvider: provider ?? null,
      lastModel: model ?? null,
      llmCalls: state.llmCalls + 1,
      promptTokens: state.promptTokens + (usage?.promptTokens ?? 0),
      completionTokens: state.completionTokens + (usage?.completionTokens ?? 0),
      clampedActions: state.clampedActions + (proposal.clamped ? 1 : 0),
      consecutiveFailures: 0,
    },
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    clamped: proposal.clamped,
    ...(proposal.original ? { original: proposal.original } : {}),
    ...(usage?.promptTokens !== undefined ? { promptTokens: usage.promptTokens } : {}),
    ...(usage?.completionTokens !== undefined
      ? { completionTokens: usage.completionTokens }
      : {}),
    raw: proposal.raw,
    ...(proposal.promptVersion ? { promptVersion: proposal.promptVersion } : {}),
    ...(proposal.auditIds ? { auditIds: proposal.auditIds } : {}),
  }
}
