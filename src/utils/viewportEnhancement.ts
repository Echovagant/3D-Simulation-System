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
  applyGridVisibility,
  applySceneEnvironmentPreset,
} from './sceneEnvironmentPresetApply'
import {
  createDynamicSky,
  SKY_PRESET_MAP,
  type DynamicSkyHandle,
  type SkyWeather,
} from './dynamicSky'
import {
  createPrecipitation,
  type PrecipitationHandle,
  type PrecipitationType,
} from './precipitation'
import {
  createPostprocessing,
  type PostprocessingOptions,
} from './viewportPostprocessing'

export interface ViewportEnhancementOptions {
  quality?: RenderQualityLevel
  environment?: EnvironmentMapOptions
  postprocessing?: PostprocessingOptions
  /** 环境预设：neutral / sunny / dawn / dusk / rain / snow，默认 neutral */
  preset?: string
  /** 场地边长，用于雾距换算 */
  worldSize?: number
  /** 地面与网格：预设会写地面颜色/粗糙度，网格可关 */
  ground?: THREE.Mesh | null
  grid?: THREE.Object3D | null
  gridVisible?: boolean
  /** 是否用预设覆盖灯光；编辑器由右侧面板控制灯光时传 false */
  applyLights?: boolean
  /** 是否启用动态天空（默认 false；仿真/AI/评测台显式开启） */
  sky?: boolean
  skyTime?: number
  skyWeather?: SkyWeather
  skyAzimuth?: number
  /** 天空曝光基数：默认 0.9；按 ACES 管线与场景灯光标定 */
  skyExposure?: number
}

export interface ViewportEnhancement {
  render: () => void
  setSize: (width: number, height: number) => void
  /** 运行时切换档位：只切后处理与 DPR 口径；环境反射的重建由调用方决定 */
  setQuality: (level: RenderQualityLevel) => void
  /** 运行时切换环境预设（背景/雾/灯光/地面/网格） */
  setPreset: (presetId: string) => void
  /** 网格开关 */
  setGridVisible: (visible: boolean) => void
  /** 替换网格对象引用：切场地重建网格后必须同步，否则开关作用在已移除的旧对象上 */
  setGrid: (grid: THREE.Object3D | null) => void
  /** 动态天空的时间/天气/太阳方位 */
  setSkyTime: (hour: number) => void
  setSkyWeather: (weather: SkyWeather) => void
  setSkyAzimuth: (degrees: number) => void
  /** 直接控制雨/雪粒子（一般由 setSkyWeather 自动调用） */
  setWeatherEffect: (type: PrecipitationType) => void
  dispose: () => void
}

export const enhanceViewport = async (
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: ViewportEnhancementOptions = {},
): Promise<ViewportEnhancement> => {
  const preset = RENDER_QUALITY_PRESETS[options.quality ?? DEFAULT_RENDER_QUALITY]
  const worldSize = options.worldSize ?? 40
  let currentPreset = options.preset ?? 'neutral'
  let gridVisible = options.gridVisible ?? false
  let sky: DynamicSkyHandle | null = null
  let precipitation: PrecipitationHandle | null = null

  let lastWeatherTimestamp = 0

  const effectForSkyWeather = (weather: SkyWeather): PrecipitationType => {
    if (weather === 'rain') return 'rain'
    if (weather === 'snow') return 'snow'
    return 'none'
  }

  const setWeatherEffect = (type: PrecipitationType): void => {

    if (type === 'none') {
      precipitation?.setType('none')
      return
    }
    if (!precipitation) {
      precipitation = createPrecipitation(scene, options.quality ?? DEFAULT_RENDER_QUALITY)
    }
    precipitation.setType(type)
  }

  /**
   * 场地切换会重建网格（旧网格被移除、新网格同名重新加入）。
   * 这里优先按名字解析当前场景里的网格，避免网格开关作用在已移除的旧对象上。
   */
  const resolveGrid = (): THREE.Object3D | null => {
    if (options.grid?.parent) return options.grid
    const byName =
      typeof scene.getObjectByName === 'function' ? scene.getObjectByName('Grid') : undefined
    if (byName) options.grid = byName
    return options.grid ?? null
  }

  const applyPreset = (): void => {
    applySceneEnvironmentPreset(scene, currentPreset, {
      worldSize,
      ground: options.ground,
      grid: resolveGrid(),
      gridVisible,
      applyLights: options.applyLights,
    })
    // 动态天空启用时背景由 Sky 画，不能被渐变背景盖住
    if (sky) scene.background = null
  }
  applyPreset()

  if (options.sky) {
    const skyPreset = SKY_PRESET_MAP[currentPreset] ?? SKY_PRESET_MAP.neutral
    sky = createDynamicSky(scene, renderer, {
      time: options.skyTime ?? skyPreset.time,
      weather: options.skyWeather ?? skyPreset.weather,
      sunAzimuth: options.skyAzimuth ?? skyPreset.sunAzimuth,
      worldSize,
      cameraFar: (camera as THREE.PerspectiveCamera).far ?? 1000,
      applyLights: options.applyLights,
      // 天空已用不参与 tone mapping 的自绘材质；这个曝光只负责地面/模型，
      // 回到接近原场景的 1.08，避免单套灯光下画面过暗。
      exposure: options.skyExposure ?? 0.9,
    })
    setWeatherEffect(effectForSkyWeather(options.skyWeather ?? skyPreset.weather))
  }

  const cleanupEnvironment = await applyEnvironmentMap(scene, renderer, {
    enabled: preset.environment,
    ...options.environment,
  })
  const post = createPostprocessing(renderer, scene, camera, {
    smaa: preset.smaa,
    ssao: preset.ssao,
    colorCorrection: preset.colorCorrection,
    vignetting: preset.vignetting,
    bloom: preset.bloom,
    ...options.postprocessing,
  })


  return {
    render: () => {
      const now = performance.now()
      const delta = lastWeatherTimestamp === 0 ? 0 : (now - lastWeatherTimestamp) / 1000
      lastWeatherTimestamp = now
      precipitation?.update(delta, camera)
      post.render()
    },
    setSize: (width, height) => post.setSize(width, height),
    setQuality: (level) => {
      const next = RENDER_QUALITY_PRESETS[level]
      post.setOptions({
        smaa: next.smaa,
        ssao: next.ssao,
        colorCorrection: next.colorCorrection,
        vignetting: next.vignetting,
        bloom: next.bloom,
      })
    },
    setPreset: (presetId) => {
      currentPreset = presetId
      applyPreset()
      const skyPreset = SKY_PRESET_MAP[presetId] ?? SKY_PRESET_MAP.neutral
      sky?.setTime(skyPreset.time)
      sky?.setWeather(skyPreset.weather)
      sky?.setSunAzimuth(skyPreset.sunAzimuth)
      setWeatherEffect(effectForSkyWeather(skyPreset.weather))
    },
    setGridVisible: (visible) => {
      gridVisible = visible
      applyGridVisibility(resolveGrid(), visible)
    },
    setGrid: (grid) => {
      options.grid = grid
      applyGridVisibility(grid, gridVisible)
    },
    setSkyTime: (hour) => sky?.setTime(hour),
    setSkyWeather: (weather) => {
      sky?.setWeather(weather)
      setWeatherEffect(effectForSkyWeather(weather))
    },
    setSkyAzimuth: (degrees) => sky?.setSunAzimuth(degrees),
    setWeatherEffect,
    dispose: () => {
      sky?.dispose()
      sky = null
      precipitation?.dispose()
      precipitation = null

      cleanupEnvironment()
      post.dispose()
    },
  }
}