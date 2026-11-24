import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import EnvironmentPanel from './EnvironmentPanel.vue'
import { useSceneEditorStore } from '@/stores/sceneEditorStore'
import { DEFAULT_SCENE_ENVIRONMENT } from '@/utils/sceneEnvironment'

describe('EnvironmentPanel', () => {
  let wrapper: VueWrapper
  let store: ReturnType<typeof useSceneEditorStore>

  const expand = async () => {
    await wrapper.find('.env-head').trigger('click')
    await nextTick()
  }

  beforeEach(async () => {
    setActivePinia(createPinia())
    sessionStorage.clear()
    store = useSceneEditorStore()
    wrapper = mount(EnvironmentPanel)
    await nextTick()
  })

  afterEach(() => {
    wrapper.unmount()
  })

  it('默认折叠；展开后显示三套预设、四根强度滑杆与重置按钮', async () => {
    // v-show 的折叠态用内联 display 判断（jsdom 对脱离文档的节点不重算 computed style）
    expect(wrapper.find<HTMLElement>('.env-body').element.style.display).toBe('none')

    await expand()

    expect(wrapper.find<HTMLElement>('.env-body').element.style.display).toBe('')
    expect(wrapper.findAll('.env-preset')).toHaveLength(3)
    expect(wrapper.findAll('.env-slider')).toHaveLength(4)
    expect(wrapper.find('.env-reset').exists()).toBe(true)
  })

  it('点击预设按钮套用整套环境并高亮当前预设', async () => {
    await expand()

    const presets = wrapper.findAll('.env-preset')
    await presets[2].trigger('click')
    await nextTick()

    expect(store.environment.preset).toBe('night')
    expect(store.environment.background).toBe('#070a10')
    expect(wrapper.findAll('.env-preset')[2].classes()).toContain('active')
  })

  it('拖动主光滑杆实时写回 store', async () => {
    await expand()

    const input = wrapper.find<HTMLInputElement>('.env-slider[data-key="sunIntensity"]')
    input.element.value = '3.5'
    await input.trigger('input')

    expect(store.environment.sunIntensity).toBe(3.5)
  })

  it('修改主光颜色写回 store', async () => {
    await expand()

    const input = wrapper.find<HTMLInputElement>('.env-color[data-key="sunColor"]')
    input.element.value = '#ff0000'
    await input.trigger('input')

    expect(store.environment.sunColor).toBe('#ff0000')
  })

  it('关闭雾开关写回 store，并禁用雾色与雾距输入', async () => {
    await expand()

    await wrapper.find('.env-fog-toggle').setValue(false)

    expect(store.environment.fogEnabled).toBe(false)
    expect(
      wrapper.find<HTMLInputElement>('.env-color[data-key="fogColor"]').element.disabled,
    ).toBe(true)
    expect(
      wrapper.find<HTMLInputElement>('.env-number[data-key="fogNear"]').element.disabled,
    ).toBe(true)
  })

  it('重置按钮恢复默认观感', async () => {
    store.setEnvironment({ sunIntensity: 3, background: '#223344' })
    await expand()

    await wrapper.find('.env-reset').trigger('click')

    expect(store.environment).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })
})
