/**
 * 动态天空：参考 ThingJS `environment-dynamic-sky-data` 的参数化写法。
 *
 * 核心不是一张背景图，而是一组随时间/天气变化的参数：
 * - 时间轴 0–24：太阳高度、太阳方位、曝光、星空可见性；
 * - 天气：晴天 / 薄雾 / 下雨 / 下雪，映射到浊度、瑞利散射、雾密度；
 * - 太阳/月亮/半球光强度由 `apply` 联动到场景灯光；
 * - 夜空用 Points 星点，白天隐藏。
 *
 * 与现有 `applySceneEnvironmentPreset` 的关系：预设负责地面/灯光/雾的基线，
 * 动态天空作为更高层的覆盖；切换环境预设时同时切换天空时间与天气。
 */
import * as THREE from 'three'
import { Sky } from 'three/examples/jsm/objects/Sky.js'

export type SkyWeather = 'sunny' | 'mist' | 'rain' | 'snow'

export interface DynamicSkyOptions {
  /** 时间轴 0–24，默认 12（正午） */
  time?: number
  weather?: SkyWeather
  /** 太阳方位角（度），默认 180 */
  sunAzimuth?: number
  /** 场地边长，用于雾距换算 */
  worldSize?: number
  /** 相机远平面：Sky 的球体必须落在远平面内，否则会被裁剪成看不到天空 */
  cameraFar?: number
  /** 是否让天空联动灯光；编辑器由右侧面板控制灯光时传 false */
  applyLights?: boolean
  /** 曝光基数，默认 1 */
  exposure?: number
}

export interface DynamicSkyHandle {
  setTime: (hour: number) => void
  setWeather: (weather: SkyWeather) => void
  setSunAzimuth: (degrees: number) => void
  dispose: () => void
}

/** 环境预设到天空时间/天气的映射：切换预设即切换天空 */
export const SKY_PRESET_MAP: Record<
  string,
  { time: number; weather: SkyWeather; sunAzimuth: number }
> = {
  neutral: { time: 12, weather: 'sunny', sunAzimuth: 180 },
  sunny: { time: 12, weather: 'sunny', sunAzimuth: 160 },
  dawn: { time: 6.5, weather: 'mist', sunAzimuth: 100 },
  dusk: { time: 18, weather: 'sunny', sunAzimuth: 260 },
  rain: { time: 14, weather: 'rain', sunAzimuth: 200 },
  snow: { time: 10, weather: 'snow', sunAzimuth: 150 },
}

const WEATHER_PARAMS: Record<
  SkyWeather,
  { turbidity: number; rayleigh: number; mieCoefficient: number; cloudFactor: number; fogFactor: number }
> = {
  sunny: { turbidity: 6, rayleigh: 1.5, mieCoefficient: 0.005, cloudFactor: 0.15, fogFactor: 1.0 },
  mist: { turbidity: 10, rayleigh: 2.6, mieCoefficient: 0.012, cloudFactor: 0.45, fogFactor: 0.55 },
  rain: { turbidity: 14, rayleigh: 3.2, mieCoefficient: 0.02, cloudFactor: 0.8, fogFactor: 0.4 },
  snow: { turbidity: 12, rayleigh: 2.8, mieCoefficient: 0.016, cloudFactor: 0.65, fogFactor: 0.5 },
}

/** 时间 → 太阳方向（单位向量，y 为高度）；纯函数便于测试 */
export const computeSunDirection = (hour: number, azimuthDegrees = 180): THREE.Vector3 => {
  const clamped = Math.max(0, Math.min(24, hour))
  const dayAngle = ((clamped - 6) / 12) * Math.PI
  const elevation = Math.sin(dayAngle)
  const horizontal = Math.cos(Math.asin(Math.max(-1, Math.min(1, elevation))))
  const azimuth = THREE.MathUtils.degToRad(azimuthDegrees)
  return new THREE.Vector3(
    Math.cos(azimuth) * horizontal,
    elevation,
    Math.sin(azimuth) * horizontal,
  ).normalize()
}

