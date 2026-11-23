// @vitest-environment jsdom
/**
 * 批量评测弹窗的冒烟网。
 *
 * 盯用户能看见的状态：空套件提示、离线时禁用运行、在线且有套件时按钮可用、
 * 任务编辑区能开关，以及后端任务模式的「提交 → 轮询 → 取结果 / 取消」。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import BatchEvaluationDialog from './BatchEvaluationDialog.vue'
import { useGymEvaluationStore } from '@/stores/gymEvaluationStore'
import { summarizeGymEvalResults } from '@/services/gym/evaluate'
import type { GymEvalRunResult } from '@/stores/gymEvaluationStore'

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const installOnlineFetch = (): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname
    if (path === '/api/gym/sessions') return jsonResponse([])
    return jsonResponse(
      { error: { code: 'http_error', message: `意外路径 ${path}`, detail: null } },
      500,
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const seedSuite = (pinia: Pinia) => {
  setActivePinia(pinia)
  return useGymEvaluationStore().createSuite({
    name: '冒烟套件',
    tasks: [
      {
        name: '任务 1',
        scene: { objects: [{ uuid: 'agent-1', type: 'cube' }] },
        target: { x: 3, z: 0 },
        maxSteps: 120,
      },
    ],
  })
}

const mountDialog = (pinia: Pinia) =>
  mount(BatchEvaluationDialog, {
    global: { plugins: [pinia] },
  })

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('BatchEvaluationDialog', () => {
  it('没有套件：显示空态，不渲染运行按钮', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    setActivePinia(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    expect(wrapper.find('[aria-label="批量评测"]').exists()).toBe(true)
    expect(wrapper.find('.bev-run-btn').exists()).toBe(false)
    expect(wrapper.text()).toContain('左侧选一套套件')
    // 没有当前会话场景：新建套件按钮禁用
    expect(wrapper.find('.bev-new-suite-btn').attributes('disabled')).toBeDefined()

    wrapper.unmount()
  })

  it('后端在线且有套件：运行按钮可用，运行次数按任务 × 策略算', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const runButton = wrapper.find('.bev-run-btn')
    expect(runButton.exists()).toBe(true)
    expect(runButton.attributes('disabled')).toBeUndefined()
    // 1 个任务 × 默认勾选 2 个策略
    expect(wrapper.text()).toContain('2 次运行')
    expect(wrapper.text()).toContain('任务 1')

    wrapper.unmount()
  })

  it('后端不在：给出可读提示并禁用运行', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    expect(wrapper.text()).toContain('后端不在')
    expect(wrapper.find('.bev-run-btn').attributes('disabled')).toBeDefined()

    wrapper.unmount()
  })

  it('任务编辑区可以打开与取消', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const editButton = wrapper
      .findAll('.bev-task-actions .bev-mini-btn')
      .find((button) => button.text() === '编辑')
    expect(editButton).toBeDefined()
    await editButton!.trigger('click')

    expect(wrapper.find('.bev-task-editor').exists()).toBe(true)

    const cancelButton = wrapper
      .findAll('.bev-task-editor .bev-mini-btn')
      .find((button) => button.text() === '取消')
    expect(cancelButton).toBeDefined()
    await cancelButton!.trigger('click')

    expect(wrapper.find('.bev-task-editor').exists()).toBe(false)

    wrapper.unmount()
  })

  it('有结果：渲染策略对比指标、Δ 与逐任务矩阵', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    const results: GymEvalRunResult[] = [
      {
        taskId: 'task-1',
        taskName: '任务 1',
        policyId: 'constant',
        success: true,
        steps: 12,
        totalReward: 2,
        wallClockMs: 100,
        finalDistance: 0.3,
        error: null,
      },
      {
        taskId: 'task-1',
        taskName: '任务 1',
        policyId: 'proportional',
        success: true,
        steps: 8,
        totalReward: 3,
        wallClockMs: 90,
        finalDistance: 0.2,
        error: null,
      },
    ]
    evaluation.lastResults = results
    evaluation.lastSummary = summarizeGymEvalResults(results, ['constant', 'proportional'])

    const wrapper = mountDialog(pinia)
    await flushPromises()

    expect(wrapper.text()).toContain('策略对比')
    expect(wrapper.text()).toContain('平均最终距离')
    expect(wrapper.text()).toContain('Δ')
    expect(wrapper.text()).toContain('逐任务对比')
    // 比例控制相对恒定推到基准的 Δ：步数 -4、成功率 ±0%
    expect(wrapper.text()).toContain('-4')
    expect(wrapper.find('.bev-matrix-table').exists()).toBe(true)
    // rule-only 结果不渲染 LLM 指标行
    expect(wrapper.text()).not.toContain('LLM 调用数')
    expect(wrapper.text()).not.toContain('回落率')

    wrapper.unmount()
  })
})

describe('BatchEvaluationDialog · LLM 策略与并发', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const hostedFetch = (keys: Array<{ providerId: string; configured: boolean }>) =>
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path === '/api/gym/sessions') return jsonResponse([])
      if (path === '/api/llm/keys') return jsonResponse(keys)
      return jsonResponse({ error: { code: 'http_error', message: `意外路径 ${path}` } }, 500)
    })

  it('后端没有托管 Key：LLM 策略复选框禁用并提示先托管 Key', async () => {
    vi.stubGlobal('fetch', hostedFetch([]))
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const checkbox = wrapper.find('[data-test="llm-policy"]')
    expect(checkbox.exists()).toBe(true)
    expect(checkbox.attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-test="llm-unavailable"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('先在后端托管 Key')

    wrapper.unmount()
  })

  it('后端有托管 Key 且预算超 240：开始按钮禁用并给出预算错误', async () => {
    vi.stubGlobal('fetch', hostedFetch([{ providerId: 'minimax', configured: true }]))
    const pinia = createPinia()
    setActivePinia(pinia)

    // 5 个任务 × maxSteps 300 ÷ N=5 = 300 次调用，超过整批 240 硬上限
    const tasks = Array.from({ length: 5 }, (_, index) => ({
      name: `任务 ${index + 1}`,
      scene: { objects: [{ uuid: 'agent-1', type: 'cube' }] },
      target: { x: 3, z: 0 },
      maxSteps: 300,
    }))
    useGymEvaluationStore().createSuite({ name: '超预算套件', tasks })

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const checkbox = wrapper.find('[data-test="llm-policy"]')
    expect(checkbox.attributes('disabled')).toBeUndefined()
    await checkbox.setValue(true)
    await flushPromises()

    expect(wrapper.find('[data-test="llm-budget"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('300 次')
    expect(wrapper.find('[data-test="budget-error"]').exists()).toBe(true)
    expect(wrapper.find('.bev-run-btn').attributes('disabled')).toBeDefined()

    wrapper.unmount()
  })

  it('开跑前会话数 ≥24：拒绝启动并给出可读提示', async () => {
    const sessions = Array.from({ length: 24 }, (_, index) => ({
      sessionId: `sess-${index}`,
      agentUuid: 'agent-1',
      step: 0,
      maxSteps: 100,
      terminated: false,
      truncated: false,
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), 'http://localhost').pathname
        if (path === '/api/gym/sessions') return jsonResponse(sessions)
        return jsonResponse({}, 500)
      }),
    )
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    await wrapper.find('.bev-run-btn').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('24 个 Gym 会话')
    expect(useGymEvaluationStore().running).toBe(false)

    wrapper.unmount()
  })
})

describe('BatchEvaluationDialog · 后端任务模式', () => {
  const runs: GymEvalRunResult[] = [
    {
      taskId: 'task-1',
      taskName: '任务 1',
      policyId: 'constant',
      success: true,
      steps: 12,
      totalReward: 2,
      wallClockMs: 100,
      finalDistance: 0.3,
      error: null,
    },
    {
      taskId: 'task-1',
      taskName: '任务 1',
      policyId: 'proportional',
      success: false,
      steps: 20,
      totalReward: 1,
      wallClockMs: 110,
      finalDistance: 0.8,
      error: null,
    },
  ]

  interface JobFetchOptions {
    keys?: Array<{ providerId: string; configured: boolean }>
    statuses?: Array<'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'>
    runs?: GymEvalRunResult[]
    failCreateStatus?: number
  }

  /** 后端任务接口的可脚本化 mock：状态按调用顺序依次返回，最后一个状态会一直重复 */
  const installJobFetch = (options: JobFetchOptions = {}) => {
    const statuses = options.statuses ?? ['running', 'succeeded']
    let statusIndex = 0
    const calls: Array<{ path: string; method: string; body: Record<string, unknown> | null }> =
      []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      calls.push({
        path,
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      })

      if (path === '/api/gym/sessions' && method === 'GET') return jsonResponse([])
      if (path === '/api/llm/keys') {
        return jsonResponse(options.keys ?? [{ providerId: 'minimax', configured: true }])
      }
      if (path === '/api/gym/evaluations' && method === 'POST') {
        if (options.failCreateStatus) {
          return jsonResponse(
            { error: { code: 'not_found', message: '未找到', detail: null } },
            options.failCreateStatus,
          )
        }
        return jsonResponse({ jobId: 'job-1' }, 202)
      }
      if (path === '/api/gym/evaluations/job-1/cancel' && method === 'POST') {
        return jsonResponse({ jobId: 'job-1', status: 'canceled' }, 202)
      }
      if (path === '/api/gym/evaluations/job-1/results') {
        return jsonResponse({ runs: options.runs ?? [], summary: {} })
      }
      if (path === '/api/gym/evaluations/job-1' && method === 'GET') {
        const status = statuses[Math.min(statusIndex, statuses.length - 1)]
        statusIndex += 1
        return jsonResponse({
          jobId: 'job-1',
          status,
          total: 2,
          done: status === 'running' ? 0 : 2,
          ...(status === 'failed' ? { error: '后端执行失败' } : {}),
        })
      }
      return jsonResponse({ error: { code: 'http_error', message: `意外路径 ${path}` } }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    return calls
  }

  /** 假定时器下推进微任务：连续让出若干轮，避免一次 await 不够 */
  const drainMicrotasks = async (): Promise<void> => {
    for (let index = 0; index < 6; index += 1) await vi.advanceTimersByTimeAsync(0)
  }

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('提交任务 → 轮询 running → succeeded → 渲染结果', async () => {
    vi.useFakeTimers()
    const calls = installJobFetch({ statuses: ['running', 'succeeded'], runs })
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await drainMicrotasks()

    await wrapper.find('.bev-run-btn').trigger('click')
    await drainMicrotasks()

    // 提交体：套件 / 策略 / 并发原样送出，未选 LLM 时不带 llm 字段
    const created = calls.find((call) => call.path === '/api/gym/evaluations')
    expect(created).toBeDefined()
    expect(created!.method).toBe('POST')
    expect(created!.body?.policies).toEqual(['constant', 'proportional'])
    expect(created!.body?.concurrency).toBe(2)
    expect(created!.body).not.toHaveProperty('llm')
    expect(created!.body?.suite).toMatchObject({ name: '冒烟套件' })

    // 第一次轮询：running
    expect(wrapper.text()).toContain('0 / 2')
    expect(wrapper.find('[data-test="background-hint"]').exists()).toBe(true)

    // 1 秒后第二次轮询：succeeded → 取结果 → 渲染
    await vi.advanceTimersByTimeAsync(1000)
    await drainMicrotasks()

    expect(calls.some((call) => call.path === '/api/gym/evaluations/job-1/results')).toBe(true)
    expect(useGymEvaluationStore().running).toBe(false)
    expect(wrapper.text()).toContain('策略对比')
    expect(wrapper.text()).toContain('任务 1')

    wrapper.unmount()
  })

  it('取消：调用 cancel 端点，轮询到 canceled 后取结果并保留取消行', async () => {
    vi.useFakeTimers()
    const calls = installJobFetch({
      statuses: ['running', 'canceled'],
      runs: [
        {
          taskId: 'task-1',
          taskName: '任务 1',
          policyId: 'constant',
          success: false,
          steps: 0,
          totalReward: 0,
          wallClockMs: 0,
          finalDistance: null,
          error: '已取消',
          canceled: true,
        },
      ],
    })
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await drainMicrotasks()

    await wrapper.find('.bev-run-btn').trigger('click')
    await drainMicrotasks()

    const cancel = wrapper.find('[data-test="cancel-btn"]')
    expect(cancel.exists()).toBe(true)
    await cancel.trigger('click')
    await drainMicrotasks()

    expect(wrapper.find('[data-test="cancel-btn"]').text()).toBe('取消中…')
    expect(calls.some((call) => call.path === '/api/gym/evaluations/job-1/cancel')).toBe(true)

    await vi.advanceTimersByTimeAsync(1000)
    await drainMicrotasks()

    expect(calls.some((call) => call.path === '/api/gym/evaluations/job-1/results')).toBe(true)
    expect(wrapper.find('[data-test="session-notice"]').text()).toContain('评测已取消')
    expect(wrapper.text()).toContain('已取消')
    expect(useGymEvaluationStore().running).toBe(false)

    wrapper.unmount()
  })

  it('任务接口 404：给出可读降级说明，不白屏', async () => {
    installJobFetch({ failCreateStatus: 404 })
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    await wrapper.find('.bev-run-btn').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('还没有批量评测任务接口')
    expect(useGymEvaluationStore().running).toBe(false)
    // 弹窗结构还在：不是白屏
    expect(wrapper.find('.bev-run-block').exists()).toBe(true)

    wrapper.unmount()
  })
})
