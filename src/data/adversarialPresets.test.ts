import { describe, expect, it } from 'vitest'
import { simulationPresets } from './simulationPresets'
import { SHOWCASE_SCENES } from './showcaseScenes'
import { normalizeSceneDocument } from '@/utils/sceneDocument'

/**
 * 「双刚体对抗 · 推挤」的完整性回归：
 * 预设必须能被实验室加载，场景模板必须能被编辑器打开。
 */
const PRESET_ID = 'adversarial-push'

describe('对抗预设 —— 双刚体对抗 · 推挤', () => {
  const preset = simulationPresets.find((entry) => entry.id === PRESET_ID)

  it('预设存在，且 id 在整个目录里唯一', () => {
    expect(preset, '缺少对抗预设').toBeTruthy()
    const ids = simulationPresets.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('物体非空，形状与物理字段合法', () => {
    expect(preset).toBeTruthy()
    const objects = preset!.scene.objects
    expect(objects.length).toBeGreaterThan(0)

    for (const object of objects) {
      expect(['box', 'sphere', 'cylinder']).toContain(object.type)
      expect(object.name.trim().length).toBeGreaterThan(0)
      expect(['static', 'dynamic', 'kinematic']).toContain(object.physics.type)
      expect(object.physics.mass).toBeGreaterThanOrEqual(0)
      expect(object.physics.friction).toBeGreaterThanOrEqual(0)
      expect(object.physics.friction).toBeLessThanOrEqual(1)
      expect(object.physics.restitution).toBeGreaterThanOrEqual(0)
      expect(object.physics.restitution).toBeLessThanOrEqual(1)
      for (const value of [
        object.position.x,
        object.position.y,
        object.position.z,
        object.scale.x,
        object.scale.y,
        object.scale.z,
      ]) {
        expect(Number.isFinite(value)).toBe(true)
      }
    }
  })

  it('有一个固定地面与两个相向的动态刚体，且质量 / 摩擦不同', () => {
    expect(preset).toBeTruthy()
    const objects = preset!.scene.objects

    const dynamics = objects.filter((object) => object.physics.type === 'dynamic')
    expect(dynamics.length).toBe(2)
    expect(objects.some((object) => object.physics.type === 'static')).toBe(true)

    // 质量与摩擦都不同：推挤结果才不对称
    expect(dynamics[0].physics.mass).not.toBe(dynamics[1].physics.mass)
    expect(dynamics[0].physics.friction).not.toBe(dynamics[1].physics.friction)

    // 一左一右，初始位置相向
    const xs = dynamics.map((object) => object.position.x).sort((a, b) => a - b)
    expect(xs[0]).toBeLessThan(0)
    expect(xs[1]).toBeGreaterThan(0)
  })

  it('带实验说明与作业题（说明卡不能空着）', () => {
    expect(preset?.experiment).toBeTruthy()
    expect(preset!.experiment!.purpose.length).toBeGreaterThan(4)
    expect(preset!.experiment!.observations.length).toBeGreaterThan(0)
    expect(preset!.experiment!.assignments?.length ?? 0).toBeGreaterThan(0)
  })
})

describe('对抗场景模板 —— 双刚体对抗 · 推挤', () => {
  const scene = SHOWCASE_SCENES.find((entry) => entry.id === `showcase-${PRESET_ID}`)

  it('模板存在，标签含「对抗」「动量」，难度为进阶', () => {
    expect(scene, '缺少对抗场景模板').toBeTruthy()
    expect(scene!.tags).toEqual(expect.arrayContaining(['对抗', '动量']))
    expect(scene!.difficulty).toBe('进阶')
  })

  it('场景文档能通过导入校验，且同时含静态结构与动态刚体', () => {
    expect(scene).toBeTruthy()
    const parsed = normalizeSceneDocument(scene!.document)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const types = parsed.document.objects.map((object) => object.physics?.type)
    expect(types).toContain('static')
    expect(types).toContain('dynamic')
  })
})
