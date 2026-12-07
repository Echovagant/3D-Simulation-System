import { describe, expect, it } from 'vitest'
import { MATERIAL_PRESETS, SCENE_PRESENTATION } from './scenePresentation'

describe('材质质量分档', () => {
  it('基础档与全局默认口径一致；金属/哑光/智能体各有明确区分', () => {
    expect(MATERIAL_PRESETS.basic.metalness).toBe(SCENE_PRESENTATION.materialMetalness)
    expect(MATERIAL_PRESETS.basic.roughness).toBe(SCENE_PRESENTATION.materialRoughness)
    expect(MATERIAL_PRESETS.metal.metalness).toBeGreaterThan(MATERIAL_PRESETS.basic.metalness)
    expect(MATERIAL_PRESETS.matte.roughness).toBeGreaterThan(MATERIAL_PRESETS.basic.roughness)
    expect(MATERIAL_PRESETS.agent.metalness).toBeGreaterThan(MATERIAL_PRESETS.basic.metalness)
  })
})