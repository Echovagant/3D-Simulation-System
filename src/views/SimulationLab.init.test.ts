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

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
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

    // 让 onMounted 的同步段跑完：initThree → 进入 await ready()
    await Promise.resolve()
    await nextTick()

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
})
