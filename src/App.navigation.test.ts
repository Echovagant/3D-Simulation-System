// @vitest-environment jsdom
/**
 * 桌面端抽屉导航的行为网。
 *
 * 盯四件事：默认收起、进入窄轨后展开、快速划过不误触、移出后带缓冲收起；
 * 展开状态同时落在 class 与 aria-expanded 上，主内容区随它过渡。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from './App.vue'

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, useRoute: () => ({ path: '/overview' }) }
})
vi.mock('@/background/geometry-background', () => ({
  mountGeometryBackground: () => ({
    setRunning: vi.fn(),
    isLost: () => false,
    dispose: vi.fn(),
  }),
}))
vi.mock('@/utils/rapierWarmup', () => ({ scheduleRapierWarmup: () => () => {} }))

const mountApp = () =>
  mount(App, {
    attachTo: document.body,
    global: {
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
        RouterView: true,
      },
    },
  })

const shell = (wrapper: ReturnType<typeof mountApp>) => wrapper.find('.shell')

describe('桌面端抽屉导航', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('默认收起：窄轨、aria-expanded=false', async () => {
    const wrapper = mountApp()
    await flushPromises()
    expect(shell(wrapper).classes()).not.toContain('nav-expanded')
    expect(shell(wrapper).attributes('aria-expanded')).toBe('false')
    wrapper.unmount()
  })

  it('进入窄轨后展开：class 与 aria 同步，主内容区通过同源 class 让位', async () => {
    const wrapper = mountApp()
    await flushPromises()

    await shell(wrapper).trigger('pointerenter')
    await vi.advanceTimersByTimeAsync(90)

    expect(shell(wrapper).classes()).toContain('nav-expanded')
    expect(shell(wrapper).attributes('aria-expanded')).toBe('true')
    // 主内容区与抽屉是相邻节点，宽度让位由 .shell.nav-expanded + .main-container 承担
    expect(wrapper.find('.main-container').exists()).toBe(true)
    wrapper.unmount()
  })

  it('快速划过窄轨不展开（90ms 内离开）', async () => {
    const wrapper = mountApp()
    await flushPromises()

    await shell(wrapper).trigger('pointerenter')
    await vi.advanceTimersByTimeAsync(40)
    await shell(wrapper).trigger('pointerleave')
    await vi.advanceTimersByTimeAsync(300)

    expect(shell(wrapper).classes()).not.toContain('nav-expanded')
    expect(shell(wrapper).attributes('aria-expanded')).toBe('false')
    wrapper.unmount()
  })

  it('移出后带缓冲收起：100ms 时仍展开，超过 200ms 才收起', async () => {
    const wrapper = mountApp()
    await flushPromises()
    await shell(wrapper).trigger('pointerenter')
    await vi.advanceTimersByTimeAsync(90)
    expect(shell(wrapper).classes()).toContain('nav-expanded')

    await shell(wrapper).trigger('pointerleave')
    await vi.advanceTimersByTimeAsync(100)
    expect(shell(wrapper).classes()).toContain('nav-expanded')
    await vi.advanceTimersByTimeAsync(150)
    expect(shell(wrapper).classes()).not.toContain('nav-expanded')
    wrapper.unmount()
  })

  it('离开缓冲内再次进入：取消收起，不反复开合', async () => {
    const wrapper = mountApp()
    await flushPromises()
    await shell(wrapper).trigger('pointerenter')
    await vi.advanceTimersByTimeAsync(90)

    await shell(wrapper).trigger('pointerleave')
    await vi.advanceTimersByTimeAsync(80)
    await shell(wrapper).trigger('pointerenter')
    await vi.advanceTimersByTimeAsync(300)

    expect(shell(wrapper).classes()).toContain('nav-expanded')
    expect(shell(wrapper).attributes('aria-expanded')).toBe('true')
    wrapper.unmount()
  })
})