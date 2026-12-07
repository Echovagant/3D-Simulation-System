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
import WorkbenchTrail from './WorkbenchTrail.vue'
import { useGymEvaluationStore } from '@/stores/gymEvaluationStore'
import { useGymWorkbenchStore } from '@/stores/gymWorkbenchStore'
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

  it('有 LLM 结果：评分卡补上调用、token、回落率、被收窄与预算耗尽，并标出方向', async () => {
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
        policyId: 'llm',
        success: false,
        steps: 30,
        totalReward: 1,
        wallClockMs: 900,
        finalDistance: 1.2,
        error: null,
        llmCalls: 6,
        promptTokens: 3000,
        completionTokens: 420,
        fallbackSteps: 3,
        fallbackRate: 0.1,
        clampedActions: 2,
        budgetExhausted: true,
      },
    ]
    evaluation.lastResults = results
    evaluation.lastSummary = summarizeGymEvalResults(results, ['constant', 'llm'])

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const cards = wrapper.findAll('.bev-card').map((card) => card.text().replace(/\s+/g, ' ').trim())
    expect(cards.some((text) => text.startsWith('LLM 调用（每次运行）'))).toBe(true)
    expect(cards.some((text) => text.startsWith('token（每次运行）'))).toBe(true)
    expect(cards.some((text) => text.startsWith('回落率'))).toBe(true)
    expect(cards.some((text) => text.startsWith('被收窄的动作') && text.endsWith('2'))).toBe(true)
    // 预算耗尽：1 次，分母是 LLM 运行数
    expect(cards.some((text) => text.startsWith('预算耗尽') && text.includes('1') && text.includes('/ 1 次'))).toBe(true)
    // 每个有方向的指标都标了「越高 / 越低越好」
    expect(wrapper.text()).toContain('越高越好')
    expect(wrapper.text()).toContain('越低越好')

    // 对比表多出「被收窄动作」「预算耗尽」两行；明细行带上 LLM 一栏
    expect(wrapper.text()).toContain('被收窄动作')
    const llmCells = wrapper.findAll('.bev-llm-cell').map((cell) => cell.text())
    expect(llmCells).toHaveLength(2)
    expect(llmCells[0]).toBe('—')
    expect(llmCells[1]).toContain('6 次')
    expect(llmCells[1]).toContain('3420 token')
    expect(llmCells[1]).toContain('回落 10.0%')
    expect(llmCells[1]).toContain('收窄 2')
    expect(llmCells[1]).toContain('预算耗尽')

    wrapper.unmount()
  })

  it('提交前自检：Key 被口令锁住、额度用完，都在 LLM 策略旁写明原因', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path === '/api/gym/sessions') return jsonResponse([])
      if (path === '/api/llm/keys') {
        return jsonResponse([
          { providerId: 'minimax', configured: true, workerLocked: true },
          { providerId: 'deepseek', configured: false, workerLocked: false },
        ])
      }
      if (path === '/api/llm/quota') {
        return jsonResponse({ limit: 20, used: 20, remaining: 0, resetAt: '2026-12-08T00:00:00Z' })
      }
      return jsonResponse(
        { error: { code: 'http_error', message: `意外路径 ${path}`, detail: null } },
        500,
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    seedSuite(pinia)

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const warnings = wrapper
      .findAll('[data-test="llm-precheck-warning"]')
      .map((item) => item.text())
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toContain('口令加密')
    expect(warnings[0]).toContain('BACKEND_LLM_KEY_MASTER_KEY')
    expect(warnings[1]).toContain('额度已用完')
    // 配了 Key：LLM 策略可勾，但原因写在旁边，不是跑完才发现全回落
    expect(wrapper.find('[data-test="llm-unavailable"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('LLM 结果带回落原因：按次数写成「厂商拒绝 ×5 · 已降级 ×3」', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    evaluation.lastResults = [
      {
        taskId: 'task-1',
        taskName: '任务 1',
        policyId: 'llm',
        success: false,
        steps: 8,
        totalReward: 0,
        wallClockMs: 100,
        finalDistance: 1.2,
        error: null,
        llmCalls: 2,
        fallbackSteps: 8,
        fallbackRate: 1,
        fallbackReasons: { degraded: 3, upstream_rejected: 5 },
      },
    ]
    evaluation.lastSummary = summarizeGymEvalResults(evaluation.lastResults, ['llm'])

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const reasons = wrapper.find('[data-test="fallback-reasons"]')
    expect(reasons.exists()).toBe(true)
    expect(reasons.text()).toBe('回落原因：厂商拒绝 ×5 · 已降级 ×3')
    wrapper.unmount()
  })

  it('停损可配置：编辑器里设目标半径与无进展停止，结果里显示提前停', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    evaluation.lastResults = [
      {
        taskId: 'task-1',
        taskName: '任务 1',
        policyId: 'constant',
        success: false,
        steps: 2,
        totalReward: 0,
        wallClockMs: 10,
        finalDistance: 4.9,
        error: null,
        stopReason: 'stall',
      },
    ]
    evaluation.lastSummary = summarizeGymEvalResults(evaluation.lastResults, ['constant'])

    const wrapper = mountDialog(pinia)
    await flushPromises()

    expect(wrapper.find('[data-test="stop-reason"]').text()).toBe('提前停：连续无进展')

    // 编辑器里配停损：目标半径 2.5 m、连续 4 步无进展就停
    await wrapper.find('.bev-task-actions .bev-mini-btn').trigger('click')
    await wrapper.find('[data-test="goal-radius"]').setValue(2.5)
    await wrapper.find('[data-test="stall-limit"]').setValue(4)
    await wrapper.find('.bev-task-editor .bev-primary-btn').trigger('click')

    const task = evaluation.currentSuite?.tasks[0]
    expect(task?.goalRadius).toBe(2.5)
    expect(task?.stallLimit).toBe(4)
    wrapper.unmount()
  })

  it('提交评测时带上停损配置（goalRadius / stallLimit）', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      if (path === '/api/gym/sessions') return jsonResponse([])
      if (path === '/api/gym/evaluations' && method === 'POST') {
        return jsonResponse({ jobId: 'job-1' }, 201)
      }
      if (path === '/api/gym/evaluations/job-1') {
        return jsonResponse({
          jobId: 'job-1',
          status: 'succeeded',
          total: 1,
          done: 1,
          error: null,
          label: null,
          createdAt: '2026-12-07T00:00:00Z',
        })
      }
      if (path === '/api/gym/evaluations/job-1/results') {
        return jsonResponse({
          runs: [],
          summary: { totalRuns: 0, succeededRuns: 0, successRate: 0, policies: [] },
        })
      }
      return jsonResponse(
        { error: { code: 'http_error', message: `意外路径 ${path}`, detail: null } },
        500,
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    const suite = evaluation.currentSuite!
    evaluation.updateTask(suite.id, { ...suite.tasks[0], goalRadius: 2.5, stallLimit: 4 })

    const wrapper = mountDialog(pinia)
    await flushPromises()
    await wrapper.find('.bev-run-btn').trigger('click')
    await flushPromises()

    const submit = fetchMock.mock.calls.find(
      ([input, init]) =>
        String(input).includes('/api/gym/evaluations') && init?.method === 'POST',
    )
    const body = JSON.parse(String(submit?.[1]?.body)) as {
      suite: { tasks: Array<{ goalRadius?: number; stallLimit?: number }> }
    }
    expect(body.suite.tasks[0].goalRadius).toBe(2.5)
    expect(body.suite.tasks[0].stallLimit).toBe(4)
    wrapper.unmount()
  })

  it('在视口里回放：选中这次 run 的会话并关掉弹窗（会话销毁也能画）', async () => {
    installOnlineFetch()
    const pinia = createPinia()
    seedSuite(pinia)
    const evaluation = useGymEvaluationStore()
    evaluation.lastResults = [
      {
        taskId: 'task-1',
        taskName: '任务 1',
        policyId: 'constant',
        success: true,
        steps: 2,
        totalReward: 0,
        wallClockMs: 10,
        finalDistance: 0.1,
        error: null,
        sessionId: 'sess-run-1',
      },
    ]
    evaluation.lastSummary = summarizeGymEvalResults(evaluation.lastResults, ['constant'])

    const wrapper = mountDialog(pinia)
    await flushPromises()

    await wrapper.find('.bev-trail-cell .bev-mini-btn').trigger('click')
    await flushPromises()
    const button = wrapper.find('[data-test="replay-in-viewport"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')

    const workbench = useGymWorkbenchStore()
    expect(workbench.currentSessionId).toBe('sess-run-1')
    expect(wrapper.emitted('close')).toHaveLength(1)
    workbench.dispose()
    wrapper.unmount()
  })

  it('结果行可以回看逐步轨迹：凭 sessionId 拉审计行，轨迹嵌在这一行下面；展开哪一步才取那一步的快照', async () => {
    const trailRow = (id: number, overrides: Record<string, unknown>) => ({
      id,
      ts: '2026-12-06T10:00:00',
      ownerToken: 'owner',
      sessionId: 'sess-run-1',
      agentUuid: 'agent-1',
      roundIndex: 0,
      stepIndex: id - 1,
      forceX: 5,
      forceZ: 0,
      forceLimit: 30,
      applied: true,
      errorCode: null,
      distance: 4,
      reward: 0.1,
      terminated: false,
      truncated: false,
      latencyMs: 8,
      // 列表口径：不带快照
      agentPosition: { x: id * 0.5, y: 0.5, z: 0 },
      hasSnapshot: true,
      ...overrides,
    })
    const rows = [
      trailRow(1, {}),
      trailRow(2, {
        applied: false,
        forceX: 999,
        errorCode: 'gym_force_out_of_range',
        distance: null,
        reward: null,
      }),
      trailRow(3, { distance: 0.4, terminated: true }),
    ]
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/api/gym/sessions') return jsonResponse([])
      if (url.pathname === '/api/gym/sessions/sess-run-1/logs') {
        // 会话跑完已销毁，审计行还在：先取最新的一页（后端单次上限 1000 行）
        expect(url.searchParams.get('limit')).toBe('1000')
        return jsonResponse({ items: rows, total: 3, hasOlder: false, hasNewer: false })
      }
      // 单行接口：带这一步之后的快照
      if (url.pathname === '/api/gym/sessions/sess-run-1/logs/1') {
        return jsonResponse({
          ...trailRow(1, {}),
          snapshot: {
            agent: {
              uuid: 'agent-1',
              position: { x: 0.5, y: 0.5, z: 0 },
              velocity: { x: 1, y: 0, z: 0 },
            },
            objects: [],
            target: { x: 5, z: 0 },
            step: 1,
            maxSteps: 300,
            distance: 4,
          },
        })
      }
      return jsonResponse(
        { error: { code: 'http_error', message: `意外路径 ${url.pathname}`, detail: null } },
        500,
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const suite = seedSuite(pinia)
    if (!suite) throw new Error('套件没建出来')
    const evaluation = useGymEvaluationStore()
    const base = {
      taskId: 'task-1',
      taskName: '任务 1',
      success: true,
      wallClockMs: 100,
      finalDistance: 0.4,
      error: null,
    }
    // 旧结果没有会话 id（constant），新结果有（proportional）
    const results: GymEvalRunResult[] = [
      { ...base, policyId: 'constant', steps: 3, totalReward: 1 },
      { ...base, policyId: 'proportional', steps: 3, totalReward: 1, sessionId: 'sess-run-1' },
    ]
    // 走真实的落档路径：结果要经过 store 的清洗，会话 id 不能在这里被丢掉
    evaluation.finishRun({
      suite,
      policies: ['constant', 'proportional'],
      results,
      wallClockMs: 100,
    })

    const wrapper = mountDialog(pinia)
    await flushPromises()

    const buttons = wrapper.findAll('.bev-trail-cell button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].text()).toBe('看轨迹')

    await buttons[0].trigger('click')
    await flushPromises()

    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes('/api/gym/sessions/sess-run-1/logs')),
    ).toBe(true)
    const trail = wrapper.findComponent(WorkbenchTrail)
    expect(trail.exists()).toBe(true)
    expect(trail.findAll('.wb-log-row')).toHaveLength(3)
    // 一次 run 是已跑完的整局：按时间先后从上往下读，和曲线的横轴一个方向
    const steps = trail.findAll('.wb-log-row').map((row) => row.text())
    expect(steps[0]).toContain('R0·S0')
    expect(steps[1]).toContain('被拒')
    expect(steps[2]).toContain('R0·S2')
    expect(steps[2]).toContain('终局')
    // 三行都取齐了：不出「加载更早」
    expect(trail.find('.wb-load-older').exists()).toBe(false)

    // 评测结果里没有视口：选中一行时，这一步的详情内嵌在这一行下面；
    // 列表不带快照，展开哪一行才按行号取哪一步的
    expect(wrapper.find('.bev-trail-panel .wb-log-detail').exists()).toBe(false)
    expect(fetchMock.mock.calls.some(([input]) => /\/logs\/\d+$/.test(String(input)))).toBe(false)
    await trail.findAll('.wb-log-row')[0].trigger('click')
    await flushPromises()
    const inline = wrapper.find('.bev-trail-panel .wb-log-detail')
    expect(inline.exists()).toBe(true)
    expect(inline.text()).toContain('这一步之后')
    expect(inline.text()).toContain('(0.5, 0.5, 0) m')
    expect(inline.text()).toContain('动作来源')
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/logs/1'))).toBe(true)
    expect(buttons[0].text()).toBe('收起轨迹')

    // 再点一次收起
    await buttons[0].trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(WorkbenchTrail).exists()).toBe(false)

    wrapper.unmount()
  })

  it('一次运行超过一页：先给最新的 1000 行，表格末尾出「加载更早」，点了接上来', async () => {
    const rowOf = (id: number) => ({
      id,
      ts: '2026-12-06T10:00:00',
      ownerToken: 'owner',
      sessionId: 'sess-run-1',
      agentUuid: 'agent-1',
      roundIndex: 0,
      stepIndex: id - 1,
      forceX: 5,
      forceZ: 0,
      forceLimit: 30,
      applied: true,
      errorCode: null,
      distance: 4,
      reward: 0.1,
      terminated: false,
      truncated: false,
      latencyMs: 8,
      agentPosition: null,
      hasSnapshot: false,
    })
    // 后端一共 8 行；第一页给了最新的 3 行（行号 6–8），更早的 5 行等「加载更早」
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname === '/api/gym/sessions') return jsonResponse([])
      if (url.searchParams.has('beforeId')) {
        expect(url.searchParams.get('beforeId')).toBe('6')
        return jsonResponse({
          items: [1, 2, 3, 4, 5].map(rowOf),
          total: 8,
          hasOlder: false,
          hasNewer: false,
        })
      }
      return jsonResponse({
        items: [6, 7, 8].map(rowOf),
        total: 8,
        hasOlder: true,
        hasNewer: false,
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const pinia = createPinia()
    const suite = seedSuite(pinia)
    if (!suite) throw new Error('套件没建出来')
    useGymEvaluationStore().finishRun({
      suite,
      policies: ['proportional'],
      results: [
        {
          taskId: 'task-1',
          taskName: '任务 1',
          policyId: 'proportional',
          success: true,
          steps: 8,
          totalReward: 1,
          sessionId: 'sess-run-1',
          wallClockMs: 100,
          finalDistance: 0.4,
          error: null,
        },
      ],
      wallClockMs: 100,
    })

    const wrapper = mountDialog(pinia)
    await flushPromises()
    await wrapper.find('.bev-trail-cell button').trigger('click')
    await flushPromises()

    const trail = wrapper.findComponent(WorkbenchTrail)
    expect(trail.findAll('.wb-log-row')).toHaveLength(3)
    expect(trail.find('[data-testid="wb-trail-note"]').text()).toBe(
      '共 8 条，先显示最近的 3 条；曲线从 R0·S5 画起',
    )

    await trail.find('.wb-load-older').trigger('click')
    await flushPromises()

    expect(trail.findAll('.wb-log-row')).toHaveLength(8)
    expect(trail.find('.wb-load-older').exists()).toBe(false)
    expect(trail.find('[data-testid="wb-trail-note"]').exists()).toBe(false)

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
