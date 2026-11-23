import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import * as THREE from 'three'
import { useSceneEditorStore } from './sceneEditorStore'

/**
 * 多选 / 分组 / 对齐。
 *
 * 这里只测 store 的数据契约：选中集合、groupId 的写读、对齐后的位置与
 * 初始变换账本、以及撤销。3D 高亮与 gizmo 指针交互由组件测试覆盖。
 */

const makeMesh = (x = 0, y = 0.5, z = 0): THREE.Mesh => {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  )
  mesh.position.set(x, y, z)
  return mesh
}

const addCube = (
  store: ReturnType<typeof useSceneEditorStore>,
  uuid: string,
  position: { x: number; y: number; z: number },
  groupId?: string,
) => {
  const mesh = makeMesh(position.x, position.y, position.z)
  store.addObject({
    uuid,
    name: uuid,
    type: 'cube',
    position,
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
    threeObject: mesh,
    ...(groupId ? { groupId } : {}),
  })
  return mesh
}

describe('store 多选', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('单选写入 selectedObjectUuids；additive 切换增减，主选中跟着走', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })

    store.setSelectedObject('u1')
    expect(store.selectedObjectUuids).toEqual(['u1'])
    expect(store.selectedObjectUuid).toBe('u1')

    store.setSelectedObject('u2', { additive: true })
    expect(store.selectedObjectUuids).toEqual(['u1', 'u2'])
    expect(store.selectedObjectUuid).toBe('u2')

    // 再点一次同一个对象 = 取消它
    store.setSelectedObject('u2', { additive: true })
    expect(store.selectedObjectUuids).toEqual(['u1'])
    expect(store.selectedObjectUuid).toBe('u1')
  })

  it('点击空白清空选择', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    store.setSelectedObject('u1')

    store.setSelectedObject(null)

    expect(store.selectedObjectUuids).toEqual([])
    expect(store.selectedObject).toBeNull()
  })

  it('退出多选收敛到主选中对象', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])

    store.exitMultiSelection()

    expect(store.selectedObjectUuids).toEqual(['u1'])
    expect(store.selectedObjectUuid).toBe('u1')
  })
})

describe('store 逻辑分组', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('选中组内任一成员时自动选中整组', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 }, 'g1')
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 }, 'g1')
    addCube(store, 'u3', { x: 4, y: 0.5, z: 0 })

    store.setSelectedObject('u2')

    expect(store.selectedObjectUuids).toEqual(['u1', 'u2'])
    expect(store.selectedObjectUuid).toBe('u2')
  })

  it('分组给所有选中对象写同一个 groupId，取消分组清空它', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])

    const groupId = store.groupSelected()
    expect(groupId).toBeTruthy()
    expect(store.objects.map((obj) => obj.groupId)).toEqual([groupId, groupId])

    expect(store.ungroupSelected()).toBe(true)
    expect(store.objects.every((obj) => !obj.groupId)).toBe(true)
  })

  it('少于两个对象不能分组', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    store.setSelectedObject('u1')

    expect(store.groupSelected()).toBeNull()
  })

  it('分组可撤销，撤销后 groupId 回到未分组', async () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])
    store.groupSelected()
    expect(store.objects[0].groupId).toBeTruthy()

    expect(await store.undo()).toBe(true)

    expect(store.objects).toHaveLength(2)
    expect(store.objects.every((obj) => !obj.groupId)).toBe(true)
  })

  it('删除组内成员时，其余成员保留 groupId', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 }, 'g1')
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 }, 'g1')

    store.removeObject('u1')

    expect(store.objects).toHaveLength(1)
    expect(store.objects[0].groupId).toBe('g1')
  })
})

describe('store 对齐', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('X 轴最小对齐：两个 1 米方块的最小边对齐到整体最小值', () => {
    const store = useSceneEditorStore()
    const first = addCube(store, 'u1', { x: -2, y: 0.5, z: 0 })
    const second = addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])

    expect(store.alignSelected('x', 'min')).toBe(true)

    // 第一个不动，第二个从 2 移到 -2
    expect(first.position.x).toBeCloseTo(-2)
    expect(second.position.x).toBeCloseTo(-2)
    expect(store.objects[1].position.x).toBeCloseTo(-2)
  })

  it('对齐会更新初始变换账本（重置模拟回到对齐后的位置）', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: -2, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])
    store.alignSelected('x', 'min')

    const events: CustomEvent[] = []
    const handler = (event: Event) => events.push(event as CustomEvent)
    window.addEventListener('update-transform', handler)
    store.resetSimulation()
    window.removeEventListener('update-transform', handler)

    const positions = events.map((event) => event.detail.transform.position.x)
    expect(positions).toHaveLength(2)
    positions.forEach((x) => expect(x).toBeCloseTo(-2))
  })

  it('对齐记一次历史，撤销后位置恢复', async () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: -2, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u2'])

    store.alignSelected('x', 'min')
    expect(store.canUndo).toBe(true)

    expect(await store.undo()).toBe(true)
    const positions = store.objects.map((obj) => obj.position.x).sort((a, b) => a - b)
    expect(positions[0]).toBeCloseTo(-2)
    expect(positions[1]).toBeCloseTo(2)
  })

  it('只有一个对象时对齐返回 false，不改历史', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    store.setSelectedObject('u1')

    expect(store.alignSelected('y', 'center')).toBe(false)
    expect(store.canUndo).toBe(false)
  })
})

describe('store 批量删除', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('removeSelectedObjects 删除全部选中对象', () => {
    const store = useSceneEditorStore()
    addCube(store, 'u1', { x: 0, y: 0.5, z: 0 })
    addCube(store, 'u2', { x: 2, y: 0.5, z: 0 })
    addCube(store, 'u3', { x: 4, y: 0.5, z: 0 })
    store.setSelection(['u1', 'u3'])

    store.removeSelectedObjects()

    expect(store.objects.map((obj) => obj.uuid)).toEqual(['u2'])
    expect(store.selectedObjectUuids).toEqual([])
  })
})
