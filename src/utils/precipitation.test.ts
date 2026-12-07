import { describe, expect, it } from 'vitest'
import {
  PRECIPITATION_COUNTS,
  precipitationCountFor,
  wrapPrecipitationY,
} from './precipitation'

describe('雨雪粒子配置', () => {
  it('按质量档位给出雨/雪粒子数量，低档位更少', () => {
    expect(precipitationCountFor('rain', 'low')).toBe(PRECIPITATION_COUNTS.low.rain)
    expect(precipitationCountFor('rain', 'medium')).toBe(PRECIPITATION_COUNTS.medium.rain)
    expect(precipitationCountFor('snow', 'high')).toBe(PRECIPITATION_COUNTS.high.snow)
    expect(precipitationCountFor('rain', 'low')).toBeLessThan(precipitationCountFor('rain', 'high'))
  })

  it('粒子下落后低于 0 时回卷到顶部', () => {
    expect(wrapPrecipitationY(10, 1, 20)).toBeCloseTo(9)
    expect(wrapPrecipitationY(0.5, 1, 20)).toBeCloseTo(19.5)
    expect(wrapPrecipitationY(10, 25, 20)).toBeCloseTo(5)
  })

  it('回卷边界稳定：正好落到 0、静止、负位移都不出现负坐标', () => {
    expect(wrapPrecipitationY(0, 20, 20)).toBe(0)
    expect(wrapPrecipitationY(0, 0, 20)).toBe(0)
    expect(wrapPrecipitationY(5, -10, 20)).toBe(5)
    expect(Object.is(wrapPrecipitationY(0, 20, 20), -0)).toBe(false)
  })
})