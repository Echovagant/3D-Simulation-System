// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SceneEnvironmentSelector from './SceneEnvironmentSelector.vue'

describe('场景环境选择器', () => {
  it('列出全部时段与天气选项', () => {
    const wrapper = mount(SceneEnvironmentSelector, {
      props: { timeOfDay: 'noon', weather: 'clear', gridVisible: true },
    })
    const selects = wrapper.findAll('select')
    expect(selects).toHaveLength(2)
    expect(selects[0].findAll('option')).toHaveLength(4)
    expect(selects[1].findAll('option')).toHaveLength(6)
    wrapper.unmount()
  })

  it('切换时段/天气时发出对应事件', async () => {
    const wrapper = mount(SceneEnvironmentSelector, {
      props: { timeOfDay: 'noon', weather: 'clear', gridVisible: true },
    })
    const selects = wrapper.findAll('select')
    await selects[0].setValue('dusk')
    await selects[1].setValue('rain')
    expect(wrapper.emitted('update:timeOfDay')).toEqual([['dusk']])
    expect(wrapper.emitted('update:weather')).toEqual([['rain']])
    wrapper.unmount()
  })

  it('网格开关发出 update:gridVisible', async () => {
    const wrapper = mount(SceneEnvironmentSelector, {
      props: { timeOfDay: 'noon', weather: 'clear', gridVisible: true },
    })
    await wrapper.find('input[type="checkbox"]').setValue(false)
    expect(wrapper.emitted('update:gridVisible')).toEqual([[false]])
    wrapper.unmount()
  })
})