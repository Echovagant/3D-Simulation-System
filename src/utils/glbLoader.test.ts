import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearGlbCache, loadGlbModel } from './glbLoader'

const loadAsync = vi.fn()
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    loadAsync = loadAsync
  },
}))

describe('GLB 模型加载', () => {
  beforeEach(() => {
    clearGlbCache()
    loadAsync.mockReset()
  })

  it('同一 URL 只下载/解析一次，返回值是克隆', async () => {
    const scene = { clone: vi.fn(() => ({ id: 'clone' })) }
    loadAsync.mockResolvedValue({ scene })
    const first = await loadGlbModel('/assets/models/characters/robot.glb')
    const second = await loadGlbModel('/assets/models/characters/robot.glb')
    expect(loadAsync).toHaveBeenCalledTimes(1)
    expect(scene.clone).toHaveBeenCalledTimes(2)
    expect(first).not.toBe(second)
  })

  it('加载失败会清掉缓存，允许重试', async () => {
    loadAsync.mockRejectedValueOnce(new Error('404'))
    await expect(loadGlbModel('/bad.glb')).rejects.toThrow('404')
    loadAsync.mockResolvedValueOnce({ scene: { clone: vi.fn(() => ({})) } })
    await loadGlbModel('/bad.glb')
    expect(loadAsync).toHaveBeenCalledTimes(2)
  })
})