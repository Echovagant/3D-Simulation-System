<template>
  <section class="wb-viewport" aria-label="3D 视口">
    <div class="viewport-head">
      <h3 class="viewport-title">3D 视口</h3>
      <SceneEnvironmentSelector
        v-model:time-of-day="timeOfDay"
        v-model:weather="weather"
        v-model:gridVisible="gridVisible"
      />
      <span class="viewport-meta">{{ metaLabel }}</span>
    </div>
    <div class="viewport-stage">
      <div ref="host" class="viewport-canvas">
        <p v-if="unsupported" class="viewport-fallback">
          当前环境不支持 WebGL，3D 视口不可用（会话与决策功能不受影响）。
        </p>
      </div>
      <!-- 左上角读数：第几回合 · 第几步 · 离目标多远；回看历史的一步时标出来 -->
      <div v-if="hud" class="viewport-hud" data-testid="wb-viewport-hud">
        <span class="viewport-hud-step">R{{ hud.roundIndex }} · S{{ hud.stepIndex }}</span>
        <span class="viewport-hud-distance">
          距目标 {{ hud.distance === null ? '—' : hud.distance.toFixed(2) }} m
        </span>
        <!--
          取快照的路上、没取到，画面都先留住上一帧，所以读数要如实说，
          既不说「回看这一步」，也不说「这一步没有快照」
        -->
        <span v-if="hud.replaying" class="viewport-hud-replay">
          {{
            hud.snapshotError
              ? '快照没取到'
              : hud.snapshotPending
                ? '正在取这一步的快照…'
                : hud.hasSnapshot
                  ? '回看这一步'
                  : '这一步没有快照'
          }}
        </span>
      </div>
    </div>
    <p class="viewport-legend">
      金色 = 受控智能体 · 金线 = 走过的路 · 圆环 = 目标 · 拖拽旋转 / 滚轮缩放
    </p>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RENDER_POWER_PREFERENCE } from '@/config/rendering'
import { boundsFromPoints, fitCameraToContent } from '@/config/sceneFraming'
import { SCENE_PRESENTATION, MATERIAL_PRESETS, applySceneAtmosphere } from '@/config/scenePresentation'
import { enhanceViewport, type ViewportEnhancement } from '@/utils/viewportEnhancement'
import { createGroundMaterial } from '@/utils/groundMaterial'
import { getTimeWeatherValues } from '@/utils/sceneEnvironment'
import { applyEnvironmentToViewport } from '@/utils/sceneEnvironmentRuntime'
import type { SceneEnvironmentLightRig } from '@/utils/sceneEnvironmentApply'
import SceneEnvironmentSelector from '@/components/common/SceneEnvironmentSelector.vue'
import type { GymObservation } from '@/services/api/gymWorkbench'
import type { TrailPoint } from '@/services/gym/stepTrace'
import type { ViewportHud } from '@/stores/gymWorkbenchStore'
import type { SceneTimeOfDay, SceneWeather } from '@/types'
import { buildViewportModel, type ViewportModel } from './viewportModel'

/**
 * 工作台 3D 视口。
 *
 * 场景文档给几何类型/尺寸，观测给位置/目标/完成状态；每次观测更新
 * 只重建内部 Mesh（物体数量很少），相机与控制器保持不动，避免视角跳变。
 * 观测可以是最新的一步，也可以是回看时某一步的快照——对视口来说没有区别。
 *
 * 左上角的读数与贴地的金色轨迹线由调用方给（读数来自当前观测或正在回看的那一行，
 * 轨迹是受控物体从开局走到这一步的位置）。
 *
 * WebGL 不可用（jsdom / 老浏览器 / 远程桌面）时只显示一行说明，
 * 不抛异常、不影响工作台其余功能。
 */
const props = defineProps<{
  scene: Record<string, unknown> | null
  observation: GymObservation | null
  /** 左上角读数；没有会话 / 观测时为 null */
  hud?: ViewportHud | null
  /** 轨迹线的点（贴地）；不足两个点不画 */
  trail?: TrailPoint[]
}>()

const host = ref<HTMLElement | null>(null)
const unsupported = ref(false)
/** 场景环境（时段 × 天气）与网格开关 */
const timeOfDay = ref<SceneTimeOfDay>('noon')
const weather = ref<SceneWeather>('clear')
const gridVisible = ref(false)

