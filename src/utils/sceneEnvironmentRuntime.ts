/**
 * 「时段 × 天气」到 Three.js / 动态天空的统一运行时。
 *
 * 四个 3D 视口都通过这里应用环境，避免出现：
 * - 页面自己一套灯 + 预设再插一套灯（双倍布光导致晴天过曝）；
 * - 右侧面板切了天气，动态天空还停在另一套时间/天气上。
 */
import type * as THREE from 'three'
import type { SceneEnvironment, SceneTimeOfDay, SceneWeather } from '@/types'
import { applySceneEnvironmentToThree, type SceneEnvironmentLightRig } from './sceneEnvironmentApply'
import type { ResolvedSceneEnvironment } from './sceneEnvironment'
import type { SkyWeather } from './dynamicSky'
import type { ViewportEnhancement } from './viewportEnhancement'

/** 时段 → 动态天空时间轴（0–24） */
export const TIME_TO_SKY_HOUR: Record<SceneTimeOfDay, number> = {
  dawn: 6.5,
  noon: 12,
  dusk: 18,
  night: 22,
}

/** 场景天气 → 动态天空天气 */
export const WEATHER_TO_SKY: Record<SceneWeather, SkyWeather> = {
  clear: 'sunny',
  cloudy: 'mist',
  overcast: 'mist',
  rain: 'rain',
  fog: 'mist',
  snow: 'snow',
}

/** 把已解析的环境同步到动态天空与雨雪粒子 */
export const syncSkyToEnvironment = (
  enhancement: ViewportEnhancement | null | undefined,
  environment: ResolvedSceneEnvironment,
): void => {
  if (!enhancement) return
  enhancement.setSkyTime(TIME_TO_SKY_HOUR[environment.timeOfDay])
  enhancement.setSkyWeather(WEATHER_TO_SKY[environment.weather])
  enhancement.setSkyAzimuth(environment.sunAzimuth)
}

export interface ApplyEnvironmentToViewportOptions {
  worldSize: number
  ground?: THREE.Object3D | null
  enhancement?: ViewportEnhancement | null
}

/**
 * 应用环境到视口：单套灯光 rig + 天空 + 雨雪粒子。
 *
 * 返回补齐后的完整环境值，调用方可直接用于摘要/UI。
 */
export const applyEnvironmentToViewport = (
  scene: THREE.Scene,
  rig: SceneEnvironmentLightRig,
  raw: SceneEnvironment | null | undefined,
  options: ApplyEnvironmentToViewportOptions,
): ResolvedSceneEnvironment => {
  const resolved = applySceneEnvironmentToThree(scene, rig, raw, {
    worldSize: options.worldSize,
    ground: options.ground,
  })
  syncSkyToEnvironment(options.enhancement, resolved)
  return resolved
}