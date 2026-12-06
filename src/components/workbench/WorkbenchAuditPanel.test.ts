// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorkbenchAuditPanel from './WorkbenchAuditPanel.vue'
import { useGymWorkbenchStore } from '@/stores/gymWorkbenchStore'
import type { GymStepLogItem } from '@/services/api/gymWorkbench'

/**
 * 审计流面板：表格化后的读法。
 * - 最新在最上，数字对齐；结果可以筛选；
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
      '结果',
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

  it('点一行展开详情：时间、力上限、耗时；被拒的行把错误码翻成白话', async () => {
    const { wrapper } = mountWithLogs()
    expect(wrapper.find('.wb-log-detail').exists()).toBe(false)

    const rejected = wrapper.findAll('.wb-log-row')[2]
    await rejected.trigger('click')

    const detail = wrapper.find('.wb-log-detail')
    expect(detail.exists()).toBe(true)
    expect(detail.text()).toContain('力上限')
    expect(detail.text()).toContain('30 N')
    expect(detail.text()).toContain('12 ms')
    expect(detail.text()).toContain('gym_force_out_of_range')
    expect(detail.text()).toContain('把力调到上限以内再发')

    // 一次只展开一行；再点一次收起
    await wrapper.findAll('.wb-log-row')[0].trigger('click')
    expect(wrapper.findAll('.wb-log-detail')).toHaveLength(1)
    expect(wrapper.find('.wb-log-detail').text()).not.toContain('gym_force_out_of_range')
    await wrapper.findAll('.wb-log-row')[0].trigger('click')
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

  it('点图表跳到那一步：按横向位置找到最近的行并展开', async () => {
    const { wrapper } = mountWithLogs()
    const chart = wrapper.find('.wb-spark')
    chart.element.getBoundingClientRect = () =>
      ({ left: 100, top: 0, right: 400, bottom: 120, width: 300, height: 120 }) as DOMRect

    await chart.trigger('click', { clientX: 400 })
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S4')
    expect(wrapper.find('.wb-log-detail').text()).toContain('时间')

    await chart.trigger('click', { clientX: 100 })
    expect(wrapper.find('.wb-log-row.open').text()).toContain('R0·S0')

    // 筛选状态下点到一个被筛掉的步：先恢复「全部结果」再展开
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
})
