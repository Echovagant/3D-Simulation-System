/**
 * 把解析后的环境落到 Three.js：天空、雾、太阳位置/色温、半球光、地面与阴影。
 *
 * 场景编辑器、仿真实验室与渲染页共用这一份实现——否则同一个场景在
 * 「编辑器里看到」和「实验室里跑到」会是两套打光。
 */
import * as THREE from 'three'
import type { SceneEnvironment } from '@/types'
import { resolveEnvironment, type ResolvedSceneEnvironment } from './sceneEnvironment'

/** 环境需要改的灯：由调用方创建并持有引用 */
export interface SceneEnvironmentLightRig {
  ambient: THREE.AmbientLight | null
  hemisphere: THREE.HemisphereLight | null
  sun: THREE.DirectionalLight | null
  fill: THREE.DirectionalLight | null
  rim: THREE.DirectionalLight | null
}

export interface ApplySceneEnvironmentOptions {
  /** 场地边长：太阳距离与阴影相机范围按它换算 */
  worldSize: number
  /** 可见地面：有就同步地面颜色与粗糙度 */
  ground?: THREE.Object3D | null
}

const gradientCache = new Map<string, THREE.CanvasTexture>()

/**
 * 天空垂直渐变纹理。
 *
 * 纯色背景看不出「清晨/黄昏/夜晚」，渐变才能让空场景也有时间感。
 * 纹理按颜色对缓存，切时段不重复创建。
 */
export const getSkyGradientTexture = (
  top: string,
  bottom: string,
): THREE.CanvasTexture | null => {
  const key = `${top}|${bottom}`
  const cached = gradientCache.get(key)
  if (cached) return cached
  if (typeof document === 'undefined') return null

  try {
    const canvas = document.createElement('canvas')
    canvas.width = 2
    canvas.height = 256
    const context = canvas.getContext('2d')
    if (!context) return null
    const gradient = context.createLinearGradient(0, 0, 0, 256)
    gradient.addColorStop(0, top)
    gradient.addColorStop(0.62, top)
    gradient.addColorStop(1, bottom)
    context.fillStyle = gradient
    context.fillRect(0, 0, 2, 256)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    gradientCache.set(key, texture)
    return texture
  } catch {
    return null
  }
}

/** 阴影相机范围跟着场地走：默认 ±5 只能覆盖中心一小块 */
export const fitDirectionalShadow = (
  light: THREE.DirectionalLight,
  worldSize: number,
): void => {
  const half = worldSize / 2 + 2
  light.shadow.camera.left = -half
  light.shadow.camera.right = half
  light.shadow.camera.top = half
  light.shadow.camera.bottom = -half
  light.shadow.camera.near = 0.5
  light.shadow.camera.far = worldSize * 4
  light.shadow.camera.updateProjectionMatrix()
}

const applyGround = (ground: THREE.Object3D, environment: ResolvedSceneEnvironment): void => {
  ground.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh) return
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    materials.forEach((material) => {
      const standard = material as THREE.MeshStandardMaterial
      if (!standard?.isMeshStandardMaterial) return
      standard.color.set(environment.groundColor)
      standard.roughness = environment.groundRoughness
      standard.needsUpdate = true
    })
  })
}

/**
 * 应用环境，返回补齐后的完整值。
 *
 * 只改「环境该管的东西」：天空/雾/四盏灯/地面/阴影浓度。
 * 相机、物体位置、网格颜色都不动——网格保持中性，避免「只改了网格颜色」的错觉。
 */
export const applySceneEnvironmentToThree = (
  scene: THREE.Scene,
  rig: SceneEnvironmentLightRig,
  raw: SceneEnvironment | null | undefined,
  options: ApplySceneEnvironmentOptions,
): ResolvedSceneEnvironment => {
  const environment = resolveEnvironment(raw)
  const worldSize = Math.max(2, options.worldSize)

  const sky = getSkyGradientTexture(environment.skyTop, environment.skyBottom)
  scene.background = sky ?? new THREE.Color(environment.background)

  // 雾距按当前场地边长换算（20m 实验室不再沿用 40m 的 36/104）；
  // 文档里显式写过的 fogNear/fogFar 才保留
  const fogNear = typeof raw?.fogNear === 'number' ? raw.fogNear : worldSize * 0.9
  const fogFar = typeof raw?.fogFar === 'number' ? raw.fogFar : worldSize * 2.6
  if (environment.fogEnabled) {
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.set(environment.fogColor)
      scene.fog.near = fogNear
      scene.fog.far = fogFar
    } else {
      scene.fog = new THREE.Fog(environment.fogColor, fogNear, fogFar)
    }
  } else {
    scene.fog = null
  }

  // 太阳位置：高度角决定影子长度，方位角决定影子方向
  const distance = worldSize * 0.9
  const elevation = THREE.MathUtils.degToRad(Math.max(2, environment.sunElevation))
  const azimuth = THREE.MathUtils.degToRad(environment.sunAzimuth)
  if (rig.sun) {
    rig.sun.color.set(environment.sunColor)
    rig.sun.intensity = environment.sunIntensity
    rig.sun.position.set(
      Math.cos(elevation) * Math.sin(azimuth) * distance,
      Math.sin(elevation) * distance,
      Math.cos(elevation) * Math.cos(azimuth) * distance,
    )
    rig.sun.target.position.set(0, 0, 0)
    rig.sun.target.updateMatrixWorld()
    rig.sun.castShadow = true
    fitDirectionalShadow(rig.sun, worldSize)
    // three r165+ 支持 shadow.intensity；旧版本忽略这个字段也不会报错
    ;(rig.sun.shadow as THREE.LightShadow & { intensity?: number }).intensity =
      environment.shadowIntensity
  }

  if (rig.ambient) rig.ambient.intensity = environment.ambientIntensity
  if (rig.fill) rig.fill.intensity = environment.fillIntensity
  if (rig.rim) rig.rim.intensity = environment.rimIntensity
  if (rig.hemisphere) {
    rig.hemisphere.color.set(environment.skyTop)
    rig.hemisphere.groundColor.set(environment.groundColor)
    rig.hemisphere.intensity = environment.hemisphereIntensity
  }

  if (options.ground) applyGround(options.ground, environment)

  return environment
}
