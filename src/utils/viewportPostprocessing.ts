/**
 * 视口后处理：SMAA 抗锯齿 + 可选 SSAO（环境光遮蔽）。
 *
 * 选择 SSAO 而不是「ContactShadows」的原因：原生 Three.js 没有现成的
 * ContactShadows 对象（那是 @react-three/drei 的概念），而 SSAO 与 SMAA
 * 可以共享同一条 EffectComposer 后处理链，改动与维护成本最低。
 *
 * SSAO 与 SMAA 都可独立开关；都不开时调用方应直接 renderer.render，
 * 不要走空的后处理链。
 */
import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js'
import { SSAOPass } from 'three/examples/jsm/postprocessing/SSAOPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'

export interface PostprocessingOptions {
  /** SMAA 抗锯齿；默认 true */
  smaa?: boolean
  /** SSAO 环境光遮蔽；默认 false（性能开销大，只有高档位才开） */
  ssao?: boolean
  /** SSAO 采样半径，默认 8 */
  ssaoKernelRadius?: number
  /** SSAO 最小/最大距离，控制暗部范围 */
  ssaoMinDistance?: number
  ssaoMaxDistance?: number
}

export interface PostprocessingHandle {
  /** 渲染一帧；调用方用它替代 renderer.render */
  render: () => void
  /** 尺寸变化时同步 composer 与 SSAO 的分辨率 */
  setSize: (width: number, height: number) => void
  /** 运行时切换 SSAO/SMAA，不重建整条链 */
  setOptions: (options: PostprocessingOptions) => void
  dispose: () => void
}

export const createPostprocessing = (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: PostprocessingOptions = {},
): PostprocessingHandle => {
  try {
    const composer = new EffectComposer(renderer)
    composer.addPass(new RenderPass(scene, camera))

    let ssaoPass: SSAOPass | null = null
    if (options.ssao) {
      ssaoPass = new SSAOPass(scene, camera, window.innerWidth, window.innerHeight)
      ssaoPass.kernelRadius = options.ssaoKernelRadius ?? 8
      ssaoPass.minDistance = options.ssaoMinDistance ?? 0.005
      ssaoPass.maxDistance = options.ssaoMaxDistance ?? 0.1
      composer.addPass(ssaoPass)
    }

    let smaaPass: SMAAPass | null = null
    if (options.smaa !== false) {
      smaaPass = new SMAAPass()
      composer.addPass(smaaPass)
    }

    // ⚠️ 后处理链必须带 OutputPass：否则 renderer 的 sRGB 与 ACES 色调映射
    // 不会作用到最终输出，画面会明显变暗/发黑（就是你截图里那种「几乎全黑」）。
    composer.addPass(new OutputPass())

    return {
      render: () => composer.render(),
      setSize: (width, height) => {
        composer.setSize(width, height)
        ssaoPass?.setSize(width, height)
      },
      setOptions: (next) => {
        if (ssaoPass) {
          ssaoPass.enabled = next.ssao ?? ssaoPass.enabled
          if (next.ssaoKernelRadius !== undefined) ssaoPass.kernelRadius = next.ssaoKernelRadius
        }
        if (smaaPass) smaaPass.enabled = next.smaa ?? smaaPass.enabled
      },
      dispose: () => {
        composer.dispose()
      },
    }
  } catch {
    // WebGL 不可用（jsdom / 老浏览器 / 远程桌面）时，后处理是增强而不是前置依赖：
    // 回退到直接渲染，不阻断场景初始化
    return {
      render: () => renderer.render(scene, camera),
      setSize: () => {},
      setOptions: () => {},
      dispose: () => {},
    }
  }
}