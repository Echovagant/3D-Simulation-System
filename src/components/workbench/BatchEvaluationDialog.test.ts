// @vitest-environment jsdom
/**
 * 批量评测弹窗的冒烟网。
 *
 * 盯用户能看见的状态：空套件提示、离线时禁用运行、在线且有套件时按钮可用、
 * 任务编辑区能开关。评测执行细节由 evaluate.test.ts 锁住，这里不跑网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import BatchEvaluationDialog from './BatchEvaluationDialog.vue'
import { useGymEvaluationStore } from '@/stores/gymEvaluationStore'
import { useLlmStore } from '@/stores/llmStore'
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
  const hostedFetch = (keys: Array<{ providerId: string; configured: boolean }>) =>
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path === '/api/gym/sessions') return jsonResponse([])
      if (path === '/api/llm/keys') return jsonResponse(keys)
      return jsonResponse({ error: { code: 'http_error', message: `意外路径 ${path}` } }, 500)
    })

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('直连模式：LLM 策略复选框禁用并提示先托管 Key', async () => {
    vi.stubGlobal('fetch', hostedFetch([]))
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const checkbox = wrapper.find('[data-test="llm-policy"]')
    expect(checkbox.exists()).toBe(true)
    expect(checkbox.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('先在后端托管 Key')

    wrapper.unmount()
  })

  it('托管模式且预算超 240：开始按钮禁用并给出预算错误', async () => {
    vi.stubGlobal('fetch', hostedFetch([{ providerId: 'minimax', configured: true }]))
    const pinia = createPinia()
    setActivePinia(pinia)
    const llmStore = useLlmStore()
    await llmStore.setHostingMode('hosted')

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

  it('运行中显示取消按钮，点击后进入「取消中…」', async () => {
    vi.stubGlobal('fetch', hostedFetch([]))
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    evaluation.running = true
    evaluation.progress = { completed: 0, total: 2, currentTaskName: '任务 1', currentPolicyId: 'constant' }

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const cancel = wrapper.find('[data-test="cancel-btn"]')
    expect(cancel.exists()).toBe(true)
    expect(cancel.text()).toBe('取消')
    await cancel.trigger('click')

    expect(wrapper.find('[data-test="cancel-btn"]').text()).toBe('取消中…')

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
