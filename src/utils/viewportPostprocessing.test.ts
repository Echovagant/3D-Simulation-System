import { describe, expect, it, vi } from 'vitest'
import { createPostprocessing } from './viewportPostprocessing'

const composerAddPass = vi.fn()
const composerSetSize = vi.fn()
const composerRender = vi.fn()
const composerDispose = vi.fn()

vi.mock('three/examples/jsm/postprocessing/EffectComposer.js', () => ({
  EffectComposer: class {
    addPass = composerAddPass
    setSize = composerSetSize
    render = composerRender
    dispose = composerDispose
  },
}))
vi.mock('three/examples/jsm/postprocessing/RenderPass.js', () => ({ RenderPass: class {} }))
vi.mock('three/examples/jsm/postprocessing/OutputPass.js', () => ({ OutputPass: class {} }))

const smaaEnabled = vi.fn()
vi.mock('three/examples/jsm/postprocessing/SMAAPass.js', () => ({
  SMAAPass: class {
    enabled = true
  },
}))

const ssaoSetSize = vi.fn()
vi.mock('three/examples/jsm/postprocessing/SSAOPass.js', () => ({
  SSAOPass: class {
    kernelRadius = 0
    minDistance = 0
    maxDistance = 0
    enabled = true
    setSize = ssaoSetSize
  },
}))

describe('视口后处理', () => {
  it('默认只加 SMAA，不加 SSAO', () => {
    const handle = createPostprocessing({} as never, {} as never, {} as never)
    const passTypes = composerAddPass.mock.calls.map((call) => call[0].constructor.name)
    expect(passTypes).toContain('RenderPass')
    expect(passTypes).toContain('SMAAPass')
    expect(passTypes).toContain('OutputPass')
    expect(passTypes).not.toContain('SSAOPass')
    handle.dispose()
    expect(composerDispose).toHaveBeenCalled()
  })

  it('SSAO 开启时带上采样半径与距离参数', () => {
    composerAddPass.mockClear()
    const handle = createPostprocessing({} as never, {} as never, {} as never, {
      ssao: true,
      ssaoKernelRadius: 12,
      ssaoMinDistance: 0.002,
      ssaoMaxDistance: 0.2,
    })
    const ssao = composerAddPass.mock.calls.find((call) => call[0].constructor.name === 'SSAOPass')?.[0]
    expect(ssao).toBeDefined()
    expect(ssao.kernelRadius).toBe(12)
    expect(ssao.minDistance).toBe(0.002)
    expect(ssao.maxDistance).toBe(0.2)
    handle.setSize(800, 600)
    expect(composerSetSize).toHaveBeenCalledWith(800, 600)
    expect(ssaoSetSize).toHaveBeenCalledWith(800, 600)
  })

  it('SMAA 可独立关闭', () => {
    composerAddPass.mockClear()
    createPostprocessing({} as never, {} as never, {} as never, { smaa: false })
    const passTypes = composerAddPass.mock.calls.map((call) => call[0].constructor.name)
    expect(passTypes).not.toContain('SMAAPass')
  })
})