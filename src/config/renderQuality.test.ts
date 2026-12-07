import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RENDER_QUALITY,
  FRAME_RATE_PRESETS,
  RENDER_QUALITY_PRESETS,
  degradeQuality,
} from './renderQuality'

describe('渲染质量档位', () => {
  it('默认档位是 medium；三档参数完整且逐级增强', () => {
    expect(DEFAULT_RENDER_QUALITY).toBe('medium')
    const low = RENDER_QUALITY_PRESETS.low
    const medium = RENDER_QUALITY_PRESETS.medium
    const high = RENDER_QUALITY_PRESETS.high
    expect(low.maxPixelRatio).toBeLessThan(medium.maxPixelRatio)
    expect(medium.maxPixelRatio).toBeLessThan(high.maxPixelRatio)
    expect(low.environment).toBe(false)
    expect(medium.environment).toBe(true)
    expect(medium.smaa).toBe(true)
    expect(medium.contactShadows).toBe(true)
    expect(medium.ssao).toBe(false)
    expect(high.ssao).toBe(true)
  })

  it('帧率档位的帧时间预算正确：60→16.67ms，90→11.11ms，120→8.33ms', () => {
    expect(FRAME_RATE_PRESETS.balanced.frameTimeMs).toBeCloseTo(16.67, 2)
    expect(FRAME_RATE_PRESETS.smooth.frameTimeMs).toBeCloseTo(11.11, 2)
    expect(FRAME_RATE_PRESETS.performance.frameTimeMs).toBeCloseTo(8.33, 2)
  })

  it('超预算时按 high → medium → low 降级，最低档后不再降', () => {
    expect(degradeQuality('high')).toBe('medium')
    expect(degradeQuality('medium')).toBe('low')
    expect(degradeQuality('low')).toBeNull()
  })
})