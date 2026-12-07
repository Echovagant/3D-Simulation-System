/**
 * 视口增强的统一入口：环境反射 + 后处理 + 渲染质量档位。
 *
 * 四个 3D 区域都从这里接：不再各写一套 PMREM/SMAA/SSAO 的初始化与开关。
 * 环境反射与后处理都可以独立开关；默认档位是 medium（RTX 4050 笔记本先按它跑）。
 */
import * as THREE from 'three'
import {
  DEFAULT_RENDER_QUALITY,
  RENDER_QUALITY_PRESETS,
  type RenderQualityLevel,
} from '@/config/renderQuality'
import { applyEnvironmentMap, type EnvironmentMapOptions } from './environmentMap'
import {
  createPostprocessing,
  type PostprocessingOptions,
} from './viewportPostprocessing'

export interface ViewportEnhancementOptions {
  quality?: RenderQualityLevel
  environment?: EnvironmentMapOptions
  postprocessing?: PostprocessingOptions
}

export interface ViewportEnhancement {
  render: () => void
  setSize: (width: number, height: number) => void
  /** 运行时切换档位：只切后处理与 DPR 口径；环境反射的重建由调用方决定 */
  setQuality: (level: RenderQualityLevel) => void
  dispose: () => void
}

export const enhanceViewport = async (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: ViewportEnhancementOptions = {},
): Promise<ViewportEnhancement> => {
  const preset = RENDER_QUALITY_PRESETS[options.quality ?? DEFAULT_RENDER_QUALITY]
  const cleanupEnvironment = await applyEnvironmentMap(scene, renderer, {
    enabled: preset.environment,
    ...options.environment,
  })
  const post = createPostprocessing(renderer, scene, camera, {
    smaa: preset.smaa,
    ssao: preset.ssao,
    ...options.postprocessing,
  })

  return {
    render: () => post.render(),
    setSize: (width, height) => post.setSize(width, height),
    setQuality: (level) => {
      const next = RENDER_QUALITY_PRESETS[level]
      post.setOptions({ smaa: next.smaa, ssao: next.ssao })
    },
    dispose: () => {
      cleanupEnvironment()
      post.dispose()
    },
  }
}