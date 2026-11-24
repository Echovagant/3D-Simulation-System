import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCENE_ENVIRONMENT,
  SCENE_ENVIRONMENT_PRESETS,
  diffSceneEnvironment,
  getEnvironmentPresetValues,
  isDefaultSceneEnvironment,
  normalizeSceneEnvironment,
  resolveEnvironment,
} from './sceneEnvironment'
import { SCENE_PRESENTATION } from '@/config/scenePresentation'

describe('环境默认值', () => {
  it('与 scenePresentation 的现有观感对齐', () => {
    expect(DEFAULT_SCENE_ENVIRONMENT.background).toBe('#121820')
    expect(DEFAULT_SCENE_ENVIRONMENT.fogEnabled).toBe(true)
    expect(DEFAULT_SCENE_ENVIRONMENT.fogNear).toBe(36)
    expect(DEFAULT_SCENE_ENVIRONMENT.fogFar).toBe(104)
    expect(DEFAULT_SCENE_ENVIRONMENT.ambientIntensity).toBe(
      SCENE_PRESENTATION.ambientIntensity,
    )
    expect(DEFAULT_SCENE_ENVIRONMENT.sunIntensity).toBe(SCENE_PRESENTATION.keyIntensity)
    expect(DEFAULT_SCENE_ENVIRONMENT.sunColor).toBe('#fff1dc')
    expect(DEFAULT_SCENE_ENVIRONMENT.fillIntensity).toBe(
      SCENE_PRESENTATION.fillIntensity,
    )
    expect(DEFAULT_SCENE_ENVIRONMENT.rimIntensity).toBe(SCENE_PRESENTATION.rimIntensity)
    expect(DEFAULT_SCENE_ENVIRONMENT.preset).toBe('neutral')
  })

  it('resolveEnvironment 无输入时返回完整默认值', () => {
    expect(resolveEnvironment()).toEqual(DEFAULT_SCENE_ENVIRONMENT)
    expect(resolveEnvironment(null)).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })
})

describe('环境预设', () => {
  it('三套预设：中性 / 工作室 / 夜景', () => {
    expect(SCENE_ENVIRONMENT_PRESETS.map((preset) => preset.id)).toEqual([
      'neutral',
      'studio',
      'night',
    ])
  })

  it('中性预设等于默认观感', () => {
    expect(getEnvironmentPresetValues('neutral')).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })

  it('工作室预设：更亮的主光、无雾、偏白主光', () => {
    const studio = getEnvironmentPresetValues('studio')
    expect(studio.preset).toBe('studio')
    expect(studio.fogEnabled).toBe(false)
    expect(studio.sunIntensity).toBeGreaterThan(DEFAULT_SCENE_ENVIRONMENT.sunIntensity)
    expect(studio.sunColor).toBe('#ffffff')
  })

  it('夜景预设：深背景、冷主光、强轮廓光', () => {
    const night = getEnvironmentPresetValues('night')
    expect(night.preset).toBe('night')
    expect(night.background).toBe('#070a10')
    expect(night.sunIntensity).toBeLessThan(DEFAULT_SCENE_ENVIRONMENT.sunIntensity)
    expect(night.sunColor).toBe('#b9d0ff')
    expect(night.rimIntensity).toBeGreaterThan(DEFAULT_SCENE_ENVIRONMENT.rimIntensity)
  })
})

describe('normalizeSceneEnvironment', () => {
  it('颜色统一成小写 #rrggbb，非法颜色丢弃', () => {
    const normalized = normalizeSceneEnvironment({
      background: '#AABBCC',
      sunColor: 'red',
      fogColor: '#12',
    })
    expect(normalized.background).toBe('#aabbcc')
    expect(normalized.sunColor).toBeUndefined()
    expect(normalized.fogColor).toBeUndefined()
  })

  it('强度与雾距收敛到合法区间', () => {
    const normalized = normalizeSceneEnvironment({
      ambientIntensity: 99,
      sunIntensity: -5,
      fillIntensity: Number.NaN,
      rimIntensity: 2.5,
      fogNear: -20,
      fogFar: 5000,
    })
    expect(normalized.ambientIntensity).toBe(4)
    expect(normalized.sunIntensity).toBe(0)
    expect(normalized.fillIntensity).toBeUndefined()
    expect(normalized.rimIntensity).toBe(2.5)
    expect(normalized.fogNear).toBe(0)
    expect(normalized.fogFar).toBe(1000)
  })

  it('不认识的预设与雾开关类型被丢弃', () => {
    const normalized = normalizeSceneEnvironment({ preset: 'sunset', fogEnabled: 'yes' })
    expect(normalized.preset).toBeUndefined()
    expect(normalized.fogEnabled).toBeUndefined()
  })

  it('非对象输入返回空对象，而不是抛错', () => {
    expect(normalizeSceneEnvironment(undefined)).toEqual({})
    expect(normalizeSceneEnvironment('环境')).toEqual({})
    expect(normalizeSceneEnvironment([1, 2, 3])).toEqual({})
  })
})

describe('resolveEnvironment', () => {
  it('只覆盖给定字段，其余沿用默认值', () => {
    const resolved = resolveEnvironment({ ambientIntensity: 1, sunColor: '#FF0000' })
    expect(resolved.ambientIntensity).toBe(1)
    expect(resolved.sunColor).toBe('#ff0000')
    expect(resolved.sunIntensity).toBe(DEFAULT_SCENE_ENVIRONMENT.sunIntensity)
    expect(resolved.background).toBe(DEFAULT_SCENE_ENVIRONMENT.background)
  })

  it('雾终点不大于起点时把 far 推到 near 之后', () => {
    const resolved = resolveEnvironment({ fogNear: 30, fogFar: 10 })
    expect(resolved.fogNear).toBe(30)
    expect(resolved.fogFar).toBe(31)
  })
})

describe('isDefaultSceneEnvironment', () => {
  it('默认值与空输入都算默认', () => {
    expect(isDefaultSceneEnvironment()).toBe(true)
    expect(isDefaultSceneEnvironment(DEFAULT_SCENE_ENVIRONMENT)).toBe(true)
  })

  it('改动任意一项就不再算默认', () => {
    expect(isDefaultSceneEnvironment({ sunIntensity: 1 })).toBe(false)
    expect(isDefaultSceneEnvironment({ fogEnabled: false })).toBe(false)
  })
})

describe('diffSceneEnvironment', () => {
  it('默认环境没有差异字段', () => {
    expect(diffSceneEnvironment()).toEqual({})
    expect(diffSceneEnvironment(DEFAULT_SCENE_ENVIRONMENT)).toEqual({})
  })

  it('只保留与默认不同的字段', () => {
    expect(diffSceneEnvironment({ sunIntensity: 1.2, background: '#223344' })).toEqual({
      background: '#223344',
      sunIntensity: 1.2,
    })
  })
})
