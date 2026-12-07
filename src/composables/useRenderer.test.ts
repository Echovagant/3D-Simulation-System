// @vitest-environment jsdom
/**
 * useRenderer 的容器级尺寸监听。
 *
 * 抽屉导航展开/收起只改容器宽度，不触发 window resize；
 * 这里验证：容器尺寸变化会同步 drawing buffer 与 camera.aspect，且重复尺寸不重复设置。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { useRenderer } from './useRenderer'

const { mockRenderer, mockCamera } = vi.hoisted(() => ({
  // 只模拟 ref 的 .value 读写即可，不需要在 hoisted 阶段依赖 Vue
  mockRenderer: { value: null as unknown },
  mockCamera: { value: null as unknown },
}))

const setSize = vi.fn()
const updateProjectionMatrix = vi.fn()

vi.mock('./useThree', () => ({
  useThree: () => ({
    renderer: mockRenderer,
    camera: mockCamera,
    initRenderer: (canvas: HTMLCanvasElement) => {
      const renderer = { domElement: canvas, setSize }
      mockRenderer.value = renderer
      mockCamera.value = { aspect: 0, updateProjectionMatrix }
      return renderer
    },
  }),
}))

const TestHost = defineComponent({
  setup() {
    const instance = useRenderer()
    return { instance }
  },
  template: '<div class="host"></div>',
})

describe('useRenderer 的容器尺寸监听', () => {
  let resizeCallback: ResizeObserverCallback | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          resizeCallback = callback
        }
        observe() {}
        disconnect() {}
      },
    )
    setSize.mockClear()
    updateProjectionMatrix.mockClear()
    mockRenderer.value = null
    mockCamera.value = null
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('容器尺寸变化时同步 renderer 与 camera；相同尺寸不重复设置', async () => {
    const wrapper = mount(TestHost, { attachTo: document.body })
    const host = wrapper.find('.host').element as HTMLElement
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 600 })

    const { instance } = wrapper.vm as unknown as {
      instance: ReturnType<typeof useRenderer>
    }
    instance.initRenderer(host)

    expect(resizeCallback).toBeTruthy()
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 1000 })
    resizeCallback?.([], {} as ResizeObserver)
    // 防抖：过渡期间不立即 setSize，220ms 稳定后才精确对齐
    await vi.advanceTimersByTimeAsync(100)
    expect(setSize).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(150)
    await nextTick()

    expect(setSize).toHaveBeenCalledWith(1000, 600, false)
    const camera = mockCamera.value as { aspect: number }
    expect(camera.aspect).toBe(1000 / 600)
    expect(updateProjectionMatrix).toHaveBeenCalledTimes(1)

    setSize.mockClear()
    updateProjectionMatrix.mockClear()
    resizeCallback?.([], {} as ResizeObserver)
    await vi.advanceTimersByTimeAsync(250)
    await nextTick()
    expect(setSize).not.toHaveBeenCalled()
    expect(updateProjectionMatrix).not.toHaveBeenCalled()

    wrapper.unmount()
  })
})