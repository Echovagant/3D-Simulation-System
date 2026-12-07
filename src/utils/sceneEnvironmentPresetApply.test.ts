import { describe, expect, it, vi } from 'vitest'
import { applySceneEnvironmentPreset } from './sceneEnvironmentPresetApply'

vi.mock('@/config/scenePresentation', () => ({
  SCENE_PRESENTATION: { hemiSky: 0xffffff, hemiGround: 0x222222 },
}))

const makeScene = () =>
  ({
    background: null as unknown,
    fog: null as import('three').Fog | null,
    environmentIntensity: 1,
    getObjectByName: vi.fn(() => undefined),
    add: vi.fn(),
  }) as unknown as import('three').Scene

describe('环境预设应用', () => {
  it('未知预设回退到 neutral；网格可关且网格线更淡', () => {
    const scene = makeScene()
    const grid = {
      visible: true,
      traverse: vi.fn(),
    }
    applySceneEnvironmentPreset(scene, 'not-a-preset', {
      worldSize: 40,
      grid: grid as never,
      gridVisible: false,
    })
    expect(scene.environmentIntensity).toBe(0.65)
    expect(grid.visible).toBe(false)
    expect(scene.fog).toBeDefined()
  })

  it('晴天与下雪的灯光/环境反射强度不同，雾距按 worldSize 换算', () => {
    const scene = makeScene()
    applySceneEnvironmentPreset(scene, 'snow', { worldSize: 20 })
    expect(scene.environmentIntensity).toBe(0.85)
    const snowFog = scene.fog as import('three').Fog
    expect(snowFog.near).toBeCloseTo(20 * 0.7)
    expect(snowFog.far).toBeCloseTo(20 * 2.2)

    applySceneEnvironmentPreset(scene, 'sunny', { worldSize: 20 })
    expect(scene.environmentIntensity).toBe(0.8)
    const sunnyFog = scene.fog as import('three').Fog
    expect(sunnyFog.near).toBeCloseTo(20 * 1.1)
    expect(sunnyFog.far).toBeCloseTo(20 * 3.0)
  })
})