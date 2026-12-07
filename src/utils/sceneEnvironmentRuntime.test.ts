import { describe, expect, it, vi } from 'vitest'
import { resolveEnvironment } from './sceneEnvironment'
import {
  syncSkyToEnvironment,
  TIME_TO_SKY_HOUR,
  WEATHER_TO_SKY,
} from './sceneEnvironmentRuntime'
import type { ViewportEnhancement } from './viewportEnhancement'

const createEnhancement = (): ViewportEnhancement =>
  ({
    setSkyTime: vi.fn(),
    setSkyWeather: vi.fn(),
    setSkyAzimuth: vi.fn(),
  }) as unknown as ViewportEnhancement

describe('环境运行时', () => {
  it('时段和天气有完整的天空映射', () => {
    expect(TIME_TO_SKY_HOUR.dawn).toBe(6.5)
    expect(TIME_TO_SKY_HOUR.night).toBe(22)
    expect(WEATHER_TO_SKY.clear).toBe('sunny')
    expect(WEATHER_TO_SKY.rain).toBe('rain')
    expect(WEATHER_TO_SKY.snow).toBe('snow')
  })

  it('同步天空：时间、天气、太阳方位来自同一份解析环境', () => {
    const enhancement = createEnhancement()
    const environment = resolveEnvironment({ timeOfDay: 'dusk', weather: 'rain' })
    syncSkyToEnvironment(enhancement, environment)
    expect(enhancement.setSkyTime).toHaveBeenCalledWith(18)
    expect(enhancement.setSkyWeather).toHaveBeenCalledWith('rain')
    expect(enhancement.setSkyAzimuth).toHaveBeenCalledWith(environment.sunAzimuth)
  })
})