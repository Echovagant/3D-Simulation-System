// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorkbenchAuditPanel from './WorkbenchAuditPanel.vue'
import { useGymWorkbenchStore } from '@/stores/gymWorkbenchStore'
import type { GymObservation, GymStepLogItem } from '@/services/api/gymWorkbench'

/**
 * 审计流面板：表格化后的读法。
 * - 最新在最上，数字对齐；结果与来源可以筛选，两个筛选能叠加；
 * - 点一行展开详情，被拒的行把错误码翻成白话；
 * - 距离曲线随已施加的步画出，被拒的步打红杠；
 * - 暂停刷新只是不再拉，轮询本身不停。
 */

const row = (id: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem => ({
  id,
  ts: '2026-11-23T10:00:00',
  ownerToken: 'owner',
  sessionId: 'sess-1',
  agentUuid: 'agent-1',
  roundIndex: 0,
  stepIndex: id - 1,
  forceX: 5,
  forceZ: 0,
  forceLimit: 30,
  applied: true,
  errorCode: null,
  distance: 3 - id * 0.5,
  reward: 0.01,
  terminated: false,
  truncated: false,
  latencyMs: 12,
  // 夹具默认是补留档之前写的旧行：没有来源，也没有快照
  source: null,
  sourceMeta: null,
  snapshot: null,
  ...overrides,
})

/** 五步：第 2 步被拒（越界力），最后一步终局 */
const LOGS: GymStepLogItem[] = [
  row(1, { forceX: 15 }),
  row(2, { distance: 2 }),
  row(3, {
    applied: false,
    forceX: 999,
    errorCode: 'gym_force_out_of_range',
    distance: null,
    reward: null,
  }),
  row(4, { distance: 1.5, reward: -0.2 }),
  row(5, { distance: 1.6, terminated: true }),
]

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const mountWithLogs = (logs: GymStepLogItem[] = LOGS) => {
  setActivePinia(createPinia())
  const store = useGymWorkbenchStore()
  store.currentSessionId = 'sess-1'
  store.logs = logs
  const wrapper = mount(WorkbenchAuditPanel)
  return { store, wrapper }
}

const rowTexts = (wrapper: ReturnType<typeof mount>) =>
  wrapper.findAll('.wb-log-row').map((item) => item.text().replace(/\s+/g, ' ').trim())

describe('WorkbenchAuditPanel', () => {
  beforeEach(() => {
    const fetchMock = vi.fn(async () => jsonResponse(LOGS))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('表格：列头齐全，最新在最上，数字两位小数，终局有标记', () => {
    const { wrapper } = mountWithLogs()

    expect(wrapper.findAll('th').map((item) => item.text())).toEqual([
      '步',
      '结果/来源',
      '力 (X, Z)',
      '距离 m',
      'reward',
    ])
    const texts = rowTexts(wrapper)
    expect(texts).toHaveLength(5)
    expect(texts[0]).toContain('R0·S4')
    expect(texts[0]).toContain('终局')
    // 第 2 步（下标 2）被拒：没有距离与 reward，如实写 —
    expect(texts[2]).toContain('R0·S2')
    expect(texts[2]).toContain('被拒')
    // 力不补零：999, 0 而不是 (999.00, 0.00)
    expect(texts[2]).toContain('999, 0')
    expect(texts[2]).toContain('——')
    expect(texts[4]).toContain('R0·S0')
    expect(texts[4]).toContain('15, 0')
    expect(wrapper.find('.wb-poll-line').text()).toContain('共 5 条')

    wrapper.unmount()
  })

  it('结果筛选：只看被拒 / 只看已施加；筛选后没有条目时说明原因', async () => {
    const { wrapper } = mountWithLogs()
    const status = wrapper.find('select[aria-label="结果过滤"]')

    await status.setValue('rejected')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('被拒')

    await status.setValue('applied')
    expect(rowTexts(wrapper)).toHaveLength(4)
    // 正常施加的只留一个点，不写「已施加」三个字
    expect(wrapper.findAll('.wb-dot.ok')).toHaveLength(3)
    expect(wrapper.findAll('.wb-dot.done')).toHaveLength(1)
    expect(wrapper.findAll('.wb-state-text').map((item) => item.text())).toEqual(['终局'])

    await status.setValue('ended')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('R0·S4')

    wrapper.unmount()

    const empty = mountWithLogs(LOGS.filter((item) => item.applied))
    await empty.wrapper.find('select[aria-label="结果过滤"]').setValue('rejected')
    expect(empty.wrapper.find('.wb-log-empty').text()).toBe('这个筛选下没有条目。')
    empty.wrapper.unmount()
  })

  it('点一行 = 选中那一步：一次只选一行，再点一次取消；表格里不内嵌详情', async () => {
    const { store, wrapper } = mountWithLogs()
    expect(wrapper.findAll('.wb-log-row.open')).toHaveLength(0)

    // 第 2 步（下标 2）被拒
    await wrapper.findAll('.wb-log-row')[2].trigger('click')
    expect(store.viewedStepId).toBe(3)
    expect(wrapper.findAll('.wb-log-row.open').map((item) => item.text())).toEqual([
      expect.stringContaining('R0·S2'),
    ])

    // 一次只选一行
    await wrapper.findAll('.wb-log-row')[0].trigger('click')
    expect(store.viewedStepId).toBe(5)
    expect(wrapper.findAll('.wb-log-row.open')).toHaveLength(1)
    // 再点一次取消选中，回到跟随最新
    await wrapper.findAll('.wb-log-row')[0].trigger('click')
    expect(store.viewedStepId).toBeNull()
    expect(wrapper.findAll('.wb-log-row.open')).toHaveLength(0)
    // 详情停靠在视口旁边（由页面负责），这张窄表里不内嵌展开
    expect(wrapper.find('.wb-log-detail').exists()).toBe(false)

    wrapper.unmount()
  })

  it('距离曲线：按已施加的步画折线，被拒的步打红杠；不足两点时给提示', () => {
    const { wrapper } = mountWithLogs()

    const line = wrapper.find('.wb-spark-line')
    expect(line.exists()).toBe(true)
    // 4 个已施加的步 → 4 个点
    expect(line.attributes('points')?.split(' ')).toHaveLength(4)
    expect(wrapper.findAll('.wb-spark-reject')).toHaveLength(1)
    // reward 柱：4 个已施加的步各一根；目标线压在纵轴最下端（0.5 m）
    expect(wrapper.findAll('.wb-reward-bar')).toHaveLength(4)
    expect(wrapper.find('.wb-spark-target').attributes('y1')).toBe('44')
    expect(wrapper.find('.wb-spark-axis').text()).toContain('2.50')
    expect(wrapper.find('.wb-spark-axis').text()).toContain('1.50')
    wrapper.unmount()

    const few = mountWithLogs(LOGS.slice(0, 1))
    expect(few.wrapper.find('.wb-spark-line').exists()).toBe(false)
    expect(few.wrapper.find('.wb-spark-empty').text()).toContain('发几个动作后')
    few.wrapper.unmount()
  })

  it('点图表跳到那一步：按横向位置找到最近的行并选中', async () => {
    const { store, wrapper } = mountWithLogs()
    const chart = wrapper.find('.wb-spark')
    chart.element.getBoundingClientRect = () =>
      ({ left: 100, top: 0, right: 400, bottom: 120, width: 300, height: 120 }) as DOMRect

    await chart.trigger('click', { clientX: 400 })
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S4')
    expect(store.viewedStepId).toBe(5)

    await chart.trigger('click', { clientX: 100 })
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S0')

    // 筛选状态下点到一个被筛掉的步：先恢复「全部结果」再选中
    await wrapper.find('select[aria-label="结果过滤"]').setValue('rejected')
    await chart.trigger('click', { clientX: 100 })
    expect((wrapper.find('select[aria-label="结果过滤"]').element as HTMLSelectElement).value).toBe('all')
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S0')

    wrapper.unmount()
  })

  it('暂停刷新：不再拉日志；恢复后拉一次最新', async () => {
    const { store, wrapper } = mountWithLogs()
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>
    const pauseButton = wrapper.findAll('button').find((button) => button.text().includes('暂停刷新'))!

    await pauseButton.trigger('click')
    expect(store.auditPaused).toBe(true)
    expect(wrapper.find('.wb-poll-line').text()).toContain('已暂停刷新')

    await wrapper.findAll('button').find((button) => button.text().includes('继续刷新'))!.trigger('click')
    await flushPromises()
    expect(store.auditPaused).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })

  /** 某一步之后球在 x 米处的快照（单智能体，目标在 (5, 0)） */
  const snapshotAt = (x: number): GymObservation => {
    const body = { uuid: 'agent-1', position: { x, y: 0.5, z: 0 }, velocity: { x: 1, y: 0, z: 0 } }
    return {
      agent: body,
      agents: [{ ...body, target: { x: 5, z: 0 }, distance: 5 - x, done: false }],
      objects: [body],
      target: { x: 5, z: 0 },
      step: 1,
      maxSteps: 300,
      distance: 5 - x,
    }
  }

  it('来源写在结果列：人工 / LLM / 规则 / 外部；旧行写未记录，被拒与终局仍写结果', () => {
    const { wrapper } = mountWithLogs([
      row(1, { source: 'manual' }),
      row(2, { source: 'llm', sourceMeta: { model: 'stub-model' } }),
      row(3, { source: 'rule', sourceMeta: { policyId: 'constant' } }),
      row(4, { source: 'client' }),
      row(5, { source: null }),
      row(6, { applied: false, source: 'manual', distance: null, reward: null }),
    ])

    expect(wrapper.findAll('.wb-source-text').map((item) => item.text())).toEqual([
      '未记录',
      '外部',
      '规则',
      'LLM',
      '人工',
    ])
    // 最新在最上：被拒的那一行照旧写「被拒」，不给它塞来源
    expect(rowTexts(wrapper)[0]).toContain('被拒')
    expect(rowTexts(wrapper)[0]).not.toContain('人工')

    wrapper.unmount()
  })

  it('点一行 = 回看那一步：视口切到那一步的快照，说清在第几步，能回到最新', async () => {
    const logs = [
      row(1, { source: 'manual', snapshot: snapshotAt(0.2) }),
      row(2, { source: 'manual', snapshot: snapshotAt(0.6) }),
      row(3, { source: 'manual', snapshot: snapshotAt(1.1) }),
    ]
    const { store, wrapper } = mountWithLogs(logs)
    const latest = snapshotAt(1.1)
    store.lastObservation = latest
    expect(store.viewportObservation).toStrictEqual(latest)
    expect(wrapper.find('[data-testid="wb-replay-line"]').exists()).toBe(false)

    // 点中间那一行（最新在最上 → 下标 1）
    await wrapper.findAll('.wb-log-row')[1].trigger('click')

    expect(store.viewedStepId).toBe(2)
    expect(store.viewportObservation).toStrictEqual(logs[1].snapshot)
    expect(store.viewportHud).toMatchObject({ stepIndex: 1, replaying: true, hasSnapshot: true })
    const line = wrapper.find('[data-testid="wb-replay-line"]').text()
    expect(line).toContain('回看 R0·S1')
    expect(line).toContain('之后又有 1 步')

    await wrapper.find('.wb-resume-btn').trigger('click')

    expect(store.viewedStepId).toBeNull()
    expect(store.viewportObservation).toStrictEqual(latest)
    expect(wrapper.find('[data-testid="wb-replay-line"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('来源筛选：只列这个会话里出现过的来源；与结果筛选可以叠加；换会话归零', async () => {
    const logs = [
      row(1, { source: 'manual' }),
      row(2, { source: 'llm', sourceMeta: { model: 'stub-model' } }),
      row(3, {
        applied: false,
        distance: null,
        reward: null,
        source: 'llm',
        sourceMeta: { model: 'stub-model' },
      }),
      row(4, { source: 'rule', sourceMeta: { policyId: 'constant' } }),
    ]
    const { store, wrapper } = mountWithLogs(logs)
    const source = wrapper.find('select[aria-label="来源过滤"]')
    const status = wrapper.find('select[aria-label="结果过滤"]')

    // 按固定次序列；这个会话里没有「外部」「未记录」，就不列
    expect(source.findAll('option').map((item) => item.text())).toEqual([
      '全部来源',
      '人工',
      'LLM',
      '规则',
    ])

    await source.setValue('llm')
    expect(rowTexts(wrapper)).toHaveLength(2)
    // 两步都是 LLM：正常施加的那步格子里写 LLM，被拒的那步写「被拒」
    expect(wrapper.findAll('.wb-source-text').map((item) => item.text())).toEqual(['LLM'])

    // 叠加：LLM 里被拒的只有一步
    await status.setValue('rejected')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('R0·S2')
    // 被拒的行那一格写「被拒」，不给它塞来源
    expect(wrapper.findAll('.wb-source-text')).toHaveLength(0)

    // 只放开结果：LLM 的两步都回来，来源筛选还在
    await status.setValue('all')
    expect(rowTexts(wrapper)).toHaveLength(2)

    // 换会话：筛选归零
    store.currentSessionId = 'sess-2'
    await flushPromises()
    expect((source.element as HTMLSelectElement).value).toBe('all')
    expect((status.element as HTMLSelectElement).value).toBe('all')

    wrapper.unmount()
  })

  it('旧行按「未记录」筛；点曲线跳到被筛掉的那一步时，只放开把它挡掉的那个筛选', async () => {
    // 四步里第 2 步是补留档之前写的旧行
    const logs = [row(1, { source: 'manual' }), row(2), row(3, { source: 'manual' }), row(4, { source: 'manual' })]
    const { store, wrapper } = mountWithLogs(logs)
    const source = wrapper.find('select[aria-label="来源过滤"]')
    const status = wrapper.find('select[aria-label="结果过滤"]')
    expect(source.findAll('option').map((item) => item.text())).toEqual(['全部来源', '人工', '未记录'])

    await source.setValue('none')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('R0·S1')

    // 筛「人工」：曲线上点第 2 步（未记录）→ 来源筛选放开，选中那一行
    await source.setValue('manual')
    expect(rowTexts(wrapper)).toHaveLength(3)
    const chart = wrapper.find('.wb-spark')
    chart.element.getBoundingClientRect = () =>
      ({ left: 100, top: 0, right: 400, bottom: 120, width: 300, height: 120 }) as DOMRect
    await chart.trigger('click', { clientX: 200 })

    expect((source.element as HTMLSelectElement).value).toBe('all')
    expect(store.viewedStepId).toBe(2)
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S1')

    // 两个筛选都挡着第 2 步时一起放开
    await source.setValue('manual')
    await status.setValue('ended')
    expect(rowTexts(wrapper)).toHaveLength(0)
    await chart.trigger('click', { clientX: 200 })
    expect((source.element as HTMLSelectElement).value).toBe('all')
    expect((status.element as HTMLSelectElement).value).toBe('all')
    expect(store.viewedStepId).toBe(2)

    wrapper.unmount()
  })

  it('旧行没有快照：回看时不拿最新观测冒充，如实说没有快照', async () => {
    const { store, wrapper } = mountWithLogs([row(1), row(2, { snapshot: snapshotAt(0.5) })])
    store.lastObservation = snapshotAt(0.5)

    await wrapper.findAll('.wb-log-row')[1].trigger('click')

    expect(store.viewportObservation).toBeNull()
    expect(store.viewportHud).toMatchObject({ replaying: true, hasSnapshot: false })
    expect(wrapper.find('[data-testid="wb-replay-line"]').text()).toContain('没有快照')

    wrapper.unmount()
  })
})
