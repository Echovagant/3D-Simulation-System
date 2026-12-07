/**
 * 雨 / 雪粒子效果。
 *
 * 四个 3D 视口共用这一份实现，由 `viewportEnhancement` 在切换天气时统一启停：
 * - 雨：相机周围一圈半透明雨丝，循环下落；
 * - 雪：相机周围的白色雪花，缓慢飘落并轻微摆动；
 * - 粒子组跟随相机水平位置，远处也能看到天气，不需要每个页面各写一套。
 */
import * as THREE from 'three'

export type PrecipitationType = 'none' | 'rain' | 'snow'
export type PrecipitationQuality = 'low' | 'medium' | 'high'

export interface PrecipitationCounts {
  rain: number
  snow: number
}

/** 不同质量档位的粒子数量：默认 medium，低档位在集显上也能跑 */
export const PRECIPITATION_COUNTS: Record<PrecipitationQuality, PrecipitationCounts> = {
  low: { rain: 800, snow: 500 },
  medium: { rain: 2000, snow: 1200 },
  high: { rain: 4000, snow: 2200 },
}

/** 取某个天气在某档位下的粒子数量 */
export const precipitationCountFor = (
  type: Exclude<PrecipitationType, 'none'>,
  quality: PrecipitationQuality = 'medium',
): number => PRECIPITATION_COUNTS[quality][type]

/**
 * 单颗粒子下落后的 y 坐标；低于 0 时回卷到顶部。
 *
 * 独立成纯函数便于测试回卷边界（正好落到 0、越过 0、一次跨过多个高度）。
 */
export const wrapPrecipitationY = (
  y: number,
  fallDistance: number,
  height: number,
): number => {
  if (!(height > 0)) return 0
  const next = y - Math.max(0, fallDistance)
  const wrapped = next % height
  const normalized = wrapped < 0 ? wrapped + height : wrapped
  return normalized === 0 ? 0 : normalized
}

export interface PrecipitationHandle {
  /** 切换天气：none 全部隐藏；rain/snow 显示对应粒子 */
  setType: (type: PrecipitationType) => void
  /** 每帧更新：delta 秒，camera 用来让粒子组跟随视口 */
  update: (delta: number, camera: THREE.Camera) => void
  dispose: () => void
}

const FIELD_RADIUS = 18
const RAIN_HEIGHT = 20
const SNOW_HEIGHT = 16

interface RainField {
  object: THREE.LineSegments
  positions: Float32Array
  speeds: Float32Array
  lengths: Float32Array
  count: number
}

interface SnowField {
  object: THREE.Points
  positions: Float32Array
  baseX: Float32Array
  baseZ: Float32Array
  speeds: Float32Array
  phases: Float32Array
  count: number
}

const randomBetween = (min: number, max: number): number =>
  min + Math.random() * (max - min)

const createRainField = (count: number): RainField => {
  const positions = new Float32Array(count * 6)
  const speeds = new Float32Array(count)
  const lengths = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const x = randomBetween(-FIELD_RADIUS, FIELD_RADIUS)
    const y = randomBetween(0, RAIN_HEIGHT)
    const z = randomBetween(-FIELD_RADIUS, FIELD_RADIUS)
    const length = randomBetween(0.35, 0.8)
    positions[i * 6] = x
    positions[i * 6 + 1] = y
    positions[i * 6 + 2] = z
    positions[i * 6 + 3] = x
    positions[i * 6 + 4] = y + length
    positions[i * 6 + 5] = z
    speeds[i] = randomBetween(18, 30)
    lengths[i] = length
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const material = new THREE.LineBasicMaterial({
    color: 0xa8c2da,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  })
  const object = new THREE.LineSegments(geometry, material)
  object.name = 'PrecipitationRain'
  object.frustumCulled = false
  object.renderOrder = 3
  object.visible = false
  return { object, positions, speeds, lengths, count }
}

const createSnowField = (count: number): SnowField => {
  const positions = new Float32Array(count * 3)
  const baseX = new Float32Array(count)
  const baseZ = new Float32Array(count)
  const speeds = new Float32Array(count)
  const phases = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const x = randomBetween(-FIELD_RADIUS, FIELD_RADIUS)
    const z = randomBetween(-FIELD_RADIUS, FIELD_RADIUS)
    baseX[i] = x
    baseZ[i] = z
    positions[i * 3] = x
    positions[i * 3 + 1] = randomBetween(0, SNOW_HEIGHT)
    positions[i * 3 + 2] = z
    speeds[i] = randomBetween(0.5, 1.5)
    phases[i] = randomBetween(0, Math.PI * 2)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  const material = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 0.1,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    sizeAttenuation: true,
  })
  const object = new THREE.Points(geometry, material)
  object.name = 'PrecipitationSnow'
  object.frustumCulled = false
  object.renderOrder = 3
  object.visible = false
  return { object, positions, baseX, baseZ, speeds, phases, count }
}

export const createPrecipitation = (
  scene: THREE.Scene,
  quality: PrecipitationQuality = 'medium',
): PrecipitationHandle => {
  const group = new THREE.Group()
  group.name = 'Precipitation'
  const counts = PRECIPITATION_COUNTS[quality]
  const rain = createRainField(counts.rain)
  const snow = createSnowField(counts.snow)
  group.add(rain.object, snow.object)
  scene.add(group)

  let active: PrecipitationType = 'none'
  let elapsed = 0

  const updateRain = (dt: number): void => {
    for (let i = 0; i < rain.count; i++) {
      const offset = i * 6
      const nextY = wrapPrecipitationY(
        rain.positions[offset + 1],
        rain.speeds[i] * dt,
        RAIN_HEIGHT,
      )
      rain.positions[offset + 1] = nextY
      rain.positions[offset + 4] = nextY + rain.lengths[i]
    }
    ;(rain.object.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
  }

  const updateSnow = (dt: number): void => {
    for (let i = 0; i < snow.count; i++) {
      const offset = i * 3
      const nextY = wrapPrecipitationY(
        snow.positions[offset + 1],
        snow.speeds[i] * dt,
        SNOW_HEIGHT,
      )
      snow.positions[offset + 1] = nextY
      snow.positions[offset] = snow.baseX[i] + Math.sin(elapsed * 0.8 + snow.phases[i]) * 0.6
      snow.positions[offset + 2] =
        snow.baseZ[i] + Math.cos(elapsed * 0.7 + snow.phases[i]) * 0.6
    }
    ;(snow.object.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true
  }

  return {
    setType: (type) => {
      active = type
      rain.object.visible = type === 'rain'
      snow.object.visible = type === 'snow'
    },
    update: (delta, camera) => {
      if (active === 'none') return
      const dt = Math.min(Math.max(delta, 0), 0.05)
      elapsed += dt
      // 粒子组只跟随水平位置：垂直方向固定在地面之上，避免相机俯仰把雨幕带走
      group.position.set(camera.position.x, 0, camera.position.z)
      if (active === 'rain') updateRain(dt)
      else updateSnow(dt)
    },
    dispose: () => {
      scene.remove(group)
      rain.object.geometry.dispose()
      ;(rain.object.material as THREE.Material).dispose()
      snow.object.geometry.dispose()
      ;(snow.object.material as THREE.Material).dispose()
    },
  }
}