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
 * - 点一行选中那一步，被拒的行把错误码翻成白话；回看时那一步的快照按行号单取；
 * - 「共多少条」是后端的总数，更早的行没加载时写明并给出「加载更早」；
 * - 距离曲线随已施加的步画，被拒的步打红杠；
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
  agentPosition: null,
  hasSnapshot: false,
  ...overrides,
})

/** 五步：第 3 步被拒（越界力），最后一步终局 */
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

/** 有快照的一行（列表口径：只带位置与「有没有快照」） */
const rowAt = (id: number, x: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem =>
  row(id, { hasSnapshot: true, agentPosition: { x, y: 0.5, z: 0 }, ...overrides })

/** 一串行：行号从 1 起，步号 0 起 */
const rowsOf = (count: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem[] =>
  Array.from({ length: count }, (_, index) => row(index + 1, { stepIndex: index, ...overrides }))

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

/** 一页审计日志的响应体（行都取齐了的一页） */
const pageOf = (items: GymStepLogItem[]): unknown => ({
  items,
  total: items.length,
  hasOlder: false,
  hasNewer: false,
})

/**
 * fetch 替身：列表端点按 URL 里的游标回不同的页，单行端点按行号回带快照的那一行。
 * 用例里改 `pages` / `snapshots` 就能切换场景，不用重装替身。
 */
let pages: { first: unknown; older: unknown }
let snapshots: Record<number, GymObservation>
let fetchMock: ReturnType<typeof vi.fn>

const installFetch = (): ReturnType<typeof vi.fn> => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    const single = url.pathname.match(/^\/api\/gym\/sessions\/sess-1\/logs\/(\d+)$/)
    if (single) {
      const id = Number(single[1])
      const snapshot = snapshots[id]
      return jsonResponse({ ...row(id), hasSnapshot: true, snapshot: snapshot ?? null })
    }
    return jsonResponse(url.searchParams.has('beforeId') ? pages.older : pages.first)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const mountWithLogs = (logs: GymStepLogItem[] = LOGS, total = logs.length) => {
  setActivePinia(createPinia())
  const store = useGymWorkbenchStore()
  store.currentSessionId = 'sess-1'
  store.logs = logs
  store.logsTotal = total
  const wrapper = mount(WorkbenchAuditPanel)
  return { store, wrapper }
}

const rowTexts = (wrapper: ReturnType<typeof mount>) =>
  wrapper.findAll('.wb-log-row').map((item) => item.text().replace(/\s+/g, ' ').trim())

const logCalls = (): string[] =>
  fetchMock.mock.calls.map(([input]) => String(input).replace(/^http:\/\/localhost/, ''))

describe('WorkbenchAuditPanel', () => {
  beforeEach(() => {
    pages = { first: pageOf(LOGS), older: pageOf([]) }
    snapshots = {}
    installFetch()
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
    // 第 3 步（下标 2）被拒：没有距离与 reward，如实写 —
    expect(texts[2]).toContain('R0·S2')
    expect(texts[2]).toContain('被拒')
    // 力不补零：999, 0 而不是 (999.00, 0.00)
    expect(texts[2]).toContain('999, 0')
    expect(texts[2]).toContain('——')
    expect(texts[4]).toContain('R0·S0')
    expect(texts[4]).toContain('15, 0')
    expect(wrapper.find('[data-testid="wb-poll-line"]').text()).toContain('共 5 条')
    // 行都加载了：不出「已显示最近」「加载更早」，曲线下面也没有说明
    expect(wrapper.find('[data-testid="wb-loaded-line"]').exists()).toBe(false)
    expect(wrapper.find('.wb-load-older').exists()).toBe(false)
    expect(wrapper.find('[data-testid="wb-trail-note"]').exists()).toBe(false)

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

    // 第 3 步（下标 2）被拒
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

  it('步数很多时 reward 柱合并成若干根（每根是连续几步的平均），并写明', () => {
    const many = Array.from({ length: 1200 }, (_, index) =>
      row(index + 1, { distance: 3 - index * 0.001, reward: index % 2 ? 0.2 : -0.1 }),
    )
    const { wrapper } = mountWithLogs(many)

    const bars = wrapper.findAll('.wb-reward-bar')
    // 1200 根并成 300 根（每根是连续 4 步的平均），不到上限 360，也远少于步数
    expect(bars.length).toBe(300)
    expect(wrapper.find('.wb-reward-caption').text()).toContain('每根是连续几步的平均')
    wrapper.unmount()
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

  it('暂停刷新：不再拉日志；恢复后把落下的行补上', async () => {
    const { store, wrapper } = mountWithLogs()
    const pauseButton = wrapper
      .findAll('button')
      .find((button) => button.text().includes('暂停刷新'))!

    await pauseButton.trigger('click')
    expect(store.auditPaused).toBe(true)
    expect(wrapper.find('[data-testid="wb-poll-line"]').text()).toBe('已暂停刷新 · 停在 5 条')

    await wrapper.findAll('button').find((button) => button.text().includes('继续刷新'))!.trigger('click')
    await flushPromises()
    expect(store.auditPaused).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(store.logs).toHaveLength(5)

    wrapper.unmount()
  })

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

  it('点一行 = 回看那一步：那一步的快照按行号单取；在路上先说正在取，到了再画', async () => {
    const logs = [rowAt(1, 0.2), rowAt(2, 0.6), rowAt(3, 1.1)]
    snapshots = { 1: snapshotAt(0.2), 2: snapshotAt(0.6), 3: snapshotAt(1.1) }
    const { store, wrapper } = mountWithLogs(logs)
    const latest = snapshotAt(1.1)
    store.lastObservation = latest
    expect(store.viewportObservation).toStrictEqual(latest)
    expect(wrapper.find('[data-testid="wb-replay-line"]').exists()).toBe(false)

    // 点中间那一行（最新在最上 → 下标 1）
    await wrapper.findAll('.wb-log-row')[1].trigger('click')
    expect(store.viewedStepId).toBe(2)
    // 快照还在路上：画面先留住上一帧，读数如实说正在取
    expect(store.viewportObservation).toStrictEqual(latest)
    expect(store.viewportHud).toMatchObject({
      stepIndex: 1,
      replaying: true,
      snapshotPending: true,
    })
    expect(wrapper.find('[data-testid="wb-replay-line"]').text()).toContain('正在取快照…')

    await flushPromises()
    expect(logCalls()).toEqual(['/api/gym/sessions/sess-1/logs/2'])
    expect(store.viewportObservation).toStrictEqual(snapshotAt(0.6))
    expect(store.viewportHud).toMatchObject({
      stepIndex: 1,
      replaying: true,
      hasSnapshot: true,
      snapshotPending: false,
    })
    const line = wrapper.find('[data-testid="wb-replay-line"]').text()
    expect(line).toContain('回看 R0·S1')
    expect(line).toContain('之后又有 1 步')

    // 已经取到的快照留着：再点回来不重复取
    await wrapper.findAll('.wb-log-row')[2].trigger('click')
    await flushPromises()
    expect(store.viewportObservation).toStrictEqual(snapshotAt(0.2))
    await wrapper.findAll('.wb-log-row')[1].trigger('click')
    await flushPromises()
    expect(store.viewportObservation).toStrictEqual(snapshotAt(0.6))
    expect(logCalls()).toEqual([
      '/api/gym/sessions/sess-1/logs/2',
      '/api/gym/sessions/sess-1/logs/1',
    ])

    await wrapper.find('.wb-resume-btn').trigger('click')

    expect(store.viewedStepId).toBeNull()
    expect(store.viewportObservation).toStrictEqual(latest)
    expect(wrapper.find('[data-testid="wb-replay-line"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('快照没取到：读数如实说没取到，画面留住上一帧而不是闪成空场', async () => {
    // 两行后端都说有快照，但单取时回的是 404
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (/\/logs\/\d+$/.test(String(input))) {
        return jsonResponse(
          { error: { code: 'gym_log_not_found', message: '这一条审计记录不存在', detail: null } },
          404,
        )
      }
      return jsonResponse(pages.first)
    })
    const { store, wrapper } = mountWithLogs([rowAt(1, 0.2), rowAt(2, 0.6)])
    const latest = snapshotAt(0.6)
    store.lastObservation = latest

    await wrapper.findAll('.wb-log-row')[1].trigger('click')
    await flushPromises()

    expect(store.viewportObservation).toStrictEqual(latest)
    expect(store.viewportHud).toMatchObject({
      replaying: true,
      hasSnapshot: false,
      snapshotPending: false,
      snapshotError: '这一条审计记录不存在',
    })
    expect(wrapper.find('[data-testid="wb-replay-line"]').text()).toContain('快照没取到')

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

  it('LLM 路线上的步分清是谁定的：规则顶上的不标成 LLM，筛选也按这个分', async () => {
    const logs = [
      row(1, {
        source: 'llm',
        sourceMeta: { usedLlm: true, fallback: false, reused: false, model: 'stub-model' },
      }),
      row(2, { source: 'llm', sourceMeta: { usedLlm: false, fallback: false, reused: true } }),
      row(3, {
        source: 'llm',
        sourceMeta: { usedLlm: false, fallback: true, reused: false, model: 'stub-model' },
      }),
      row(4, { source: 'llm', sourceMeta: { usedLlm: false, fallback: true, reused: false } }),
    ]
    const { wrapper } = mountWithLogs(logs)
    const source = wrapper.find('select[aria-label="来源过滤"]')

    // 最新在最上；这一栏窄，只放短叫法，完整的一句话在悬停提示里
    const cells = wrapper.findAll('.wb-source-text')
    expect(cells.map((item) => item.text())).toEqual(['规则顶上', 'LLM 旧值', 'LLM 沿用', 'LLM'])
    expect(cells.map((item) => item.attributes('title'))).toEqual([
      '问过模型但没答上，按规则算的力',
      '模型这次没答上，用的是更早一次它出的力',
      '没有重新问模型，沿用上一次决策的力',
      '这一步的力是模型这次出的',
    ])
    expect(source.findAll('option').map((item) => item.text())).toEqual([
      '全部来源',
      'LLM',
      'LLM 沿用',
      'LLM 旧值',
      '规则顶上',
    ])

    // 筛「规则顶上」只剩那一步；筛「LLM」只剩模型这次出的那一步
    await source.setValue('rule-fallback')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('R0·S3')
    await source.setValue('llm')
    expect(rowTexts(wrapper)).toHaveLength(1)
    expect(rowTexts(wrapper)[0]).toContain('R0·S0')

    wrapper.unmount()
  })

  it('模型一次都没答上的整局运行：300 行都写规则顶上，来源筛选里没有「LLM」这一项', () => {
    const { wrapper } = mountWithLogs(
      rowsOf(300, {
        source: 'llm',
        sourceMeta: { usedLlm: false, fallback: true, reused: false },
      }),
    )

    const cells = wrapper.findAll('.wb-source-text')
    expect(cells).toHaveLength(300)
    expect(new Set(cells.map((item) => item.text()))).toEqual(new Set(['规则顶上']))
    expect(
      wrapper.findAll('select[aria-label="来源过滤"] option').map((item) => item.text()),
    ).toEqual(['全部来源', '规则顶上'])

    wrapper.unmount()
  })

  it('旧行没有快照：回看时不拿最新观测冒充，如实说没有快照，也不去取', async () => {
    const { store, wrapper } = mountWithLogs([row(1), rowAt(2, 0.5)])
    store.lastObservation = snapshotAt(0.5)

    await wrapper.findAll('.wb-log-row')[1].trigger('click')
    await flushPromises()

    expect(store.viewportObservation).toBeNull()
    expect(store.viewportHud).toMatchObject({ replaying: true, hasSnapshot: false })
    expect(wrapper.find('[data-testid="wb-replay-line"]').text()).toContain('没有快照')
    expect(fetchMock).not.toHaveBeenCalled()

    wrapper.unmount()
  })

  it('「共多少条」是后端的总数：更早的行没加载时写明，点「加载更早」接上来', async () => {
    // 后端一共 8 行：这里只加载了最新的 5 行（行号 6–10），更早的三行行号 1–3
    pages.older = {
      items: [row(1, { distance: 3 }), row(2, { distance: 2.5 }), row(3, { distance: 2 })],
      total: 8,
      hasOlder: false,
      hasNewer: false,
    }
    const loaded = LOGS.map((item, index) => ({ ...item, id: index + 6, stepIndex: index }))
    const { store, wrapper } = mountWithLogs(loaded, 8)

    expect(wrapper.find('[data-testid="wb-poll-line"]').text()).toContain('共 8 条')
    expect(wrapper.find('[data-testid="wb-loaded-line"]').text()).toBe(
      '已显示最近 5 条，更早的还有 3 条',
    )
    expect(wrapper.find('[data-testid="wb-trail-note"]').text()).toContain('更早的 3 条没加载')
    const button = wrapper.find('.wb-load-older')
    expect(button.text()).toBe('加载更早的 3 条')

    await button.trigger('click')
    await flushPromises()

    expect(logCalls()).toEqual(['/api/gym/sessions/sess-1/logs?limit=1000&beforeId=6'])
    expect(store.logs.map((item) => item.id)).toEqual([1, 2, 3, 6, 7, 8, 9, 10])
    expect(rowTexts(wrapper)[0]).toContain('R0·S4')
    expect(wrapper.findAll('.wb-log-row')).toHaveLength(8)
    expect(wrapper.find('.wb-load-older').exists()).toBe(false)
    expect(wrapper.find('[data-testid="wb-loaded-line"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="wb-trail-note"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('更早的行没加载、筛选又把已加载的都筛掉：空结果里写明还有多少条没加载', async () => {
    const { wrapper } = mountWithLogs(LOGS, 12)

    await wrapper.find('select[aria-label="结果过滤"]').setValue('rejected')
    await wrapper
      .findAll('button')
      .find((button) => button.text().includes('暂停刷新'))!
      .trigger('click')
    await flushPromises()
    await wrapper.find('select[aria-label="来源过滤"]').setValue('manual')

    expect(wrapper.find('.wb-log-empty').text()).toBe(
      '已加载的条目里没有符合筛选的（更早的还有 7 条没加载）。',
    )
    expect(wrapper.find('.wb-load-older').text()).toBe('加载更早的 7 条')

    wrapper.unmount()
  })

  it('取更早的一页失败：原因写在按钮旁边，已加载的行照旧能看', async () => {
    const { store, wrapper } = mountWithLogs(LOGS, 9)
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

    await wrapper.find('.wb-load-older').trigger('click')
    await flushPromises()

    expect(store.olderLogsError).toContain('后端不可达')
    expect(wrapper.find('.wb-load-older-error').text()).toContain('后端不可达')
    expect(wrapper.find('.wb-load-older').text()).toBe('加载更早的 4 条')
    expect(wrapper.findAll('.wb-log-row')).toHaveLength(5)

    wrapper.unmount()
  })

  it('第一页还在取：说「正在取」，不先摆一句「还没有审计条目」', () => {
    setActivePinia(createPinia())
    const store = useGymWorkbenchStore()
    store.currentSessionId = 'sess-1'
    store.logsLoading = true
    const wrapper = mount(WorkbenchAuditPanel)

    expect(wrapper.find('[data-testid="wb-poll-line"]').text()).toBe('正在取审计流…')
    expect(wrapper.find('.wb-log-empty').text()).toBe('正在取审计流…')

    wrapper.unmount()
  })

  it('第一页没取到：原因写在上面，表格里不说「还没有条目」', () => {
    setActivePinia(createPinia())
    const store = useGymWorkbenchStore()
    store.currentSessionId = 'sess-1'
    store.logsError = '后端不可达，审计流暂时拉不到'
    const wrapper = mount(WorkbenchAuditPanel)

    expect(wrapper.find('[data-testid="wb-poll-line"]').text()).toBe('后端不可达，审计流暂时拉不到')
    expect(wrapper.find('.wb-log-empty').text()).toBe('审计流没取到，上面写了原因。')

    wrapper.unmount()
  })
})
