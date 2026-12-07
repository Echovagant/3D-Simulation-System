import { beforeEach, describe, expect, it, vi } from 'vitest'
import { enhanceViewport } from './viewportEnhancement'

const {
  applyEnvironmentMap,
  cleanupEnvironment,
  createPostprocessing,
  postRender,
  postSetSize,
  postSetOptions,
  postDispose,
} = vi.hoisted(() => ({
  applyEnvironmentMap: vi.fn(),
  cleanupEnvironment: vi.fn(),
  createPostprocessing: vi.fn(),
  postRender: vi.fn(),
  postSetSize: vi.fn(),
  postSetOptions: vi.fn(),
  postDispose: vi.fn(),
}))

vi.mock('./environmentMap', () => ({ applyEnvironmentMap }))
vi.mock('./viewportPostprocessing', () => ({ createPostprocessing }))
vi.mock('./sceneEnvironmentPresetApply', () => ({ applySceneEnvironmentPreset: vi.fn() }))

describe('视口增强统一入口', () => {
  beforeEach(() => {
    applyEnvironmentMap.mockResolvedValue(cleanupEnvironment)
    createPostprocessing.mockReturnValue({
      render: postRender,
      setSize: postSetSize,
      setOptions: postSetOptions,
      dispose: postDispose,
    })
  })

  it('默认 medium 档位：环境反射开、SMAA 开、SSAO 关', async () => {
    const enhancement = await enhanceViewport({} as never, {} as never, {} as never)
    expect(applyEnvironmentMap).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ enabled: true }),
    )
    expect(createPostprocessing).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ smaa: true, ssao: false }),
    )
    enhancement.render()
    expect(postRender).toHaveBeenCalled()
    enhancement.setSize(800, 600)
    expect(postSetSize).toHaveBeenCalledWith(800, 600)
    enhancement.dispose()
    expect(cleanupEnvironment).toHaveBeenCalled()
    expect(postDispose).toHaveBeenCalled()
  })

  it('low 档位：环境反射与后处理都关；high 档位开 SSAO', async () => {
    await enhanceViewport({} as never, {} as never, {} as never, { quality: 'low' })
    expect(applyEnvironmentMap).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ enabled: false }),
    )
    expect(createPostprocessing).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ smaa: false, ssao: false }),
    )

    await enhanceViewport({} as never, {} as never, {} as never, { quality: 'high' })
    expect(createPostprocessing).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ smaa: true, ssao: true }),
    )
  })
})