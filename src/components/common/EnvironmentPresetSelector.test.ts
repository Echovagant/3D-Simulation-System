// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import EnvironmentPresetSelector from './EnvironmentPresetSelector.vue'

describe('环境预设选择器', () => {
  it('列出全部预设，切换时发出 update:modelValue', async () => {
    const wrapper = mount(EnvironmentPresetSelector, {
      props: { modelValue: 'neutral', gridVisible: true },
    })
    const options = wrapper.findAll('option')
    expect(options).toHaveLength(6)
    await wrapper.find('select').setValue('dawn')
    expect(wrapper.emitted('update:modelValue')).toEqual([['dawn']])
    wrapper.unmount()
  })

  it('网格开关发出 update:gridVisible', async () => {
    const wrapper = mount(EnvironmentPresetSelector, {
      props: { modelValue: 'neutral', gridVisible: true },
    })
    await wrapper.find('input[type="checkbox"]').setValue(false)
    expect(wrapper.emitted('update:gridVisible')).toEqual([[false]])
    wrapper.unmount()
  })
})