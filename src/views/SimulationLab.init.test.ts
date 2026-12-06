// @vitest-environment jsdom
/**
 * 初始化兜底的回归网：物理引擎挂起时，页面必须在看门狗到点后退出加载态。
 *
 * 这里单独成文件是为了替换 loadRapier：其它实验室用例需要真实 Rapier。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import SimulationLab from './SimulationLab.vue'

vi.mock('@/composables/loadRapier', () => ({
  // 永不 resolve：模拟 WASM 下载/实例化卡死
  loadRapier: () => new Promise(() => {}),
}))

// 初始化会在段与段之间等浏览器画完一帧。用例里不等真实的帧，直接放行，但要记下让了几次
const paintMock = vi.hoisted(() => ({ afterNextPaint: vi.fn(() => Promise.resolve()) }))
vi.mock('@/utils/afterNextPaint', () => ({
  afterNextPaint: paintMock.afterNextPaint,
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: {}, query: {}, path: '/simulation-lab' }),
}))

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()

  class FakeWebGLRenderer {
    domElement: HTMLCanvasElement = document.createElement('canvas')
    shadowMap = { enabled: false, type: 0 }
    toneMapping = 0
    toneMappingExposure = 1
    outputColorSpace = ''
    setSize() {}
    setPixelRatio() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  }

  return {
    ...actual,
    WebGLRenderer: FakeWebGLRenderer as unknown as typeof actual.WebGLRenderer,
  }
})

const telemetryMock = vi.hoisted(() => ({ reportError: vi.fn() }))
vi.mock('@/services/api/telemetry', () => ({
  reportError: telemetryMock.reportError,
}))

let wrapper: VueWrapper | null = null

/** 把已 resolve 的 await 链走完（每让出一次主线程，初始化就多一个微任务） */
const flushMicrotasks = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
  await nextTick()
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  paintMock.afterNextPaint.mockClear()
  setActivePinia(createPinia())
  vi.useFakeTimers()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('仿真实验室 · 初始化兜底', () => {
  it('物理引擎一直不返回时，看门狗到点退出加载态并给出可重试的错误', async () => {
    wrapper = mount(SimulationLab)

    // 让 onMounted 的微任务链跑完：两次让帧 → initThree → 进入 await ready()
    await flushMicrotasks()

    expect(wrapper.find('.loading-overlay').exists()).toBe(true)
    expect(wrapper.find('.loading-overlay p').text()).toBe('加载物理引擎…')

    vi.advanceTimersByTime(15001)
    await nextTick()

    expect(wrapper.find('.loading-overlay').exists()).toBe(false)
    expect(wrapper.find('.error-overlay').exists()).toBe(true)
    expect(wrapper.find('.error-overlay').text()).toContain('初始化超时')
    expect(wrapper.find('.error-overlay').text()).toContain('加载物理引擎')
    expect(wrapper.find('.retry-btn').exists()).toBe(true)
    // 初始化诊断写进 window，用户复现时可以直接取证
    expect(
      (window as { __LAB_INIT_DIAG__?: { stage: string; error: string } }).__LAB_INIT_DIAG__?.error,
    ).toContain('初始化超时')
  })

  it('初始化分段让出主线程：进 3D 视图之前、进物理引擎之前各等一帧', async () => {
    wrapper = mount(SimulationLab)
    await flushMicrotasks()

    // 首进实测是一段 700ms+ 的长任务：加载遮罩要到全部就绪才第一次上屏。
    // 现在每段重活之前先让浏览器画完一帧，分阶段文案才显示得出来
    expect(paintMock.afterNextPaint).toHaveBeenCalledTimes(2)
    expect(wrapper.find('.loading-overlay p').text()).toBe('加载物理引擎…')
  })
})