const model = computed<ViewportModel>(() => buildViewportModel(props.scene, props.observation))

const metaLabel = computed(() => {
  const agents = model.value.objects.filter((item) => item.isAgent).length
  if (model.value.objects.length === 0) return '等待会话'
  return `${model.value.objects.length} 个物体 · ${agents} 个受控智能体`
})

let renderer: THREE.WebGLRenderer | null = null
let threeScene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let controls: OrbitControls | null = null
let enhancement: ViewportEnhancement | null = null
/** 工作台唯一一套灯光：环境应用只写这一套，避免与预设的 scene-* 灯双倍布光 */
const lightRig: SceneEnvironmentLightRig = {
  ambient: null,
  hemisphere: null,
  sun: null,
  fill: null,
  rim: null,
}
let groundMesh: THREE.Mesh | null = null

/** 应用当前时段/天气：单套灯 rig + 动态天空 + 雨雪粒子 */
const applyWorkbenchEnvironment = (
  time: SceneTimeOfDay,
  weatherValue: SceneWeather,
): void => {
  if (!threeScene) return
  applyEnvironmentToViewport(threeScene, lightRig, getTimeWeatherValues(time, weatherValue), {
    worldSize: 24,
    ground: groundMesh,
    enhancement,
  })
}
/** 地面 PBR 纹理（卸载时释放） */
let groundTextures: THREE.Texture[] = []
let objectGroup: THREE.Group | null = null
let targetGroup: THREE.Group | null = null
let trailLine: THREE.Line | null = null
let frameId = 0
let resizeDebounce: number | null = null
let lastWidth = 0
let lastHeight = 0
let resizeObserver: ResizeObserver | null = null
// 按 uuid 复用 Mesh：轮询/回看时只更新位置与状态，不每次 dispose 重建整组
const objectMeshes = new Map<string, THREE.Mesh>()
const targetMeshes = new Map<string, THREE.Mesh>()
/** 只在第一次拿到内容时自动构图；之后用户自己调过的视角不再被覆盖 */
let hasFramedContent = false

/** 清掉一个 Group 下所有 Mesh 的几何与材质，避免每次观测更新漏显存 */
const disposeGroup = (group: THREE.Group | null): void => {
  if (!group) return
  for (const child of group.children) {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose()
      const material = child.material
      if (Array.isArray(material)) material.forEach((item) => item.dispose())
      else material.dispose()
    }
  }
  group.clear()
}

