import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSceneEditorStore } from './sceneEditorStore'
import {
  DEFAULT_SCENE_ENVIRONMENT,
  getEnvironmentPresetValues,
} from '@/utils/sceneEnvironment'

describe('场景编辑器的环境与灯光状态', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('初始为默认观感', () => {
    const store = useSceneEditorStore()
    expect(store.environment).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })

  it('setEnvironment 只覆盖给定字段，越界值收敛、非法值忽略', () => {
    const store = useSceneEditorStore()
    store.setEnvironment({ sunIntensity: 99, background: '蓝色', rimIntensity: 1.5 })

    expect(store.environment.sunIntensity).toBe(6)
    expect(store.environment.rimIntensity).toBe(1.5)
    // 非法颜色不写，保留原值
    expect(store.environment.background).toBe(DEFAULT_SCENE_ENVIRONMENT.background)
  })

  it('applyEnvironmentPreset 套用夜景预设', () => {
    const store = useSceneEditorStore()
    store.applyEnvironmentPreset('night')
    expect(store.environment).toEqual(getEnvironmentPresetValues('night'))
    expect(store.environment.preset).toBe('night')
  })

  it('resetEnvironment 回到默认观感', () => {
    const store = useSceneEditorStore()
    store.applyEnvironmentPreset('studio')
    store.resetEnvironment()
    expect(store.environment).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })

  it('非默认环境随场景文档保存并能读回', async () => {
    const store = useSceneEditorStore()
    store.setEnvironment({
      background: '#223344',
      fogEnabled: false,
      sunIntensity: 1.2,
      sunColor: '#ff8800',
    })

    const id = await store.saveScene('环境场景')
    const doc = JSON.parse(localStorage.getItem(`scene-${id}`) as string)
    expect(doc.environment).toMatchObject({
      background: '#223344',
      fogEnabled: false,
      sunIntensity: 1.2,
      sunColor: '#ff8800',
    })
    // 只写「与默认不同」的字段：默认雾距不落文档
    expect(doc.environment.fogNear).toBeUndefined()
    expect(doc.environment.preset).toBeUndefined()

    // 换成另一套灯光后再加载，读回的必须是文档里的那一套
    store.applyEnvironmentPreset('night')
    await store.loadScene(id)
    expect(store.environment.background).toBe('#223344')
    expect(store.environment.fogEnabled).toBe(false)
    expect(store.environment.sunIntensity).toBe(1.2)
    expect(store.environment.sunColor).toBe('#ff8800')
  })

  it('默认环境不写进文档（缺省不写）', async () => {
    const store = useSceneEditorStore()
    const id = await store.saveScene('默认环境')
    const doc = JSON.parse(localStorage.getItem(`scene-${id}`) as string)
    expect(doc.environment).toBeUndefined()
  })

  it('加载没有 environment 的旧文档时回到默认观感', async () => {
    const store = useSceneEditorStore()
    store.applyEnvironmentPreset('studio')

    await store.loadSceneDocument({
      id: 'legacy',
      name: '旧场景',
      createdAt: '2026-11-23T10:00:00.000Z',
      updatedAt: '2026-11-23T10:00:00.000Z',
      version: 1,
      objects: [],
    })

    expect(store.environment).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })

  it('清场（clearScene）时环境回默认', async () => {
    const store = useSceneEditorStore()
    store.applyEnvironmentPreset('night')

    // 加载空文档会走 clearScene
    await store.loadSceneDocument({
      id: 'blank',
      name: '空场景',
      createdAt: '2026-11-23T10:00:00.000Z',
      updatedAt: '2026-11-23T10:00:00.000Z',
      version: 1,
      objects: [],
    })

    expect(store.environment).toEqual(DEFAULT_SCENE_ENVIRONMENT)
  })
})
