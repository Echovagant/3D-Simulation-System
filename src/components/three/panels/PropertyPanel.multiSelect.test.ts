import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import * as THREE from 'three'
import PropertyPanel from './PropertyPanel.vue'
import { useSceneEditorStore } from '@/stores/sceneEditorStore'

const makeMesh = (x: number) => {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  )
  mesh.position.set(x, 0.5, 0)
  return mesh
}

const addCube = (store: ReturnType<typeof useSceneEditorStore>, uuid: string, x: number) => {
  store.addObject({
    uuid,
    name: uuid,
    type: 'cube',
    position: { x, y: 0.5, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    threeObject: makeMesh(x),
  })
}

describe('PropertyPanel 多选工具条', () => {
  let wrapper: VueWrapper
  let store: ReturnType<typeof useSceneEditorStore>

  beforeEach(async () => {
    setActivePinia(createPinia())
    store = useSceneEditorStore()
    addCube(store, 'u1', -2)
    addCube(store, 'u2', 2)
    store.setSelection(['u1', 'u2'])

    wrapper = mount(PropertyPanel)
    await nextTick()
  })

  it('显示「已选 N 个」与 9 个对齐动作，不再显示单对象表单', () => {
    expect(wrapper.text()).toContain('已选 2 个')
    expect(wrapper.findAll('.align-button')).toHaveLength(9)
    expect(wrapper.findAll('.align-row')).toHaveLength(3)
    expect(wrapper.text()).toContain('退出多选')
    expect(wrapper.text()).not.toContain('属性编辑')
  })

  it('分组按钮给两个对象写同一个 groupId', async () => {
    const buttons = wrapper.findAll('.multi-actions button')
    await buttons[0].trigger('click')

    expect(store.objects[0].groupId).toBeTruthy()
    expect(store.objects[0].groupId).toBe(store.objects[1].groupId)
  })

  it('取消分组按钮清空 groupId', async () => {
    store.groupSelected()
    await nextTick()

    const buttons = wrapper.findAll('.multi-actions button')
    await buttons[1].trigger('click')

    expect(store.objects.every((obj) => !obj.groupId)).toBe(true)
  })

  it('删除按钮移除全部选中对象', async () => {
    const buttons = wrapper.findAll('.multi-actions button')
    await buttons[2].trigger('click')

    expect(store.objects).toHaveLength(0)
    expect(store.selectedObjectUuids).toEqual([])
  })

  it('点对齐按钮移动对象并记入历史', async () => {
    // X 轴第一行是「最小」
    const buttons = wrapper.findAll('.align-button')
    await buttons[0].trigger('click')

    expect(store.objects.map((obj) => obj.position.x)).toEqual([-2, -2])
    expect(store.canUndo).toBe(true)
  })
})

describe('PropertyPanel 对象列表的多选', () => {
  it('Ctrl 点击列表项累加选择', async () => {
    setActivePinia(createPinia())
    const store = useSceneEditorStore()
    addCube(store, 'u1', -2)
    addCube(store, 'u2', 2)

    const wrapper = mount(PropertyPanel)
    await nextTick()

    const rows = wrapper.findAll('.object-row')
    await rows[0].trigger('click')
    expect(store.selectedObjectUuids).toEqual(['u1'])

    await rows[1].trigger('click', { ctrlKey: true })
    expect(store.selectedObjectUuids).toEqual(['u1', 'u2'])
    expect(wrapper.text()).toContain('已选 2 个')
  })
})