const makeObjectMesh = (item: ViewportModel['objects'][number]): THREE.Mesh => {
  const scale = item.scale
  let geometry: THREE.BufferGeometry
  if (item.kind === 'sphere') {
    geometry = new THREE.SphereGeometry(Math.max(0.1, scale.x * 0.5), 20, 14)
  } else if (item.kind === 'cylinder') {
    const radius = Math.max(0.1, scale.x * 0.5)
    geometry = new THREE.CylinderGeometry(radius, radius, Math.max(0.1, scale.y), 20)
  } else {
    geometry = new THREE.BoxGeometry(
      Math.max(0.05, scale.x),
      Math.max(0.05, scale.y),
      Math.max(0.05, scale.z),
    )
  }
  const materialPreset = item.isAgent ? MATERIAL_PRESETS.agent : MATERIAL_PRESETS.basic
  const material = new THREE.MeshStandardMaterial({
    color: item.isAgent ? 0xf5b942 : 0x7d8b9c,
    emissive: item.isAgent ? 0x5a3c00 : 0x000000,
    roughness: materialPreset.roughness,
    metalness: materialPreset.metalness,
    transparent: item.done,
    opacity: item.done ? 0.35 : 1,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.position.set(item.position.x, item.position.y, item.position.z)
  mesh.userData = { uuid: item.uuid, kind: item.kind, scale: { ...item.scale } }
  return mesh
}

const makeTargetRing = (target: ViewportModel['targets'][number]): THREE.Mesh => {
  const geometry = new THREE.RingGeometry(0.42, 0.6, 32)
  const material = new THREE.MeshBasicMaterial({
    color: target.done ? 0x34d399 : 0xf5b942,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  })
  const ring = new THREE.Mesh(geometry, material)
  ring.rotation.x = -Math.PI / 2
  ring.position.set(target.x, 0.02, target.z)
  return ring
}

/**
 * 按最新模型增量更新两组 Mesh（相机/控制器不动）。
 *
 * 同一个 uuid 的物体只更新位置与完成态；几何类型或尺寸变了才重建那一条；
 * 观测里不再存在的物体才删除。轮询与回看都不再整组重建。
 */
const rebuildModel = (): void => {
  if (!objectGroup || !targetGroup) return
  const seenObjects = new Set<string>()
  for (const item of model.value.objects) {
    seenObjects.add(item.uuid)
    const existing = objectMeshes.get(item.uuid)
    const sameShape =
      existing &&
      existing.userData.kind === item.kind &&
      JSON.stringify(existing.userData.scale) === JSON.stringify(item.scale)
    if (existing && sameShape) {
      existing.position.set(item.position.x, item.position.y, item.position.z)
      const material = existing.material as THREE.MeshStandardMaterial
      if (material.transparent !== item.done) {
        material.transparent = item.done
        material.needsUpdate = true
      }
      material.opacity = item.done ? 0.35 : 1
      continue
    }
    if (existing) {
      objectGroup.remove(existing)
      existing.geometry.dispose()
      ;(existing.material as THREE.Material).dispose()
    }
    const mesh = makeObjectMesh(item)
    objectMeshes.set(item.uuid, mesh)
    objectGroup.add(mesh)
  }
  for (const [uuid, mesh] of objectMeshes) {
    if (!seenObjects.has(uuid)) {
      objectGroup.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      objectMeshes.delete(uuid)
    }
  }

  const seenTargets = new Set<string>()
  for (const target of model.value.targets) {
    const key = `${target.x}:${target.z}`
    seenTargets.add(key)
    const existing = targetMeshes.get(key)
    if (existing) {
      ;(existing.material as THREE.MeshBasicMaterial).color.set(target.done ? 0x34d399 : 0xf5b942)
      continue
    }
    const ring = makeTargetRing(target)
    targetMeshes.set(key, ring)
    targetGroup.add(ring)
  }
  for (const [key, mesh] of targetMeshes) {
    if (!seenTargets.has(key)) {
      targetGroup.remove(mesh)
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
      targetMeshes.delete(key)
    }
  }

  // 第一次拿到内容时按内容构图（物体不再显得又小又偏）；
  // 之后回看/轮询只更新物体，用户调过的视角不被覆盖
  if (!hasFramedContent && model.value.objects.length > 0 && camera && controls) {
    const framing = fitCameraToContent(
      boundsFromPoints(model.value.objects.map((item) => item.position)),
      {
        position: { x: 7, y: 7, z: 9 },
        fov: 50,
        target: { x: 0, y: 0.6, z: 0 },
      },
    )
    camera.position.set(framing.position.x, framing.position.y, framing.position.z)
    controls.target.set(framing.target.x, framing.target.y, framing.target.z)
    controls.update()
    hasFramedContent = true
  }
}

const disposeTrail = (): void => {
  if (!trailLine) return
  trailLine.geometry.dispose()
  const material = trailLine.material
  if (Array.isArray(material)) material.forEach((item) => item.dispose())
  else material.dispose()
  threeScene?.remove(trailLine)
  trailLine = null
}

/**
 * 轨迹线：受控物体走过的位置连成一条金色细线，贴着地面画（点由调用方抬高一点，
 * 免得和地面网格叠在一起）。不足两个点画不出线，就不画。
 */
const rebuildTrail = (): void => {
  disposeTrail()
  const points = props.trail ?? []
  if (!threeScene || points.length < 2) return
  const geometry = new THREE.BufferGeometry().setFromPoints(
    points.map((point) => new THREE.Vector3(point.x, point.y, point.z)),
  )
  const material = new THREE.LineBasicMaterial({
    color: 0xf5b942,
    transparent: true,
    opacity: 0.85,
  })
  trailLine = new THREE.Line(geometry, material)
  threeScene.add(trailLine)
}

const resize = (): void => {
  if (!renderer || !camera || !host.value) return
  const width = Math.max(1, host.value.clientWidth)
  const height = Math.max(1, host.value.clientHeight)
  // 尺寸没变就不重设：ResizeObserver 回调里同步改 canvas 尺寸会触发
  // 「loop completed with undelivered notifications」告警
  if (width === lastWidth && height === lastHeight) return
  lastWidth = width
  lastHeight = height
  renderer.setSize(width, height, false)
  enhancement?.setSize(width, height)
  camera.aspect = width / height
  camera.updateProjectionMatrix()
}

/**
 * 尺寸变化防抖到稳定后再精确对齐：抽屉展开/收起是 CSS 过渡，宽度每帧都在变，
 * 每帧 setSize 会反复清空 drawing buffer（肉眼可见闪烁）。过渡期间 canvas 由
 * CSS 平滑拉伸显示，220ms 无变化后再一次性对齐——与仿真实验室同一口径。
 */
const scheduleResize = (): void => {
  if (resizeDebounce !== null) window.clearTimeout(resizeDebounce)
  resizeDebounce = window.setTimeout(() => {
    resizeDebounce = null
    resize()
  }, 220)
}

const init = async (): Promise<void> => {
  if (!host.value) return
  // jsdom / 老浏览器没有 WebGL 构造器：直接降级，不去触发无意义的上下文创建
  if (
    typeof WebGL2RenderingContext === 'undefined' &&
    typeof WebGLRenderingContext === 'undefined'
  ) {
    unsupported.value = true
    return
  }
  const canvas = document.createElement('canvas')
  let context: WebGLRenderingContext | WebGL2RenderingContext | null = null
  try {
    context = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
  } catch {
    context = null
  }
  if (!context) {
    unsupported.value = true
    return
  }

  renderer = new THREE.WebGLRenderer({
    canvas,
    context,
    antialias: true,
    // 双显卡笔记本上不让浏览器默认挑核显（见 src/config/rendering.ts）
    powerPreference: RENDER_POWER_PREFERENCE,
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  // 与编辑器/仿真同一条色彩管线：ACES + sRGB，避免评测台画面比其它页面「灰一档」
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  host.value.appendChild(canvas)

  threeScene = new THREE.Scene()
  // 与编辑器/仿真/AI 同一套背景渐变与雾（按 24m 场地换算），不再是一块纯色背景
  applySceneAtmosphere(threeScene, 24)
  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 300)
  camera.position.set(7, 7, 9)

  controls = new OrbitControls(camera, canvas)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.target.set(0, 0.6, 0)
  controls.update()

  // 与编辑器/仿真同一套 SCENE_PRESENTATION 灯光参数
  lightRig.hemisphere = new THREE.HemisphereLight(
    SCENE_PRESENTATION.hemiSky,
    SCENE_PRESENTATION.hemiGround,
    SCENE_PRESENTATION.hemiIntensity,
  )
  threeScene.add(lightRig.hemisphere)
  lightRig.ambient = new THREE.AmbientLight(0xffffff, SCENE_PRESENTATION.ambientIntensity)
  threeScene.add(lightRig.ambient)
  lightRig.sun = new THREE.DirectionalLight(
    SCENE_PRESENTATION.keyLight,
    SCENE_PRESENTATION.keyIntensity,
  )
  lightRig.sun.position.set(12, 24, 12)
  lightRig.sun.castShadow = true
  lightRig.sun.shadow.mapSize.set(2048, 2048)
  lightRig.sun.shadow.bias = -0.0004
  lightRig.sun.shadow.normalBias = 0.02
  threeScene.add(lightRig.sun)
  lightRig.fill = new THREE.DirectionalLight(
    SCENE_PRESENTATION.fillLight,
    SCENE_PRESENTATION.fillIntensity,
  )
  lightRig.fill.position.set(-16, 12, -14)
  threeScene.add(lightRig.fill)
  lightRig.rim = new THREE.DirectionalLight(
    SCENE_PRESENTATION.rimLight,
    SCENE_PRESENTATION.rimIntensity,
  )
  lightRig.rim.position.set(-6, 20, -26)
  threeScene.add(lightRig.rim)
  const gridHelper = new THREE.GridHelper(24, 24, 0x6f7c8c, 0x39414f)
  gridHelper.name = 'Grid'
  threeScene.add(gridHelper)
  // 可见地面：只有 GridHelper 时物体像悬浮在空里，补一块与编辑器同口径的地面，
  // 目标环与轨迹线才有明确的空间参照（地面略低于网格，避免 z-fighting）
  const groundSet = createGroundMaterial(24)
  groundTextures.forEach((texture) => texture.dispose())
  groundTextures = groundSet.textures
  groundMesh = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), groundSet.material)
  groundMesh.rotation.x = -Math.PI / 2
  groundMesh.position.y = -0.02
  threeScene.add(groundMesh)

  objectGroup = new THREE.Group()
  targetGroup = new THREE.Group()
  threeScene.add(objectGroup, targetGroup)
  // 统一接入环境反射（PMREM/RoomEnvironment）与 SMAA；质量档位默认 medium
  enhancement = await enhanceViewport(renderer, threeScene, camera, {
    quality: 'medium',
    preset: 'neutral',
    worldSize: 24,
    ground: groundMesh,
    grid: gridHelper,
    gridVisible: gridVisible.value,
    // 灯光由 lightRig 统一控制，预设不再插第二套灯
    applyLights: false,
    sky: true,
  })
  // 环境在灯光/地面就绪后落一次（含动态天空与雨雪）
  applyWorkbenchEnvironment(timeOfDay.value, weather.value)
  rebuildModel()
  rebuildTrail()
  resize()

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleResize)
    resizeObserver.observe(host.value)
  } else {
    window.addEventListener('resize', scheduleResize)
  }

  const loop = (): void => {
    frameId = window.requestAnimationFrame(loop)
    // 后台标签页不重绘：省 GPU，也避免和背景/其他页面抢上下文
    if (document.hidden) return
    controls?.update()
    if (enhancement) enhancement.render()
    else if (renderer && threeScene && camera) renderer.render(threeScene, camera)
  }
  loop()
}

