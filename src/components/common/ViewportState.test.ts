// @vitest-environment jsdom
/** ViewportState：3D 视口统一的加载 / 错误 / 空态呈现。 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import ViewportState from './ViewportState.vue'

describe('ViewportState', () => {
  it('加载中：显示 spinner 与加载文案', () => {
    const wrapper = mount(ViewportState, { props: { loading: true } })
    expect(wrapper.find('.viewport-state-spinner').exists()).toBe(true)
    expect(wrapper.text()).toContain('加载 3D 环境')
    wrapper.unmount()
  })

  it('初始化失败：显示错误与重试，点击重试回调', async () => {
    const retry = vi.fn()
    const wrapper = mount(ViewportState, {
      props: { error: '初始化没有完成：boom', retry },
    })
    expect(wrapper.find('.viewport-state--error').exists()).toBe(true)
    expect(wrapper.text()).toContain('3D 场景初始化失败')
    expect(wrapper.text()).toContain('boom')
    await wrapper.find('.viewport-state-retry').trigger('click')
    expect(retry).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('空态：显示空态标题；无状态时什么都不渲染', () => {
    const empty = mount(ViewportState, { props: { empty: true, title: '等待会话' } })
    expect(empty.text()).toContain('等待会话')
    empty.unmount()

    const none = mount(ViewportState)
    expect(none.find('.viewport-state').exists()).toBe(false)
    none.unmount()
  })
})