const createStars = (): THREE.Points => {
  const count = 600
  const positions = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const radius = 300 + Math.random() * 200
    const theta = Math.random() * Math.PI * 2
    const phi = Math.acos(2 * Math.random() - 1)
    positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta)
    positions[i * 3 + 1] = radius * Math.cos(phi)
    positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const material = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 1.4,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
  })
  return new THREE.Points(geometry, material)
}

/** Sky 球半径必须落在相机 far 内，否则整片天空会被远平面裁掉 */
export const computeSkyScale = (cameraFar = 1000): number =>
  Math.min(9000, Math.max(120, cameraFar * 0.8))

export const createDynamicSky = (
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  options: DynamicSkyOptions = {},
): DynamicSkyHandle => {
  const sky = new Sky()
  // Sky 是包住场景的大球：半径必须小于相机 far，否则整片天空会被远平面裁掉。
  sky.scale.setScalar(computeSkyScale(options.cameraFar))
  sky.name = 'DynamicSky'
  scene.add(sky)
  // Sky 必须自己画背景；保留渐变背景会把它盖住
  scene.background = null
  const stars = createStars()
  stars.name = 'DynamicStars'
  scene.add(stars)

  let time = options.time ?? 12
  let weather = options.weather ?? 'sunny'
  let sunAzimuth = options.sunAzimuth ?? 180
  const worldSize = options.worldSize ?? 40

  const apply = (): void => {
    const params = WEATHER_PARAMS[weather]
    const uniforms = sky.material.uniforms
    uniforms.turbidity.value = params.turbidity
    uniforms.rayleigh.value = params.rayleigh
    uniforms.mieCoefficient.value = params.mieCoefficient
    uniforms.mieDirectionalG.value = 0.8 - params.cloudFactor * 0.2
    const sunDirection = computeSunDirection(time, sunAzimuth)
    uniforms.sunPosition.value.copy(sunDirection)
    const day = Math.max(0, sunDirection.y)

    // 灯光联动：太阳/月亮/半球/环境光；主光始终在上方。
    // 编辑器由右侧「环境与灯光」面板控制灯光时，只做天空，不覆盖面板参数。
    if (options.applyLights !== false) {
      const keyLight = scene.getObjectByName('scene-key-light') as
        | THREE.DirectionalLight
        | undefined
      if (keyLight) {
        keyLight.position.copy(sunDirection).multiplyScalar(50)
        keyLight.intensity = 0.25 + day * 2.1
        keyLight.color.setHSL(0.1, 0.55, 0.55 + day * 0.25)
      }
      const ambient = scene.getObjectByName('scene-ambient-light') as
        | THREE.AmbientLight
        | undefined
      if (ambient) ambient.intensity = 0.08 + day * 0.2
      const hemisphere = scene.getObjectByName('scene-hemisphere-light') as
        | THREE.HemisphereLight
        | undefined
      if (hemisphere) hemisphere.intensity = 0.18 + day * 0.65
    }

    // 雾：天气决定浓度，时间决定色温
    if (scene.fog instanceof THREE.Fog) {
      const fogColor = new THREE.Color().setHSL(0.58, 0.22, 0.07 + day * 0.32)
      scene.fog.color.copy(fogColor)
      scene.fog.near = worldSize * 0.55 * params.fogFactor
      scene.fog.far = worldSize * 2.4 * params.fogFactor
    }

    // 星空：夜间显示
    const starMaterial = stars.material as THREE.PointsMaterial
    starMaterial.opacity = Math.max(0, 0.8 * (1 - day * 2.5))
    stars.visible = day < 0.25

    renderer.toneMappingExposure = (options.exposure ?? 1) * (0.45 + day * 0.75)
  }

  apply()

  return {
    setTime: (hour) => {
      time = hour
      apply()
    },
    setWeather: (next) => {
      weather = next
      apply()
    },
    setSunAzimuth: (degrees) => {
      sunAzimuth = degrees
      apply()
    },
    dispose: () => {
      scene.remove(sky)
      sky.geometry.dispose()
      sky.material.dispose()
      scene.remove(stars)
      stars.geometry.dispose()
      ;(stars.material as THREE.Material).dispose()
    },
  }
}