// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import WorkbenchStepDetail from './WorkbenchStepDetail.vue'
import type { GymObservation, GymStepLogItem } from '@/services/api/gymWorkbench'
import type { StepSnapshotState } from '@/services/gym/stepTrace'

/**
 * 一步的只读详情：结果、这一步之后的观测、动作、来源。
 * 评测台把它停靠在视口旁边，批量评测结果里内嵌在某一行下面。
 * 审计列表不带快照：这一步的场地由调用方按行号取好了交进来（snapshotState）。
 */

const row = (overrides: Partial<GymStepLogItem> = {}): GymStepLogItem => ({
  id: 1,
  ts: '2026-12-06T10:00:00',
  ownerToken: 'owner',
  sessionId: 'sess-1',
  agentUuid: 'agent-1',
  roundIndex: 0,
  stepIndex: 0,
  forceX: 24,
  forceZ: 0,
  forceLimit: 30,
  applied: true,
  errorCode: null,
  distance: 3.8,
  reward: 0.012,
  terminated: false,
  truncated: false,
  latencyMs: 12,
  source: 'manual',
  sourceMeta: null,
  agentPosition: null,
  hasSnapshot: false,
  ...overrides,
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

/** 挂上一步的详情（必填的只有 row） */
const mountDetail = (
  overrides: Partial<GymStepLogItem>,
  extra: { closable?: boolean; snapshotState?: StepSnapshotState } = {},
) => mount(WorkbenchStepDetail, { props: { row: row(overrides), ...extra } })

const textOf = (wrapper: ReturnType<typeof mount>) => wrapper.text().replace(/\s+/g, ' ')
const snapshotText = (wrapper: ReturnType<typeof mount>) =>
  wrapper.find('[data-testid="wb-step-snapshot"]').text().replace(/\s+/g, ' ')

describe('WorkbenchStepDetail', () => {
  it('LLM 的一步：结果、这一步之后的观测、动作、来源（模型、提示词版本、收窄前的力、用量、原话）', () => {
    const snapshot = snapshotAt(1.2)
    const wrapper = mount(WorkbenchStepDetail, {
      props: {
        row: row({
          source: 'llm',
          hasSnapshot: true,
          agentPosition: { x: 1.2, y: 0.5, z: 0 },
          sourceMeta: {
            model: 'stub-model',
            providerId: 'minimax',
            promptVersion: 'force-decision@789cd30f21f2',
            clamped: true,
            clampedFrom: { x: 40, z: 0 },
            promptTokens: 31,
            completionTokens: 7,
            raw: '{"forceX": 40, "forceZ": 0}',
          },
        }),
        snapshotState: { status: 'ready', snapshot },
      },
    })
    const text = textOf(wrapper)

    expect(text).toContain('R0 · S0')
    expect(text).toContain('已施加')
    expect(text).toContain('这一步之后')
    expect(text).toContain('(1.2, 0.5, 0) m')
    expect(text).toContain('(1, 0, 0) m/s')
    expect(text).toContain('3.8 m')
    expect(text).toContain('24, 0 N')
    expect(text).toContain('30 N')
    expect(text).toContain('0.01')
    expect(text).toContain('12 ms')
    expect(text).toContain('动作来源')
    expect(text).toContain('LLM')
    expect(text).toContain('MiniMax / stub-model')
    expect(text).toContain('force-decision@789cd30f21f2')
    expect(text).toContain('原来想给 (40, 0) N')
    expect(text).toContain('输入 31 · 输出 7 token')
    expect(text).toContain('{"forceX": 40, "forceZ": 0}')
    // 默认不带「收起」
    expect(wrapper.find('.wb-step-close').exists()).toBe(false)
    wrapper.unmount()
  })

  it('快照在路上、没取到、这一步没有、还没取：各说一句实话，不把「在取」说成「没有」', () => {
    const loading = mountDetail({ hasSnapshot: true }, { snapshotState: { status: 'loading' } })
    expect(snapshotText(loading)).toBe('正在取这一步的快照…')
    expect(loading.text()).not.toContain('没有留下观测快照')
    loading.unmount()

    const failed = mountDetail(
      { hasSnapshot: true },
      { snapshotState: { status: 'error', error: '后端不可达' } },
    )
    expect(snapshotText(failed)).toBe('快照没取到：后端不可达 重试')
    failed.unmount()

    const missing = mountDetail({ hasSnapshot: true }, { snapshotState: { status: 'missing' } })
    expect(snapshotText(missing)).toBe('这一步没有留下观测快照，回放不了')
    missing.unmount()

    // 这一行有快照，但调用方没把快照的状态交进来：说「还没取」，不说「没有」
    const notRequested = mountDetail({ hasSnapshot: true })
    expect(snapshotText(notRequested)).toBe('这一步的快照还没取')
    notRequested.unmount()
  })

  it('快照没取到时点「重试」发出 retrySnapshot', async () => {
    const wrapper = mountDetail(
      { hasSnapshot: true },
      { snapshotState: { status: 'error', error: '后端不可达' } },
    )

    await wrapper.find('.wb-step-retry').trigger('click')

    expect(wrapper.emitted('retrySnapshot')).toHaveLength(1)
    wrapper.unmount()
  })

  it('提示词版本号：在 @ 之后换行，值不丢（停靠栏里占两行）', () => {
    const wrapper = mountDetail({
      source: 'llm',
      sourceMeta: { model: 'stub-model', promptVersion: 'force-decision@789cd30f21f2' },
    })
    const version = wrapper.find('[data-testid="wb-prompt-version"]')
    expect(version.exists()).toBe(true)
    // 值完整不丢；@ 后面给了换行机会，停靠栏里占两行而不是把哈希折成三行
    expect(version.text()).toBe('force-decision@789cd30f21f2')
    expect(version.find('wbr').exists()).toBe(true)
    wrapper.unmount()
  })

  it('团队步：每个智能体各自的原话与模型，不再一批动作共用一份来源', () => {
    const a = mountDetail({
      source: 'llm',
      agentUuid: 'agent-a',
      sourceMeta: {
        model: 'stub-model',
        providerId: 'minimax',
        raw: '{"forceX": 3, "forceZ": 0}',
        promptTokens: 11,
      },
    })
    expect(textOf(a)).toContain('{"forceX": 3, "forceZ": 0}')
    expect(textOf(a)).toContain('输入 11')
    a.unmount()

    const b = mountDetail({
      source: 'llm',
      agentUuid: 'agent-b',
      sourceMeta: {
        model: 'other-model',
        raw: '{"forceX": -2, "forceZ": 0}',
        promptTokens: 22,
      },
    })
    expect(textOf(b)).toContain('{"forceX": -2, "forceZ": 0}')
    expect(textOf(b)).toContain('other-model')
    expect(textOf(b)).toContain('输入 22')
    b.unmount()
  })

  it('规则顶上的一步：抬头写「规则顶上」和原因，不写 LLM；旧值写明沿的是哪个模型出的力', () => {
    /** 抬头里的两段：叫法、跟在后面的那一句说明 */
    const headParts = (wrapper: ReturnType<typeof mount>) =>
      wrapper
        .find('.wb-step-source')
        .findAll('span')
        .map((item) => item.text().replace(/\s+/g, ' ').trim())

    const fallback = mountDetail({
      source: 'llm',
      sourceMeta: { usedLlm: false, fallback: true, reused: false },
    })
    expect(headParts(fallback)).toEqual(['规则顶上', '· 问过模型但没答上，按规则算的力'])
    fallback.unmount()

    const stale = mountDetail({
      source: 'llm',
      sourceMeta: {
        usedLlm: false,
        fallback: true,
        reused: false,
        model: 'stub-model',
        providerId: 'minimax',
      },
    })
    expect(headParts(stale)).toEqual(['LLM 旧值', '· 模型这次没答上，用的是更早一次它出的力'])
    expect(stale.text()).toContain('MiniMax / stub-model')
    stale.unmount()

    const reused = mountDetail({ source: 'llm', sourceMeta: { reused: true } })
    expect(headParts(reused)).toEqual(['LLM 沿用', '· 没有重新问模型，沿用上一次决策的力'])
    reused.unmount()

    // 模型这次出的：只写叫法，不补一句废话
    const fresh = mountDetail({ source: 'llm', sourceMeta: { usedLlm: true } })
    expect(headParts(fresh)).toEqual(['LLM'])
    expect(fresh.find('[data-testid="wb-step-source-note"]').exists()).toBe(false)
    fresh.unmount()
  })

  it('被拒的一步：结果写被拒、物理没有推进，错误码翻成白话', () => {
    const wrapper = mountDetail({
      applied: false,
      forceX: 999,
      distance: null,
      reward: null,
      errorCode: 'gym_force_out_of_range',
    })
    const text = textOf(wrapper)

    expect(text).toContain('被拒，物理没有推进')
    expect(text).toContain('gym_force_out_of_range')
    expect(text).toContain('把力调到上限以内再发')
    expect(text).toContain('999, 0 N')
    expect(wrapper.find('.wb-step-outcome.rejected').exists()).toBe(true)
  })

  it('终局与截断：结果各写一句', () => {
    expect(textOf(mountDetail({ terminated: true }))).toContain('已施加，回合到此结束')
    expect(textOf(mountDetail({ truncated: true }))).toContain('已施加，步数用完')
  })

  it('补留档之前写的旧行：没有观测也没有来源，都如实说', () => {
    const wrapper = mountDetail({ source: null })
    const text = textOf(wrapper)

    expect(text).toContain('这一步没有留下观测快照')
    expect(text).toContain('未记录')
    expect(text).toContain('没有记录来源')
  })

  it('带「收起」时点它发出 close', async () => {
    const wrapper = mountDetail({}, { closable: true })

    await wrapper.find('.wb-step-close').trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('走托管通道的步：来源里写一共几次调用，下面把每次调用列出来', () => {
    const wrapper = mount(WorkbenchStepDetail, {
      props: {
        row: row({ source: 'llm', sourceMeta: { model: 'stub-model', callAuditIds: [12, 13] } }),
      },
      // 调用记录那一块自己拉数据；这里只看它拿到的行号对不对
      global: {
        stubs: {
          WorkbenchCallRecords: {
            props: ['ids'],
            template: '<div class="call-stub">{{ ids.join(",") }}</div>',
          },
        },
      },
    })
    const text = textOf(wrapper)

    expect(text).toContain('共 2 次（#12、#13）')
    expect(wrapper.find('.call-stub').text()).toBe('12,13')
    // 调用记录那一块紧跟在来源明细后面
    const lists = wrapper.element.querySelectorAll('.wb-detail-list')
    const calls = wrapper.element.querySelector('.wb-step-calls')
    expect(calls).not.toBeNull()
    expect(lists[lists.length - 1].compareDocumentPosition(calls as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    wrapper.unmount()
  })

  it('没有调用记录的步（人工、规则、自带 Key 直连）不出这一块', () => {
    // 没有装 pinia：那一块要是被挂出来了，取 store 时就会直接报错
    const llm = mountDetail({ source: 'llm', sourceMeta: { model: 'stub-model' } })
    expect(llm.find('[data-testid="wb-call-records"]').exists()).toBe(false)
    llm.unmount()

    const manual = mountDetail({})
    expect(manual.find('[data-testid="wb-call-records"]').exists()).toBe(false)
    manual.unmount()
  })
})
