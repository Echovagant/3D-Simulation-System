/**
 * Agent 评测台 · 批量评测任务（后端）客户端。
 *
 * 批量评测不再由浏览器逐任务建会话推进，而是把整套任务提交给后端，
 * 后端在服务进程里跑完；前端只负责「提交 → 轮询状态 → 取结果 / 取消」。
 * 关掉页面任务照常继续，重新打开时状态仍在后端。
 *
 * 契约（与并行实现的后端约定）：
 * - `POST /api/gym/evaluations` → 202 `{ jobId }`
 * - `GET /api/gym/evaluations/{jobId}` → 状态与进度
 * - `GET /api/gym/evaluations/{jobId}/results` → `{ runs, summary }`
 * - `POST /api/gym/evaluations/{jobId}/cancel` → 202 `{ jobId, status }`
 *
 * 所有请求都带 `X-Owner-Token`（与 Gym 会话、LLM 托管同一套软身份约定）。
 */
import { apiRequest } from './client'
import type {
  GymEvalPolicyId,
  GymEvalRunResult,
  GymEvalSummary,
} from '@/stores/gymEvaluationStore'

/** 后端任务状态 */
export type GymEvaluationJobStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'

/** 一次批量评测任务的状态快照 */
export interface GymEvaluationJob {
  jobId: string
  status: GymEvaluationJobStatus
  /** 总作业数（任务 × 策略） */
  total: number
  /** 已完成作业数 */
  done: number
  /** 失败原因（status = failed 时才可能有） */
  error?: string
  /** 任务标签（通常是套件名，便于人工识别） */
  label?: string
  createdAt?: string
}

/** LLM 策略参数：决策间隔，可选指定厂商与模型（不指定则由后端自己挑） */
export interface GymEvaluationLlmOptions {
  decisionInterval: number
  providerId?: string
  model?: string
}

/** 提交任务时的套件形状（与前端套件一一对应，只带后端需要的字段） */
export interface GymEvaluationSuitePayload {
  id: string
  name: string
  tasks: Array<{
    id: string
    name: string
    scene: Record<string, unknown>
    target: { x: number; z: number }
    maxSteps: number
    params?: Record<string, unknown>
  }>
}

/** 提交批量评测任务的入参 */
export interface GymEvaluationCreateInput {
  label?: string
  suite: GymEvaluationSuitePayload
  policies: GymEvalPolicyId[]
  concurrency: number
  llm?: GymEvaluationLlmOptions
}

/** 任务结果 */
export interface GymEvaluationResults {
  runs: GymEvalRunResult[]
  summary: GymEvalSummary
}

/** 提交任务的回执 */
export interface GymEvaluationCreated {
  jobId: string
}

/** 取消任务的回执 */
export interface GymEvaluationCancelReceipt {
  jobId: string
  status: GymEvaluationJobStatus
}

const basePath = '/api/gym/evaluations'

/** jobId 要编码，避免特殊字符把路径拆坏 */
const jobPath = (jobId: string): string => `${basePath}/${encodeURIComponent(jobId)}`

/** 所有端点都要带的软身份头 */
const ownerHeaders = (ownerToken: string): Record<string, string> => ({
  'X-Owner-Token': ownerToken,
})

/** 提交一次批量评测任务；后端回 202 与 jobId */
export const createGymEvaluation = (
  ownerToken: string,
  input: GymEvaluationCreateInput,
): Promise<GymEvaluationCreated> =>
  apiRequest<GymEvaluationCreated>(basePath, {
    method: 'POST',
    headers: ownerHeaders(ownerToken),
    body: JSON.stringify({
      ...(input.label ? { label: input.label } : {}),
      suite: input.suite,
      policies: input.policies,
      concurrency: input.concurrency,
      ...(input.llm ? { llm: input.llm } : {}),
    }),
  })

/** 查任务状态（轮询用） */
export const getGymEvaluation = (
  ownerToken: string,
  jobId: string,
): Promise<GymEvaluationJob> =>
  apiRequest<GymEvaluationJob>(jobPath(jobId), {
    headers: ownerHeaders(ownerToken),
  })

/** 取已结束任务的结果（含取消行） */
export const getGymEvaluationResults = (
  ownerToken: string,
  jobId: string,
): Promise<GymEvaluationResults> =>
  apiRequest<GymEvaluationResults>(`${jobPath(jobId)}/results`, {
    headers: ownerHeaders(ownerToken),
  })

/** 请求取消任务（软取消，后端停止派发并把未开始的作业记为已取消） */
export const cancelGymEvaluation = (
  ownerToken: string,
  jobId: string,
): Promise<GymEvaluationCancelReceipt> =>
  apiRequest<GymEvaluationCancelReceipt>(`${jobPath(jobId)}/cancel`, {
    method: 'POST',
    headers: ownerHeaders(ownerToken),
  })
