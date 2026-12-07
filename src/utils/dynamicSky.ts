/**
 * 动态天空：按时段/天气参数化的天空穹顶。
 *
 * 之前的实现直接使用 Three.js 的物理 Sky shader：在正午高太阳角、相机接近地平线的
 * 常见构图下，米氏散射会在地平线附近饱和成纯白，用户看到的就是「晴天曝光纯白」。
 * 现在改为可控的渐变 + 云层 shader：
 * - 时段决定天空顶部/地平线/底部颜色与太阳方位；
 * - 天气决定云量与云层厚度；
 * - 太阳光晕只作为局部高光，不再把整片天空推白。
 *
 * 参数命名对齐 ThingJS `environment-dynamic-sky-data` 的 time / weather / sunAzimuth
 * 思路，便于后续继续扩展。
 */
import * as THREE from 'three'

export type SkyWeather = 'sunny' | 'mist' | 'rain' | 'snow'

export interface DynamicSkyOptions {
  /** 时间轴 0–24，默认 12（正午） */
  time?: number
  weather?: SkyWeather
  /** 太阳方位角（度），默认 180 */
  sunAzimuth?: number
  /** 场地边长（保留兼容；雾距由 applySceneEnvironmentToThree 统一负责） */
  worldSize?: number
  /** 相机远平面：Sky 的球体必须落在远平面内，否则会被裁剪成看不到天空 */
  cameraFar?: number
  /** 是否让天空联动灯光；编辑器由右侧面板控制灯光时传 false */
  applyLights?: boolean
  /** 曝光基数，默认 1；由统一环境层按场景亮度标定 */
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

interface SkyPalette {
  top: string
  horizon: string
  bottom: string
  sun: string
  cloudCoverage: number
  cloudDensity: number
}

const DAY_PALETTES: Record<SkyWeather, SkyPalette> = {
  sunny: {
    top: '#3f7cbf',
    horizon: '#9cc4e4',
    bottom: '#d6e8f5',
    sun: '#fff6d8',
    cloudCoverage: 0.18,
    cloudDensity: 0.22,
  },
  mist: {
    top: '#8d9ba7',
    horizon: '#c0ccd4',
    bottom: '#d7dfe4',
    sun: '#f2ede2',
    cloudCoverage: 0.5,
    cloudDensity: 0.42,
  },
  rain: {
    top: '#4a5560',
    horizon: '#7f8d99',
    bottom: '#99a5af',
    sun: '#d8e0e8',
    cloudCoverage: 0.85,
    cloudDensity: 0.62,
  },
  snow: {
    top: '#8a949c',
    horizon: '#c8d4dc',
    bottom: '#e8f0f4',
    sun: '#f4f7fa',
    cloudCoverage: 0.7,
    cloudDensity: 0.48,
  },
}

const DAWN_PALETTE: SkyPalette = {
  top: '#3c5a86',
  horizon: '#e8a66f',
  bottom: '#f2d4ae',
  sun: '#ffd9a0',
  cloudCoverage: 0.3,
  cloudDensity: 0.35,
}

const DUSK_PALETTE: SkyPalette = {
  top: '#3a2f5c',
  horizon: '#e07048',
  bottom: '#f0a86a',
  sun: '#ffb070',
  cloudCoverage: 0.3,
  cloudDensity: 0.35,
}

const NIGHT_PALETTE: SkyPalette = {
  top: '#03060f',
  horizon: '#0b1422',
  bottom: '#050a12',
  sun: '#dbe7ff',
  cloudCoverage: 0.25,
  cloudDensity: 0.25,
}

/** 坏天气的晨昏用灰调，保留明暗层次但不出现大片橙红 */
const BAD_WEATHER_DAWN_DUSK: SkyPalette = {
  top: '#3f4a56',
  horizon: '#8a9096',
  bottom: '#a8adb1',
  sun: '#e8e2d8',
  cloudCoverage: 0.7,
  cloudDensity: 0.5,
}

/** 时间 + 天气 → 天空调色板；纯函数便于测试与后续扩展 */
export const getSkyPalette = (hour: number, weather: SkyWeather): SkyPalette => {
  const clamped = Math.max(0, Math.min(24, hour))
  if (clamped >= 8 && clamped < 17) return DAY_PALETTES[weather]
  if (clamped >= 20 || clamped < 5.5) return NIGHT_PALETTE
  if (weather !== 'sunny') return BAD_WEATHER_DAWN_DUSK
  return clamped < 8 ? DAWN_PALETTE : DUSK_PALETTE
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

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPosition;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    // 天空球永远落在远平面上，避免被场景物体遮挡
    gl_Position.z = gl_Position.w;
  }
`

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 topColor;
  uniform vec3 horizonColor;
  uniform vec3 bottomColor;
  uniform vec3 sunColor;
  uniform vec3 sunDirection;
  uniform float cloudCoverage;
  uniform float cloudDensity;
  uniform float sunGlow;
  varying vec3 vWorldPosition;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise21(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm21(vec2 p) {
    float value = 0.0;
    float amplitude = 0.5;
    for (int i = 0; i < 4; i++) {
      value += amplitude * noise21(p);
      p = p * 2.03 + 17.1;
      amplitude *= 0.5;
    }
    return value;
  }

  void main() {
    vec3 direction = normalize(vWorldPosition - cameraPosition);
    float height = clamp(direction.y, 0.0, 1.0);
    vec3 color = mix(horizonColor, topColor, pow(height, 0.55));
    color = mix(bottomColor, color, smoothstep(-0.25, 0.015, direction.y));

    // 太阳光晕：只在太阳附近提亮，避免整片天空被推白
    float sunDot = max(dot(direction, normalize(sunDirection)), 0.0);
    color += sunColor * pow(sunDot, 900.0) * sunGlow;
    color += sunColor * pow(sunDot, 12.0) * sunGlow * 0.08;

    // 云层：投影到平面上的 fbm 噪声，按天气控制覆盖率与厚度
    if (direction.y > 0.02) {
      vec2 cloudUv = direction.xz / max(direction.y, 0.05);
      float cloudNoise = fbm21(cloudUv * 1.6 + vec2(4.7, 2.3));
      float threshold = 1.0 - cloudCoverage;
      float cloudMask = smoothstep(threshold, threshold + 0.22, cloudNoise);
      float horizonFade = smoothstep(0.0, 0.06, direction.y);
      color = mix(color, vec3(0.96, 0.97, 0.98), cloudMask * cloudDensity * horizonFade);
    }

    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`

const createSkyMaterial = (): THREE.ShaderMaterial =>
  new THREE.ShaderMaterial({
    name: 'DynamicSkyShader',
    uniforms: {
      topColor: { value: new THREE.Color(DAY_PALETTES.sunny.top) },
      horizonColor: { value: new THREE.Color(DAY_PALETTES.sunny.horizon) },
      bottomColor: { value: new THREE.Color(DAY_PALETTES.sunny.bottom) },
      sunColor: { value: new THREE.Color(DAY_PALETTES.sunny.sun) },
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      cloudCoverage: { value: DAY_PALETTES.sunny.cloudCoverage },
      cloudDensity: { value: DAY_PALETTES.sunny.cloudDensity },
      sunGlow: { value: 1 },
    },
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    toneMapped: false,
  })

export const createDynamicSky = (
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  options: DynamicSkyOptions = {},
): DynamicSkyHandle => {
  const material = createSkyMaterial()
  const sky = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material)
  // Sky 是包住场景的大盒子：半径必须小于相机 far，否则整片天空会被远平面裁掉。
  sky.scale.setScalar(computeSkyScale(options.cameraFar))
  sky.name = 'DynamicSky'
  sky.frustumCulled = false
  sky.renderOrder = -1
  scene.add(sky)
  // Sky 必须自己画背景；保留渐变背景会把它盖住
  scene.background = null
  const stars = createStars()
  stars.name = 'DynamicStars'
  scene.add(stars)

  let time = options.time ?? 12
  let weather = options.weather ?? 'sunny'
  let sunAzimuth = options.sunAzimuth ?? 180


  const apply = (): void => {
    const palette = getSkyPalette(time, weather)
    const uniforms = material.uniforms
    uniforms.topColor.value.set(palette.top)
    uniforms.horizonColor.value.set(palette.horizon)
    uniforms.bottomColor.value.set(palette.bottom)
    uniforms.sunColor.value.set(palette.sun)
    uniforms.cloudCoverage.value = palette.cloudCoverage
    uniforms.cloudDensity.value = palette.cloudDensity
    const sunDirection = computeSunDirection(time, sunAzimuth)
    uniforms.sunDirection.value.copy(sunDirection)
    const day = Math.max(0, sunDirection.y)
    uniforms.sunGlow.value = 0.35 + day * 0.65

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

    // 雾由 applySceneEnvironmentToThree 统一按「时段 × 天气」与用户设置计算，
    // 天空这里不再覆盖，避免右侧面板调好的雾距被切天气冲掉。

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
      material.dispose()
      scene.remove(stars)
      stars.geometry.dispose()
      ;(stars.material as THREE.Material).dispose()
    },
  }
}