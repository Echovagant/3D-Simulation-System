import { describe, expect, it } from 'vitest'
import {
  computeAlignOffsets,
  resolveAlignTarget,
  type AlignBox,
} from './sceneAlign'

const box = (minX: number, maxX: number, y = 0, z = 0): AlignBox => ({
  min: { x: minX, y, z },
  max: { x: maxX, y: y + 1, z: z + 1 },
})

describe('sceneAlign 对齐目标', () => {
  it('min / max / center 分别取整体最小、最大与中轴', () => {
    const boxes = [box(-3, -1), box(2, 4)]
    expect(resolveAlignTarget(boxes, 'x', 'min')).toBe(-3)
    expect(resolveAlignTarget(boxes, 'x', 'max')).toBe(4)
    expect(resolveAlignTarget(boxes, 'x', 'center')).toBe(0.5)
  })

  it('空列表返回 0，不抛错', () => {
    expect(resolveAlignTarget([], 'x', 'min')).toBe(0)
  })
})

describe('sceneAlign 位移计算', () => {
  it('按最小边对齐：所有对象的最小 X 落到整体最小值', () => {
    const boxes = [box(-3, -1), box(2, 4)]
    const offsets = computeAlignOffsets(boxes, 'x', 'min')

    expect(offsets[0]).toEqual({ x: 0, y: 0, z: 0 })
    expect(offsets[1]).toEqual({ x: -5, y: 0, z: 0 })
  })

  it('按最大边对齐：所有对象的最大 X 落到整体最大值', () => {
    const boxes = [box(-3, -1), box(2, 4)]
    const offsets = computeAlignOffsets(boxes, 'x', 'max')

    expect(offsets[0].x).toBe(5)
    expect(offsets[1].x).toBe(0)
  })

  it('居中：每个对象的中点对齐整体中轴', () => {
    const boxes = [box(-3, -1), box(2, 4)]
    const offsets = computeAlignOffsets(boxes, 'x', 'center')

    expect(offsets[0].x).toBeCloseTo(2.5)
    expect(offsets[1].x).toBeCloseTo(-2.5)
  })

  it('只影响指定轴，其余轴位移为 0', () => {
    const boxes = [box(0, 1, 0, 0), box(0, 1, 4, 8)]
    const offsets = computeAlignOffsets(boxes, 'y', 'min')

    expect(offsets[0].x).toBe(0)
    expect(offsets[0].y).toBeCloseTo(0)
    expect(offsets[0].z).toBe(0)
    expect(offsets[1].x).toBe(0)
    expect(offsets[1].y).toBeCloseTo(-4)
    expect(offsets[1].z).toBe(0)
  })

  it('单个对象总是位移 0（目标就是它自己）', () => {
    const offsets = computeAlignOffsets([box(-2, 3, 5, 7)], 'z', 'max')
    expect(offsets[0]).toEqual({ x: 0, y: 0, z: 0 })
  })
})
