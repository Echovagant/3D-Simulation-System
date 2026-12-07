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
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { VignetteShader } from 'three/examples/jsm/shaders/VignetteShader.js'

/** ThingJS 的 colorCorrection 对应：亮度/对比度/饱和度/gamma 的轻量调色 */
const ColorCorrectionShader = {
  uniforms: {
    tDiffuse: { value: null },
    brightness: { value: 0 },
    contrast: { value: 1.05 },
    saturation: { value: 1.05 },
    gamma: { value: 1 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float brightness;
    uniform float contrast;
    uniform float saturation;
    uniform float gamma;
    varying vec2 vUv;
    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      color.rgb = (color.rgb - 0.5) * contrast + 0.5 + brightness;
      float luma = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
      color.rgb = mix(vec3(luma), color.rgb, saturation);
      color.rgb = pow(max(color.rgb, vec3(0.0)), vec3(1.0 / max(gamma, 0.001)));
      gl_FragColor = color;
    }
  `,
}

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
  /** 轻色彩校正；默认 false */
  colorCorrection?: boolean
  /** 轻暗角；默认 false */
  vignetting?: boolean
  /** 轻 Bloom；默认 false */
  bloom?: boolean
  bloomStrength?: number
  bloomRadius?: number
  bloomThreshold?: number
  brightness?: number
  contrast?: number
  saturation?: number
  gamma?: number
  vignetteOffset?: number
  vignetteDarkness?: number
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

    let bloomPass: UnrealBloomPass | null = null
    if (options.bloom) {
      bloomPass = new UnrealBloomPass(
        new THREE.Vector2(window.innerWidth, window.innerHeight),
        options.bloomStrength ?? 0.22,
        options.bloomRadius ?? 0.4,
        options.bloomThreshold ?? 0.85,
      )
      composer.addPass(bloomPass)
    }

    let colorPass: ShaderPass | null = null
    if (options.colorCorrection) {
      colorPass = new ShaderPass(ColorCorrectionShader)
      colorPass.uniforms.brightness.value = options.brightness ?? 0
      colorPass.uniforms.contrast.value = options.contrast ?? 1.05
      colorPass.uniforms.saturation.value = options.saturation ?? 1.05
      colorPass.uniforms.gamma.value = options.gamma ?? 1
      composer.addPass(colorPass)
    }

    let vignettePass: ShaderPass | null = null
    if (options.vignetting) {
      vignettePass = new ShaderPass(VignetteShader)
      vignettePass.uniforms.offset.value = options.vignetteOffset ?? 0.3
      vignettePass.uniforms.darkness.value = options.vignetteDarkness ?? 1
      composer.addPass(vignettePass)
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
        bloomPass?.setSize(width, height)
      },
      setOptions: (next) => {
        if (ssaoPass) {
          ssaoPass.enabled = next.ssao ?? ssaoPass.enabled
          if (next.ssaoKernelRadius !== undefined) ssaoPass.kernelRadius = next.ssaoKernelRadius
        }
        if (smaaPass) smaaPass.enabled = next.smaa ?? smaaPass.enabled
        if (bloomPass) bloomPass.enabled = next.bloom ?? bloomPass.enabled
        if (colorPass) colorPass.enabled = next.colorCorrection ?? colorPass.enabled
        if (vignettePass) vignettePass.enabled = next.vignetting ?? vignettePass.enabled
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