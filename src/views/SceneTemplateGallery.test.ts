// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SceneTemplateGallery from './SceneTemplateGallery.vue'
import { SHOWCASE_SCENES } from '@/data/showcaseScenes'

/** PageHeader / RouterLink 与本用例无关，换成最小替身 */
const mountGallery = () =>
  mount(SceneTemplateGallery, {
    global: {
      stubs: {
        PageHeader: { template: '<header><slot /></header>' },
        RouterLink: { template: '<a><slot /></a>' },
      },
    },
  })

describe('SceneTemplateGallery 模板卡片', () => {
  it('每个精选场景一张卡片，并展示难度 / 标签 / 物体数 / 预计用时', () => {
    const wrapper = mountGallery()

    expect(wrapper.findAll('.template-card')).toHaveLength(SHOWCASE_SCENES.length)
    expect(wrapper.findAll('.template-difficulty')).toHaveLength(SHOWCASE_SCENES.length)
    expect(wrapper.findAll('.template-tag').length).toBeGreaterThan(0)

    const text = wrapper.text()
    expect(text).toContain('入门')
    expect(text).toContain('个物体')
    expect(text).toContain('分钟')
    // 原有的 AI / 手工徽标与打开入口不能被挤掉
    expect(text).toContain('AI 生成')
    expect(text).toContain('手工编排')
    expect(wrapper.text()).toContain('在编辑器中打开')
  })

  it('难度标记按场景数据渲染', () => {
    const wrapper = mountGallery()
    const levels = wrapper
      .findAll('.template-difficulty')
      .map((node) => node.attributes('data-level'))

    expect(levels).toEqual(SHOWCASE_SCENES.map((scene) => scene.difficulty))
  })
})
