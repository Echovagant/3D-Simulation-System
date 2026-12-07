/**
 * 把环境预设应用到 Three.js 场景：背景、雾、灯光、地面、网格与环境反射强度。
 *
 * 四个 3D 区域共用这一份，避免「每个页面各写一套环境」。
 * 网格默认保留但明显更淡；可整体关闭，地面始终保留。
 */
import * as THREE from 'three'
import { SCENE_ENVIRONMENT_PRESETS } from '@/config/sceneEnvironmentPresets'
import { SCENE_PRESENTATION } from '@/config/scenePresentation'

const backgroundCache = new Map<string, THREE.Texture>()

/** 三段式背景渐变（与 scenePresentation 同一口径，只是颜色来自预设） */
const getBackgroundTexture = (top: string, middle: string, bottom: string): THREE.Texture => {
  const key = `${top}/${middle}/${bottom}`
  const cached = backgroundCache.get(key)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = 1
  canvas.height = 256
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    // jsdom / 无 2D 上下文：回退为纯色背景，不阻断场景初始化
    return new THREE.Color(bottom) as unknown as THREE.Texture
  }
  const gradient = ctx.createLinearGradient(0, 0, 0, 256)
  gradient.addColorStop(0, top)
  gradient.addColorStop(0.55, middle)
  gradient.addColorStop(1, bottom)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 1, 256)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  backgroundCache.set(key, texture)
  return texture
}

/**
 * 网格显隐：只切可见性并统一淡线样式，不重写背景/雾/灯光/地面。
 *
 * `viewportEnhancement.setGridVisible` 走这里而不是整份 `applyPreset`，
 * 避免「开关网格」把用户刚切好的天气环境覆盖回预设基线。
 */
export const applyGridVisibility = (
  grid: THREE.Object3D | null | undefined,
  visible: boolean,
): void => {
  if (!grid) return
  grid.visible = visible
  // 网格线更淡：透明 + 降低不透明度，避免「工程图」感
  grid.traverse((child) => {
    if (child instanceof THREE.LineSegments) {
      const material = child.material as THREE.LineBasicMaterial
      material.transparent = true
      material.opacity = 0.35
    }
  })
}

export interface SceneEnvironmentApplyOptions {
  worldSize: number
  ground?: THREE.Mesh | null
  grid?: THREE.Object3D | null
  /** 网格开关；默认 true（但网格线会更淡） */
  gridVisible?: boolean
  /** 是否应用预设灯光；编辑器由右侧「环境与灯光」面板负责时传 false，避免两套灯光 */
  applyLights?: boolean
}

export const applySceneEnvironmentPreset = (
  scene: THREE.Scene,
  presetId: string,
  options: SceneEnvironmentApplyOptions,
): void => {
  const preset = SCENE_ENVIRONMENT_PRESETS[presetId] ?? SCENE_ENVIRONMENT_PRESETS.neutral
  const { worldSize } = options

  scene.background = getBackgroundTexture(
    preset.background.top,
    preset.background.middle,
    preset.background.bottom,
  )

  if (preset.fog.enabled) {
    const near = worldSize * preset.fog.nearFactor
    const far = worldSize * preset.fog.farFactor
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.set(preset.fog.color)
      scene.fog.near = near
      scene.fog.far = far
    } else {
      scene.fog = new THREE.Fog(preset.fog.color, near, far)
    }
  } else {
    scene.fog = null
  }

  // 灯光：按名字更新或创建，避免单例场景里残留旧参数。
  // 编辑器由右侧面板控制灯光时（applyLights=false），这里完全不碰灯光。
  if (options.applyLights !== false) {
    const upsert = (name: string, create: () => THREE.Light): void => {
      const existing = scene.getObjectByName(name) as THREE.Light | undefined
      if (existing) {
        const next = create()
        existing.color.copy(next.color)
        existing.intensity = next.intensity
        existing.position.copy(next.position)
        return
      }
      const light = create()
      light.name = name
      scene.add(light)
    }

    upsert('scene-key-light', () => {
      const light = new THREE.DirectionalLight(preset.lights.keyColor, preset.lights.keyIntensity)
      light.position.set(12, 24, 12)
      light.castShadow = true
      light.shadow.mapSize.set(2048, 2048)
      light.shadow.bias = -0.0004
      light.shadow.normalBias = 0.02
      return light
    })
    upsert('scene-fill-light', () => {
      const light = new THREE.DirectionalLight(preset.lights.fillColor, preset.lights.fillIntensity)
      light.position.set(-16, 12, -14)
      return light
    })
    upsert('scene-rim-light', () => {
      const light = new THREE.DirectionalLight(preset.lights.rimColor, preset.lights.rimIntensity)
      light.position.set(-6, 20, -26)
      return light
    })
    upsert('scene-ambient-light', () => new THREE.AmbientLight(0xffffff, preset.lights.ambientIntensity))
    upsert(
      'scene-hemisphere-light',
      () =>
        new THREE.HemisphereLight(
          SCENE_PRESENTATION.hemiSky,
          SCENE_PRESENTATION.hemiGround,
          preset.lights.hemiIntensity,
        ),
    )
  }

  if (options.ground) {
    const material = options.ground.material as THREE.MeshStandardMaterial
    material.color.set(preset.ground.color)
    material.roughness = preset.ground.roughness
  }

  applyGridVisibility(options.grid, options.gridVisible ?? true)

  scene.environmentIntensity = preset.environmentIntensity
}