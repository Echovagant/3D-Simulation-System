import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCENE_ENVIRONMENT_PRESET,
  SCENE_ENVIRONMENT_PRESETS,
} from './sceneEnvironmentPresets'

describe('场景环境预设', () => {
  it('六个预设齐全，默认是 neutral', () => {
    expect(DEFAULT_SCENE_ENVIRONMENT_PRESET).toBe('neutral')
    expect(Object.keys(SCENE_ENVIRONMENT_PRESETS).sort()).toEqual([
      'dawn',
      'dusk',
      'neutral',
      'rain',
      'snow',
      'sunny',
    ])
  })

  it('每个预设都带背景、雾、灯光、地面与环境反射强度，且数值在可用范围', () => {
    for (const preset of Object.values(SCENE_ENVIRONMENT_PRESETS)) {
      expect(preset.background.top).toMatch(/^#[0-9a-f]{6}$/i)
      expect(preset.background.middle).toMatch(/^#[0-9a-f]{6}$/i)
      expect(preset.background.bottom).toMatch(/^#[0-9a-f]{6}$/i)
      expect(preset.fog.nearFactor).toBeGreaterThan(0)
      expect(preset.fog.farFactor).toBeGreaterThan(preset.fog.nearFactor)
      expect(preset.lights.keyIntensity).toBeGreaterThan(0)
      expect(preset.lights.ambientIntensity).toBeGreaterThan(0)
      expect(preset.ground.roughness).toBeGreaterThan(0)
      expect(preset.environmentIntensity).toBeGreaterThan(0)
    }
  })
})