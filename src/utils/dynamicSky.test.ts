import { describe, expect, it } from 'vitest'
import { computeSunDirection, SKY_PRESET_MAP } from './dynamicSky'

describe('动态天空', () => {
  it('正午太阳在上方，午夜在下方；清晨/黄昏接近地平线', () => {
    const noon = computeSunDirection(12)
    const night = computeSunDirection(0)
    const dawn = computeSunDirection(6.5)
    expect(noon.y).toBeCloseTo(1, 1)
    expect(night.y).toBeLessThan(0)
    expect(Math.abs(dawn.y)).toBeLessThan(0.2)
  })

  it('四个环境预设都有对应的时间/天气/太阳方位', () => {
    for (const preset of ['sunny', 'dawn', 'dusk', 'rain', 'snow']) {
      expect(SKY_PRESET_MAP[preset]).toBeDefined()
      expect(SKY_PRESET_MAP[preset].time).toBeGreaterThanOrEqual(0)
      expect(SKY_PRESET_MAP[preset].time).toBeLessThanOrEqual(24)
    }
  })
})