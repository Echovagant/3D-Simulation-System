/**
 * 渲染质量档位与帧率预算。
 *
 * 目标设备：RTX 4050 笔记本 + 165Hz 屏幕。**屏幕刷新率 ≠ 渲染帧率**：
 * 165Hz 只是面板每秒最多刷新 165 次，实际渲染帧率由 GPU/CPU/场景负载决定。
 * 对这类实时 3D 工作台，推荐把「稳定 60 FPS」作为默认目标，而不是追 165 FPS。
 *
 * 档位选择：
 * - 60 FPS（16.67ms/帧）：默认目标。流畅度已足够，功耗与发热最低，适合长时间挂评测。
 * - 90 FPS（11.11ms/帧）：更顺滑，适合展示/演示；需要更高 GPU 占用，发热明显增加。
 * - 120 FPS（8.33ms/帧）：仅在高性能档位、轻场景下尝试；不建议作为默认验收标准。
 * - 165 FPS：只是屏幕上限，不作为目标。
 *
 * 降级策略：连续一段时间低于目标帧率时，先降 DPR，再关 AO/接触阴影，
 * 最后关 SMAA/环境反射；内容、交互与数据口径不变。
 */

/** 帧率档位（不是屏幕刷新率） */
export const FRAME_RATE_PRESETS = {
  /** 默认目标：流畅度/功耗/发热的平衡点 */
  balanced: { fps: 60, frameTimeMs: 16.67 },
  /** 展示型：更顺滑，但功耗与发热更高 */
  smooth: { fps: 90, frameTimeMs: 11.11 },
  /** 高性能：仅轻场景与高档位尝试 */
  performance: { fps: 120, frameTimeMs: 8.33 },
} as const

export type RenderQualityLevel = 'low' | 'medium' | 'high'

export interface RenderQualityPreset {
  level: RenderQualityLevel
  /** 目标帧率与帧时间预算 */
  targetFps: number
  frameTimeMs: number
  /** 设备像素比上限 */
  maxPixelRatio: number
  /** 是否启用环境反射（PMREM/RoomEnvironment/HDRI） */
  environment: boolean
  /** 主光阴影 */
  shadows: boolean
  /** 接触阴影（ContactShadows）；与 SSAO 二选一，默认接触阴影 */
  contactShadows: boolean
  /** 环境光遮蔽（SSAO，后处理）；默认关闭，只有 high 才考虑 */
  ssao: boolean
  /** SMAA 抗锯齿 */
  smaa: boolean
  /** 轻色彩校正（对比度/饱和度/gamma） */
  colorCorrection: boolean
  /** 轻暗角 */
  vignetting: boolean
  /** 轻 Bloom，只让高光/光源溢出 */
  bloom: boolean
  /** 材质档位：金属度/粗糙度是否按用途细分 */
  detailedMaterials: boolean
}

export const RENDER_QUALITY_PRESETS: Record<RenderQualityLevel, RenderQualityPreset> = {
  low: {
    level: 'low',
    targetFps: 60,
    frameTimeMs: FRAME_RATE_PRESETS.balanced.frameTimeMs,
    maxPixelRatio: 1,
    environment: false,
    shadows: false,
    contactShadows: false,
    ssao: false,
    smaa: false,
    colorCorrection: false,
    vignetting: false,
    bloom: false,
    detailedMaterials: false,
  },
  medium: {
    level: 'medium',
    targetFps: 60,
    frameTimeMs: FRAME_RATE_PRESETS.balanced.frameTimeMs,
    maxPixelRatio: 1.5,
    environment: true,
    shadows: true,
    contactShadows: true,
    ssao: false,
    smaa: true,
    colorCorrection: true,
    vignetting: true,
    bloom: false,
    detailedMaterials: true,
  },
  high: {
    level: 'high',
    targetFps: 90,
    frameTimeMs: FRAME_RATE_PRESETS.smooth.frameTimeMs,
    maxPixelRatio: 2,
    environment: true,
    shadows: true,
    contactShadows: true,
    ssao: true,
    smaa: true,
    colorCorrection: true,
    vignetting: true,
    bloom: true,
    detailedMaterials: true,
  },
}

/** 默认档位：RTX 4050 笔记本上先按 medium 跑，实测后再决定要不要上 high */
export const DEFAULT_RENDER_QUALITY: RenderQualityLevel = 'medium'

/**
 * 超预算时的降级顺序：先 DPR，再接触阴影/AO，再 SMAA，最后环境反射。
 * 返回下一档；已经最低时返回 null。
 */
export const degradeQuality = (level: RenderQualityLevel): RenderQualityLevel | null => {
  if (level === 'high') return 'medium'
  if (level === 'medium') return 'low'
  return null
}

/** 连续低于目标帧率多少毫秒后降级（默认 2 秒，避免瞬时抖动误降级） */
export const QUALITY_DEGRADE_AFTER_MS = 2000