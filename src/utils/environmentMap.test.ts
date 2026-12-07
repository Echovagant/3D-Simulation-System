import { describe, expect, it, vi } from 'vitest'
import { applyEnvironmentMap } from './environmentMap'

const fromScene = vi.fn(() => ({ texture: { id: 'room-env' } }))
const fromEquirectangular = vi.fn(() => ({ texture: { id: 'hdri-env' } }))
const pmremDispose = vi.fn()

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  return {
    ...actual,
    PMREMGenerator: class {
      constructor() {}
      fromScene = fromScene
      fromEquirectangular = fromEquirectangular
      dispose = pmremDispose
    },
  }
})

vi.mock('three/examples/jsm/environments/RoomEnvironment.js', () => ({
  RoomEnvironment: class {
    traverse() {}
  },
}))

const loadAsync = vi.fn(async () => ({ dispose: vi.fn() }))
vi.mock('three/examples/jsm/loaders/RGBELoader.js', () => ({
  RGBELoader: class {
    loadAsync = loadAsync
  },
}))

const makeScene = () =>
  ({
    environment: null as unknown,
    environmentIntensity: 1,
  }) as unknown as import('three').Scene

describe('环境反射', () => {
  it('独立开关：enabled=false 时清空环境反射', async () => {
    const scene = makeScene()
    await applyEnvironmentMap(scene, {} as never, { enabled: false })
    expect(scene.environment).toBeNull()
    expect(fromScene).not.toHaveBeenCalled()
  })

  it('默认用 RoomEnvironment，设置环境贴图与强度', async () => {
    const scene = makeScene()
    await applyEnvironmentMap(scene, {} as never)
    expect(fromScene).toHaveBeenCalled()
    expect(scene.environment).toEqual({ id: 'room-env' })
    expect(scene.environmentIntensity).toBe(0.65)
    expect(pmremDispose).toHaveBeenCalled()
  })

  it('传 HDRI 时走 RGBELoader 与 fromEquirectangular', async () => {
    const scene = makeScene()
    await applyEnvironmentMap(scene, {} as never, { hdriUrl: '/assets/env.hdr', intensity: 0.8 })
    expect(loadAsync).toHaveBeenCalledWith('/assets/env.hdr')
    expect(fromEquirectangular).toHaveBeenCalled()
    expect(scene.environment).toEqual({ id: 'hdri-env' })
    expect(scene.environmentIntensity).toBe(0.8)
  })

  it('生成失败时回退为无环境反射，不阻断场景初始化', async () => {
    fromScene.mockImplementationOnce(() => {
      throw new Error('pmrem failed')
    })
    const scene = makeScene()
    await applyEnvironmentMap(scene, {} as never)
    expect(scene.environment).toBeNull()
  })
})