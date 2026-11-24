// @vitest-environment jsdom
/**
 * 运行记录面板「生成报告」的回归网。
 *
 * 盯的是用户点下去之后真的产出一个可下载的 HTML：Blob 类型正确、文件名带名称与
 * 时间戳、链接点击后临时 URL 会被释放。jsdom 没有 createObjectURL，用桩替代。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ExperimentHistoryPanel from './ExperimentHistoryPanel.vue'
import {
  useExperimentRunStore,
  type ExperimentRun,
  type ExperimentRunInput,
} from '@/stores/experimentRunStore'

const makeInput = (overrides: Partial<ExperimentRunInput> = {}): ExperimentRunInput => ({
  name: '牛顿摆 · 第 1 次',
  source: { kind: 'preset', id: 'newtons-cradle', name: '牛顿摆' },
  config: { gravity: -9.8, friction: 0.1, restitution: 0.5, simulationSpeed: 1 },
  objectCount: 6,
  simulationTime: 12.5,
  recordedFrames: 125,
  ...overrides,
})

const wrappers: VueWrapper[] = []

let createObjectURLMock: ReturnType<typeof vi.fn>
let revokeObjectURLMock: ReturnType<typeof vi.fn>
let originalCreateObjectURL: typeof URL.createObjectURL
let originalRevokeObjectURL: typeof URL.revokeObjectURL

/** 记录一条运行并挂上面板（面板 onMounted 从 localStorage 读列表） */
const mountWithRun = (): { wrapper: VueWrapper; run: ExperimentRun } => {
  const store = useExperimentRunStore()
  const run = store.recordRun(makeInput())
  if (!run) throw new Error('测试前置失败：运行记录未写入')

  const wrapper = mount(ExperimentHistoryPanel)
  wrappers.push(wrapper)
  return { wrapper, run }
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())

  originalCreateObjectURL = URL.createObjectURL
  originalRevokeObjectURL = URL.revokeObjectURL
  createObjectURLMock = vi.fn(() => 'blob:mock-report')
  revokeObjectURLMock = vi.fn()
  URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL
  URL.revokeObjectURL = revokeObjectURLMock as unknown as typeof URL.revokeObjectURL
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount()
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('运行记录面板 —— 生成报告', () => {
  it('每条记录都有「生成报告」按钮', () => {
    const { wrapper } = mountWithRun()

    const button = wrapper.find('.run-report')
    expect(button.exists()).toBe(true)
    expect(button.text()).toBe('生成报告')
  })

  it('点击后生成 HTML Blob、用带时间戳的文件名下载并释放 URL', async () => {
    vi.useFakeTimers()

    let downloadName = ''
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloadName = this.download
      })

    const { wrapper, run } = mountWithRun()
    await wrapper.find('.run-report').trigger('click')

    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
    const blob = createObjectURLMock.mock.calls[0][0] as Blob
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toBe('text/html;charset=utf-8')

    const html = await blob.text()
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('实验报告')
    expect(html).toContain(run.name)
    expect(html).toContain('参数 JSON')

    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(downloadName).toMatch(/^实验报告-牛顿摆 · 第 1 次-\d{8}-\d{6}\.html$/)

    // 延后释放，避免把还没开始的下载掐掉
    expect(revokeObjectURLMock).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-report')
  })

  it('生成报告走下载，不会误触发「复现」', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const { wrapper } = mountWithRun()
    await wrapper.find('.run-report').trigger('click')

    expect(wrapper.emitted('replay')).toBeUndefined()
  })

  it('没有记录时不显示「生成报告」按钮', () => {
    const wrapper = mount(ExperimentHistoryPanel)
    wrappers.push(wrapper)

    expect(wrapper.find('.run-report').exists()).toBe(false)
  })
})
