import { describe, expect, it } from 'vitest'
import { computeEnvironmentSceneTransform } from './environmentScene'

describe('默认环境场景', () => {
  it('按场地边长缩放，并让场景底部贴地', () => {
    const transform = computeEnvironmentSceneTransform(
      { x: 10, y: 4, z: 20 },
      -2,
      40,
    )
    expect(transform.scale).toBeCloseTo((40 * 1.1) / 20)
    expect(transform.offsetY).toBeCloseTo(2 * transform.scale)
  })

  it('退化尺寸不会除零或产生 NaN', () => {
    const transform = computeEnvironmentSceneTransform(
      { x: 0, y: 0, z: 0 },
      0,
      20,
    )
    expect(Number.isFinite(transform.scale)).toBe(true)
    expect(Number.isFinite(transform.offsetY)).toBe(true)
  })
})