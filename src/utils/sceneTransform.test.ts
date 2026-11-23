import { describe, expect, it } from 'vitest'
import { applyPivotDelta, type TransformTriple } from './sceneTransform'

const transform = (
  position: [number, number, number] = [0, 0, 0],
  rotation: [number, number, number] = [0, 0, 0],
  scale: [number, number, number] = [1, 1, 1],
): TransformTriple => ({
  position: { x: position[0], y: position[1], z: position[2] },
  rotation: { x: rotation[0], y: rotation[1], z: rotation[2] },
  scale: { x: scale[0], y: scale[1], z: scale[2] },
})

describe('applyPivotDelta 移动', () => {
  it('pivot 平移多少，每个对象就平移多少', () => {
    const items = [transform([1, 2, 3]), transform([0, 0, 0])]
    const start = transform([0, 0, 0])
    const now = transform([2, 0, -1])

    const result = applyPivotDelta(items, start, now, 'translate')

    expect(result[0].position).toEqual({ x: 3, y: 2, z: 2 })
    expect(result[1].position).toEqual({ x: 2, y: 0, z: -1 })
    // 移动不改旋转与缩放
    expect(result[0].rotation).toEqual(items[0].rotation)
    expect(result[0].scale).toEqual(items[0].scale)
  })

  it('空集合返回空数组', () => {
    expect(applyPivotDelta([], transform(), transform([1, 0, 0]), 'translate')).toEqual([])
  })
})

describe('applyPivotDelta 旋转', () => {
  it('绕 pivot 的 Y 轴转 90°：位置绕 pivot 转动，对象自身旋转叠加同一 delta', () => {
    // 对象在 pivot 正 X 方向 1 米处
    const items = [transform([1, 0, 0])]
    const start = transform([0, 0, 0])
    const now = transform([0, 0, 0], [0, Math.PI / 2, 0])

    const result = applyPivotDelta(items, start, now, 'rotate')

    // 绕 Y 轴 +90°：+X 方向转到 −Z 方向
    expect(result[0].position.x).toBeCloseTo(0)
    expect(result[0].position.y).toBeCloseTo(0)
    expect(result[0].position.z).toBeCloseTo(-1)
    expect(result[0].rotation.y).toBeCloseTo(Math.PI / 2)
    // 缩放不受旋转影响
    expect(result[0].scale).toEqual({ x: 1, y: 1, z: 1 })
  })

  it('pivot 没有转动时，对象位置与朝向保持不变', () => {
    const items = [transform([1, 2, 3], [0.2, 0.3, 0.4])]
    const result = applyPivotDelta(items, transform([0, 0, 0]), transform([0, 0, 0]), 'rotate')

    expect(result[0].position.x).toBeCloseTo(1)
    expect(result[0].position.y).toBeCloseTo(2)
    expect(result[0].position.z).toBeCloseTo(3)
    expect(result[0].rotation.x).toBeCloseTo(0.2)
    expect(result[0].rotation.y).toBeCloseTo(0.3)
    expect(result[0].rotation.z).toBeCloseTo(0.4)
  })
})

describe('applyPivotDelta 缩放（多选等比）', () => {
  it('pivot 放大 2 倍：位置相对 pivot 同步放大，对象缩放也乘 2', () => {
    const items = [transform([2, 0, 0])]
    const start = transform([0, 0, 0])
    const now = transform([0, 0, 0], [0, 0, 0], [2, 2, 2])

    const result = applyPivotDelta(items, start, now, 'scale')

    expect(result[0].position.x).toBeCloseTo(4)
    expect(result[0].scale).toEqual({ x: 2, y: 2, z: 2 })
  })

  it('单轴缩放取三轴比例的平均值（多选等比）', () => {
    const items = [transform([1, 0, 0])]
    const start = transform([0, 0, 0])
    const now = transform([0, 0, 0], [0, 0, 0], [4, 1, 1])

    const result = applyPivotDelta(items, start, now, 'scale')

    // (4 + 1 + 1) / 3 = 2
    expect(result[0].position.x).toBeCloseTo(2)
    expect(result[0].scale.x).toBeCloseTo(2)
  })
})