onMounted(() => {
  void init()
})

watch(model, rebuildModel, { deep: true })
watch(() => props.trail, rebuildTrail, { deep: true })
watch([timeOfDay, weather], ([time, weatherValue]) => {
  applyWorkbenchEnvironment(time, weatherValue)
})
watch(gridVisible, (value) => enhancement?.setGridVisible(value))

onBeforeUnmount(() => {
  window.cancelAnimationFrame(frameId)
  if (resizeDebounce !== null) window.clearTimeout(resizeDebounce)
  resizeDebounce = null
  resizeObserver?.disconnect()
  window.removeEventListener('resize', scheduleResize)
  controls?.dispose()
  disposeGroup(objectGroup)
  disposeGroup(targetGroup)
  objectMeshes.clear()
  targetMeshes.clear()
  disposeTrail()
  enhancement?.dispose()
  enhancement = null
  groundTextures.forEach((texture) => texture.dispose())
  groundTextures = []
  renderer?.dispose()
  // 归还 WebGL 上下文：只 dispose 不 forceContextLoss 时，反复进出 AI 实验室
  // 会把上下文预算耗光，后面进入编辑器/实验室就可能拿不到新的 context
  renderer?.forceContextLoss?.()
  renderer?.domElement.remove()
  renderer = null
  threeScene = null
  camera = null
  groundMesh = null
  lightRig.ambient = null
  lightRig.hemisphere = null
  lightRig.sun = null
  lightRig.fill = null
  lightRig.rim = null
  controls = null
  objectGroup = null
  targetGroup = null
})
</script>

<style scoped>
.wb-viewport {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg-panel);
}

.viewport-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 6px;
}

.viewport-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}

.viewport-meta {
  font-size: 11px;
  color: var(--text-3);
  font-family: var(--font-mono);
}

/* 画布外面包一层：读数叠在画布左上角，不挤占画布，也不挡拖拽 */
.viewport-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  margin: 0 12px;
}

.viewport-canvas {
  position: relative;
  height: 100%;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: #12161c;
}

.viewport-hud {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 2;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 9px;
  background: rgba(18, 22, 28, 0.82);
  border: 1px solid rgba(var(--accent-rgb), 0.35);
  border-radius: var(--radius-sm);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.viewport-hud-distance {
  color: var(--text-2);
}

.viewport-hud-replay {
  color: var(--accent);
}

.viewport-canvas canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.viewport-fallback {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 16px;
  font-size: 12px;
  color: var(--text-3);
  text-align: center;
}

.viewport-legend {
  margin: 0;
  padding: 6px 12px 8px;
  font-size: 11px;
  color: var(--text-3);
}
</style>
