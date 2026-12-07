<template>
  <!-- 这是Three.js渲染的容器，画布会通过JS动态挂载到这个div中 -->
  <div class="viewport-container" ref="containerRef">
    <!-- 变换工具条：选择模式保持原有拖拽，其余模式挂 TransformControls -->
    <div
      class="viewport-mode-toolbar"
      role="toolbar"
      aria-label="变换工具"
      @pointerdown.stop
      @click.stop
    >
      <button
        v-for="tool in TRANSFORM_TOOLS"
        :key="tool.mode"
        type="button"
        class="viewport-mode-button"
        :class="{ active: transformMode === tool.mode }"
        :aria-pressed="transformMode === tool.mode"
        :title="tool.hint"
        @click="setTransformMode(tool.mode)"
      >
        {{ tool.label }}
      </button>
      <label class="viewport-grid-toggle">
        <input v-model="gridVisible" type="checkbox" />
        网格
      </label>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted, watch, nextTick, type Ref } from 'vue'
import { enhanceViewport, type ViewportEnhancement } from '@/utils/viewportEnhancement'

import * as THREE from 'three'
import type { Scene, Camera, WebGLRenderer, Object3D } from 'three'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls'
import { useSceneEditorStore } from '@/stores/sceneEditorStore'
import type { SceneDocument } from '@/types'
import { applyPivotDelta, type GizmoMode, type TransformTriple } from '@/utils/sceneTransform'
import { resolveEnvironment } from '@/utils/sceneEnvironment'
import { syncSkyToEnvironment } from '@/utils/sceneEnvironmentRuntime'

// 定义相机更新事件的数据类型
interface CameraUpdateData {
  type: 'perspective' | 'orthographic'
  aspect?: number
  left?: number
  right?: number
  top?: number
  bottom?: number
}

// 定义性能警告接口
interface PerformanceWarning {
  message: string
  timestamp: number
  details?: Record<string, unknown>
}

// 明确接收的props类型（允许null，但使用时会做非空判断）
const props = defineProps<{
  scene: Scene | null
  camera: Camera | null
  renderer: WebGLRenderer | null
  /**
   * 每帧调用一次的物理推进函数。
   *
   * 参数是 `requestAnimationFrame` 给的时间戳（毫秒）：物理要按**固定步长**推进，
   * 就必须知道「这一帧过了多少真实时间」，否则步进次数会被显示刷新率绑架。
   */
  updatePhysics: (timestamp?: number) => void
}>()

// 声明事件类型
const emit = defineEmits<{
  (e: 'viewport-click', object: Object3D | null, additive: boolean): void
  (e: 'update-camera', cameraData: CameraUpdateData): void
  (e: 'performance-warning', warning: PerformanceWarning): void
}>()

// 容器DOM引用
const containerRef: Ref<HTMLDivElement | null> = ref<HTMLDivElement | null>(null)

// 本地渲染器引用
const localRenderer = ref<WebGLRenderer | null>(null)

// 渲染循环控制
const isRendering = ref(false)

// 初始化射线投射器，用于鼠标交互
const raycaster = new THREE.Raycaster()
const mouse = new THREE.Vector2()
let animationFrameId: number | null = null

/**
 * 拖拽状态。
 *
 * 拾取与相机旋转共用左键：只有**按住物体**时才进入拖拽，并在捕获阶段
 * 阻断 pointerdown 的传播——OrbitControls 收不到这一下，就不会一边拖物体一边转相机。
 */
interface ObjectDragState {
  uuid: string
  object: THREE.Object3D
  pointerId: number
  startClientX: number
  startClientY: number
  /** 物体在拖拽平面上的高度（沿地面水平拖动） */
  planeY: number
  /** 按下点与物体中心的偏移，避免物体瞬间跳到指针下 */
  offset: THREE.Vector3
  beforeDocument: SceneDocument
  moved: boolean
  wasPaused: boolean
}

let dragState: ObjectDragState | null = null
/**
 * 指针移动按帧合并。
 *
 * 高刷新率鼠标的 pointermove 可以到 1000Hz；每来一条就更新 store 会触发
 * 整棵属性面板重渲染。合并到 rAF 后最多每帧一次，拖拽跟手且不抖。
 */
let dragFrameId: number | null = null
let pendingDragPointer: { clientX: number; clientY: number; shiftKey: boolean } | null = null
let gizmoFrameId: number | null = null
let pendingGizmoPointer: { clientX: number; clientY: number } | null = null
const DRAG_THRESHOLD_PX = 4
/** 最近一次左键按下的位置：用来区分「点击」与「转完相机后补发的 click」 */
let pressStart: { x: number; y: number } | null = null
/** 刚拖过相机/物体：抑制随后补发的 click，避免转完视角把选中清掉 */
let suppressNextClick = false

/**
 * 视图交互模式。
 *
 * 默认「选择」保持既有行为（点选 + 按住水平拖动）；其余模式挂 TransformControls。
 * 指针事件由本组件在捕获阶段接管，而不是让 TransformControls 自己监听画布：
 * 这样抓到轴柄的那一下不会漏给 OrbitControls，松手后相机又能正常转。
 */
type TransformMode = 'select' | GizmoMode

const TRANSFORM_TOOLS: Array<{ mode: TransformMode; label: string; hint: string }> = [
  { mode: 'select', label: '选择', hint: '点选与拖动物体' },
  { mode: 'translate', label: '移动', hint: '沿轴移动选中对象' },
  { mode: 'rotate', label: '旋转', hint: '绕轴旋转选中对象' },
  { mode: 'scale', label: '缩放', hint: '缩放选中对象（多选为等比）' },
]

const transformMode = ref<TransformMode>('select')

/**
 * gizmo 拖拽状态。
 *
 * 单选时 TransformControls 直接挂在 mesh 上；多选时挂在一个临时 pivot 上，
 * 松手前用 `items`（拖动开始的变换快照）把 pivot 的变化摊到每个对象。
 */
interface GizmoDragState {
  pointerId: number
  mode: GizmoMode
  beforeDocument: SceneDocument
  moved: boolean
  wasPaused: boolean
  usesPivot: boolean
  pivotStart: TransformTriple | null
  items: Array<{ uuid: string; start: TransformTriple }>
}

let transformControls: TransformControls | null = null
let gizmoHelper: THREE.Object3D | null = null
let gizmoPivot: THREE.Object3D | null = null
let gizmoDrag: GizmoDragState | null = null

/** 判断事件是否来自视口内的界面元素（模式工具条），这些不该触发拾取/拖拽 */
const isUiTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && Boolean(target.closest('.viewport-mode-toolbar'))

/** 屏幕坐标 → 归一化设备坐标 */
const toNdc = (clientX: number, clientY: number): { x: number; y: number } | null => {
  const rect = containerRef.value?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || rect.height <= 0) return null
  return {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
  }
}

/** 读一份对象的当前变换（世界空间；对象都直接挂在 scene 下） */
const readTransform = (object: THREE.Object3D): TransformTriple => ({
  position: { x: object.position.x, y: object.position.y, z: object.position.z },
  rotation: { x: object.rotation.x, y: object.rotation.y, z: object.rotation.z },
  scale: { x: object.scale.x, y: object.scale.y, z: object.scale.z },
})

// Pinia store 是全局单例，直接取用（与 Toolbar.vue 的写法一致）
const sceneEditorStore = useSceneEditorStore()
let resizeObserver: ResizeObserver | null = null
let initRetryCount = 0
const MAX_INIT_RETRIES = 10
/** ResizeObserver 的防抖句柄：容器宽度过渡期间每帧触发，合帧到过渡结束 */
let resizeDebounce: number | null = null
const isUnmounted = ref(false)
/** 环境反射 + SMAA + 质量档位的统一入口 */
let enhancement: ViewportEnhancement | null = null
/** 网格开关：默认关闭，需要时再开；地面始终保留 */
const gridVisible = ref(false)


// 网格开关真正落到渲染对象（之前只在初始化时传一次，勾选后完全没有反馈）
watch(gridVisible, (value) => enhancement?.setGridVisible(value))

/** 右侧「环境与灯光」面板变更：同步动态天空与雨雪粒子 */
const onSceneEnvironmentChange = (event: Event): void => {

  if (!enhancement) return
  const resolved = resolveEnvironment((event as CustomEvent).detail)
  syncSkyToEnvironment(enhancement, resolved)
}

// 调试日志已移除

/**
 * 初始化渲染器：将Three.js的canvas插入到容器中
 */
const initRenderer = () => {
  // 如果组件已卸载，不进行初始化
  if (isUnmounted.value) return

  // 检查props有效性
  if (!props.scene || !props.camera || !props.renderer) {
    // renderer 可能在异步初始化链（initPhysicsWorld 等）尚未产出的窗口期缺席：
    // 与容器尺寸重试同机制等待，而不是静默放弃（静默放弃 = 画布永久黑屏）。
    initRetryCount++
    if (initRetryCount < MAX_INIT_RETRIES) {
      setTimeout(() => {
        if (!isUnmounted.value) {
          initRenderer()
        }
      }, 200)
    } else {
      console.warn('[Viewport] 渲染器初始化重试耗尽——检查场景编辑器的初始化链路')
    }
    return
  }

  // 确保容器存在且尺寸有效
  const container = containerRef.value
  if (!container) {
    return
  }

  const containerWidth = container.clientWidth
  const containerHeight = container.clientHeight

  // 如果容器尺寸无效（小于10像素），等待一下再尝试
  if (containerWidth < 10 || containerHeight < 10) {
    initRetryCount++
    if (initRetryCount < MAX_INIT_RETRIES) {
      setTimeout(() => {
        if (!isUnmounted.value) {
          initRenderer()
        }
      }, 200)
    } else {
      // 使用备用尺寸
      props.renderer.setSize(800, 600, false)
      if (!container.contains(props.renderer.domElement)) {
        container.appendChild(props.renderer.domElement)
      }
      localRenderer.value = props.renderer
    }
    return
  }

  // 重置重试计数
  initRetryCount = 0

  // 设置渲染器尺寸与相机比例
  // handleResize 会一并发出 update-camera：相机的宽高比必须跟着真实视口走
  handleResize()

  // 如果canvas不在容器中，则添加
  if (!container.contains(props.renderer.domElement)) {
    container.appendChild(props.renderer.domElement)
  }

  // 更新本地引用
  localRenderer.value = props.renderer

  // 环境反射 + SMAA：renderer 就绪后创建；卸载时由 onUnmounted 释放
  if (!enhancement && props.scene && props.camera && props.renderer) {
    void enhanceViewport(props.renderer, props.scene, props.camera, {
      quality: 'medium',
      preset: 'neutral',
      worldSize: 40,
      ground: props.scene.getObjectByName('Ground') as THREE.Mesh | undefined,
      grid: props.scene.getObjectByName('Grid'),
      gridVisible: gridVisible.value,
      // 灯光由右侧「环境与灯光」面板统一控制，预设不再插一套灯光
      applyLights: false,
      // 场景编辑器也显示动态天空；只做天空/雾，不覆盖右侧面板的灯光
      sky: true,
    }).then((instance) => {
      if (isUnmounted.value) {
        instance.dispose()
        return
      }
      enhancement = instance
      // 首帧就按当前 store 环境同步天空/天气（加载存档时不会被默认天空覆盖）
      syncSkyToEnvironment(instance, resolveEnvironment(sceneEditorStore.environment))
    })
  }
}

/**
 * 渲染循环：持续渲染场景
 *
 * `timestamp` 是 requestAnimationFrame 回调的第一个参数（毫秒时间戳），
 * 原样传给物理推进函数——固定步长累加器需要它来算真实时间。
 */
const renderLoop = (timestamp?: number) => {
  // 如果组件已卸载，停止渲染
  if (isUnmounted.value) return

  if (!props.scene || !props.camera || !props.renderer || !isRendering.value) {
    // 如果props为空或渲染已停止，跳过渲染
    animationFrameId = requestAnimationFrame(renderLoop)
    return
  }

  // 后台标签页不推进物理、不重绘：省 GPU，回到前台再继续
  if (document.hidden) {
    animationFrameId = requestAnimationFrame(renderLoop)
    return
  }

  // 调用物理更新函数
  if (props.updatePhysics) {
    try {
      props.updatePhysics(timestamp)
    } catch (error) {
      // 在store中记录错误
      sceneEditorStore.addPhysicsError('Viewport物理更新失败', error as Error)
    }
  }

  // 渲染场景：统一走环境反射 + SMAA 的后处理链
  if (import.meta.env.DEV) {
    // 开发环境下测量单帧渲染耗时，超过 16ms（60fps 帧预算）时记入 store 并广播
    const startTime = performance.now()
    if (enhancement) enhancement.render()
    else props.renderer.render(props.scene, props.camera)
    const renderTime = performance.now() - startTime

    if (renderTime > 16) {
      const warning: PerformanceWarning = {
        message: `渲染耗时超过阈值: ${renderTime.toFixed(2)}ms`,
        timestamp: Date.now(),
        details: {
          renderTime: renderTime,
          threshold: 16,
        },
      }

      // 在store中记录性能警告
      sceneEditorStore.addPerformanceWarning(warning.message, warning.details)

      // 发出性能警告事件
      emit('performance-warning', warning)
    }
  } else {
    // 生产环境直接渲染
    if (enhancement) enhancement.render()
    else props.renderer.render(props.scene, props.camera)
  }

  animationFrameId = requestAnimationFrame(renderLoop)
}

/**
 * 启动渲染循环
 */
const startRendering = () => {
  if (isRendering.value) return
  isRendering.value = true
  sceneEditorStore.renderState.isRenderLoopActive = true
  renderLoop()
}

/**
 * 停止渲染循环
 */
const stopRendering = () => {
  isRendering.value = false
  sceneEditorStore.renderState.isRenderLoopActive = false
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId)
  }
}

// ── TransformControls（移动 / 旋转 / 缩放） ──────────────────────────────

/** TransformControls 的公开方法只认 NDC 坐标；这里造一个最小的指针对象 */
const gizmoPointer = (clientX: number, clientY: number, button: number): PointerEvent | null => {
  const ndc = toNdc(clientX, clientY)
  if (!ndc) return null
  return { x: ndc.x, y: ndc.y, button } as unknown as PointerEvent
}

/** 多选时承载 gizmo 的临时 pivot：无几何体，不会被射线拾取，也不会进场景导出 */
const ensureGizmoPivot = (scene: THREE.Scene): THREE.Object3D => {
  if (!gizmoPivot) {
    gizmoPivot = new THREE.Object3D()
    gizmoPivot.name = '__gizmo-pivot__'
  }
  if (gizmoPivot.parent !== scene) {
    gizmoPivot.parent?.remove(gizmoPivot)
    scene.add(gizmoPivot)
  }
  return gizmoPivot
}

const removeGizmoPivot = () => {
  if (!gizmoPivot) return
  gizmoPivot.parent?.remove(gizmoPivot)
  gizmoPivot = null
}

/** 卸载 gizmo：detach + 从场景移除辅助对象 + dispose 几何/材质 */
const disposeTransformControls = () => {
  if (transformControls) {
    try {
      transformControls.detach()
    } catch {
      // detach 失败不该阻断清理
    }
    transformControls.dispose()
    transformControls = null
  }
  if (gizmoHelper) {
    gizmoHelper.parent?.remove(gizmoHelper)
    gizmoHelper = null
  }
}

/** 当前模式/选择变化后，把 gizmo 重新挂到正确的对象上 */
const syncTransformControls = () => {
  if (gizmoDrag) return

  const scene = props.scene
  const camera = props.camera
  const selected = sceneEditorStore.selectedObjects.filter((item) => item.threeObject)

  if (transformMode.value === 'select' || !scene || !camera || selected.length === 0) {
    disposeTransformControls()
    removeGizmoPivot()
    return
  }

  if (!transformControls) {
    // 不传 domElement：指针事件由本组件在捕获阶段驱动，
    // 避免 TransformControls 自己的 pointerdown 抢在 OrbitControls 之前/之后抢事件。
    transformControls = new TransformControls(camera)
  } else if (transformControls.camera !== camera) {
    transformControls.camera = camera
  }

  if (!gizmoHelper) gizmoHelper = transformControls.getHelper()
  if (gizmoHelper.parent !== scene) {
    gizmoHelper.parent?.remove(gizmoHelper)
    scene.add(gizmoHelper)
  }

  transformControls.setMode(transformMode.value as GizmoMode)

  if (selected.length === 1) {
    removeGizmoPivot()
    transformControls.attach(selected[0].threeObject as THREE.Object3D)
    return
  }

  // 多选：pivot 放在选区世界包围盒中心
  const box = new THREE.Box3()
  selected.forEach((item) => box.expandByObject(item.threeObject as THREE.Object3D))
  const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
  const pivot = ensureGizmoPivot(scene)
  pivot.position.copy(center)
  pivot.rotation.set(0, 0, 0)
  pivot.scale.set(1, 1, 1)
  pivot.updateMatrixWorld(true)
  transformControls.attach(pivot)
}

/** 切换工具条模式；切换时中止进行中的 gizmo 拖拽 */
const setTransformMode = (mode: TransformMode) => {
  if (transformMode.value === mode) return
  endGizmoDrag()
  transformMode.value = mode
  if (containerRef.value) containerRef.value.style.cursor = ''
  syncTransformControls()
}

/** 中止进行中的 gizmo 拖拽（切换模式 / 卸载时用） */
const endGizmoDrag = () => {
  const state = gizmoDrag
  if (!state) return
  // 退出前把最后一帧补上；取消未执行的 rAF，避免结束后又更新一次
  flushPendingGizmoMove()
  gizmoDrag = null
  window.removeEventListener('pointermove', handleGizmoPointerMove, true)
  window.removeEventListener('pointerup', handleGizmoPointerUp, true)
  window.removeEventListener('pointercancel', handleGizmoPointerUp, true)
  try {
    transformControls?.pointerUp(null)
  } catch {
    // 指针对象缺失时 pointerUp 可能抛错：清理不能被它挡住
  }
  sceneEditorStore.simulationState.isPaused = state.wasPaused
}

/**
 * 尝试开始 gizmo 拖拽。
 *
 * 返回 true 表示这一下已经归 gizmo 所有（调用方不要再做拾取/相机旋转）。
 */
const startGizmoDrag = (event: PointerEvent): boolean => {
  const controls = transformControls
  if (!controls || !controls.object || transformMode.value === 'select') return false

  const pointer = gizmoPointer(event.clientX, event.clientY, event.button)
  if (!pointer) return false

  controls.pointerHover(pointer)
  if (!controls.axis) return false

  // 抓到轴柄：阻断传播，OrbitControls 收不到这一下，相机不会跟着转
  event.stopPropagation()
  event.preventDefault()
  suppressNextClick = true

  const selected = sceneEditorStore.selectedObjects.filter((item) => item.threeObject)
  const usesPivot = selected.length > 1 && controls.object === gizmoPivot

  gizmoDrag = {
    pointerId: event.pointerId,
    mode: transformMode.value as GizmoMode,
    beforeDocument: sceneEditorStore.snapshotForHistory(),
    moved: false,
    wasPaused: sceneEditorStore.simulationState.isPaused,
    usesPivot,
    pivotStart: usesPivot ? readTransform(controls.object) : null,
    items: selected.map((item) => ({
      uuid: item.uuid,
      start: readTransform(item.threeObject as THREE.Object3D),
    })),
  }

  // 拖拽期间停物理：否则刚体每帧把 mesh 拉回去
  sceneEditorStore.simulationState.isPaused = true
  controls.pointerDown(pointer)

  window.addEventListener('pointermove', handleGizmoPointerMove, true)
  window.addEventListener('pointerup', handleGizmoPointerUp, true)
  window.addEventListener('pointercancel', handleGizmoPointerUp, true)
  return true
}

/** 把最新一次 gizmo 指针位置落到对象上（每帧最多一次） */
const flushGizmoMove = () => {
  const current = gizmoDrag
  const point = pendingGizmoPointer
  pendingGizmoPointer = null
  if (!current || !point) return

  const controls = transformControls
  if (!controls) return
  const pointer = gizmoPointer(point.clientX, point.clientY, -1)
  if (!pointer) return
  try {
    controls.pointerMove(pointer)
  } catch {
    // 卸载/切换模式时控件可能已销毁：这一步失败不应挡住收尾
    return
  }

  if (!current.moved) {
    // 第一次真正移动才入历史栈：点一下轴柄不留空撤销
    sceneEditorStore.pushHistory('变换物体', current.beforeDocument)
    current.moved = true
  }

  if (current.usesPivot && gizmoPivot && current.pivotStart) {
    const results = applyPivotDelta(
      current.items.map((item) => item.start),
      current.pivotStart,
      readTransform(gizmoPivot),
      current.mode,
    )
    // 多选拖拽一次更新全部对象：逐个 updateObject 会复制 N 次 objects 数组
    sceneEditorStore.updateObjects(
      current.items.map((item, index) => ({
        uuid: item.uuid,
        properties: results[index],
      })),
    )
    return
  }

  if (controls.object) {
    const uuid = current.items[0]?.uuid
    if (uuid) {
      sceneEditorStore.updateObjects([{ uuid, properties: readTransform(controls.object) }])
    }
  }
}

/** gizmo 拖动中：把指针位置攒到下一帧，避免 1000Hz 的 move 事件反复重渲染面板 */
const handleGizmoPointerMove = (event: PointerEvent) => {
  if (!gizmoDrag) return

  // 捕获阶段拦下 move：OrbitControls 挂在画布上，收不到就不会偷偷转相机
  event.stopPropagation()
  event.preventDefault()

  pendingGizmoPointer = { clientX: event.clientX, clientY: event.clientY }
  if (gizmoFrameId !== null) return
  gizmoFrameId = requestAnimationFrame(() => {
    gizmoFrameId = null
    flushGizmoMove()
  })
}

/** 结束 gizmo 拖拽前把最后一帧位置补上，避免松手位置与画面差一帧 */
const flushPendingGizmoMove = () => {
  if (gizmoFrameId !== null) {
    cancelAnimationFrame(gizmoFrameId)
    gizmoFrameId = null
  }
  flushGizmoMove()
}

const handleGizmoPointerUp = (event: PointerEvent) => {
  const state = gizmoDrag
  if (!state) return

  event.stopPropagation()
  // 松手前补最后一帧，保证最终位置不落后于指针
  flushPendingGizmoMove()
  gizmoDrag = null
  window.removeEventListener('pointermove', handleGizmoPointerMove, true)
  window.removeEventListener('pointerup', handleGizmoPointerUp, true)
  window.removeEventListener('pointercancel', handleGizmoPointerUp, true)

  try {
    transformControls?.pointerUp(gizmoPointer(event.clientX, event.clientY, 0))
  } catch {
    // 指针对象缺失时 pointerUp 可能抛错：恢复暂停状态不能被它挡住
  }
  sceneEditorStore.simulationState.isPaused = state.wasPaused
}

/**
 * 处理鼠标点击：检测点击的3D物体
 */
const handleClick = (event: MouseEvent) => {
  if (!props.scene || !props.camera || !props.renderer) return
  if (isUiTarget(event.target)) return

  // 转相机或拖物体后浏览器补发的 click 不是「点选」，不能拿它改选中
  if (suppressNextClick) {
    suppressNextClick = false
    return
  }

  // 计算鼠标在标准化设备坐标中的位置（-1到1）
  // 必须用容器的边界矩形换算，clientWidth/clientHeight 会忽略容器在视口中的偏移
  if (!containerRef.value) return
  const rect = containerRef.value.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return

  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

  // 射线检测：只检测 store 管理的对象，避免命中地面/辅助线后选中一个不存在的对象
  raycaster.setFromCamera(mouse, props.camera)

  const pickable = sceneEditorStore.objects
    .filter((item) => item.visible !== false && item.threeObject)
    .map((item) => item.threeObject as THREE.Object3D)

  const intersects = pickable.length > 0 ? raycaster.intersectObjects(pickable, true) : []

  // 触发点击事件
  const clickedObject = intersects.length > 0 ? intersects[0].object : null
  emit('viewport-click', clickedObject, Boolean(event.ctrlKey || event.metaKey || event.shiftKey))
}

/** 从命中的子对象往上找到 store 里登记的根对象（模型是 Group，命中是子 mesh） */
const findStoreRoot = (object: Object3D): Object3D | null => {
  let root: Object3D = object
  while (root.parent && root.parent !== props.scene) root = root.parent
  return sceneEditorStore.objects.some((item) => item.uuid === root.uuid) ? root : null
}

/** 把屏幕坐标换成命中结果；只检测 store 管理的对象，地面/辅助线永远选不中 */
const pickAtClient = (
  clientX: number,
  clientY: number,
): { root: Object3D; point: THREE.Vector3 } | null => {
  if (!containerRef.value || !props.camera) return null
  const rect = containerRef.value.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null

  mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1
  mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(mouse, props.camera)

  const pickable = sceneEditorStore.objects
    .filter((item) => item.visible !== false && item.threeObject)
    .map((item) => item.threeObject as Object3D)
  const intersects = pickable.length > 0 ? raycaster.intersectObjects(pickable, true) : []
  if (intersects.length === 0) return null

  const root = findStoreRoot(intersects[0].object)
  if (!root) return null
  return { root, point: intersects[0].point.clone() }
}

/** 射线与「过 planeY 的水平面」的交点；相机与地面平行时可能没有交点 */
const intersectHorizontalPlane = (
  clientX: number,
  clientY: number,
  planeY: number,
): THREE.Vector3 | null => {
  if (!containerRef.value || !props.camera) return null
  const rect = containerRef.value.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null

  mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1
  mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(mouse, props.camera)

  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY)
  const point = new THREE.Vector3()
  return raycaster.ray.intersectPlane(plane, point) ? point : null
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/**
 * 按住物体开始拖拽。
 *
 * 在**捕获阶段**调用并阻断传播：OrbitControls 挂在 canvas 上，
 * 它收不到 pointerdown 就不会启动相机旋转。
 */
const handlePointerDown = (event: PointerEvent) => {
  if (event.button !== 0) return
  // 模式工具条是界面控件，不参与 3D 拾取
  if (isUiTarget(event.target)) return

  // 记录按下点：无论后面是「拖物体」还是「交给 OrbitControls 转相机」，
  // 松手后的 click 都要靠它判断是不是一次真正的点选
  pressStart = { x: event.clientX, y: event.clientY }
  suppressNextClick = false

  // 移动/旋转/缩放模式：抓到轴柄就把这一下交给 gizmo，后面的拾取与相机旋转都跳过
  if (startGizmoDrag(event)) return

  const hit = pickAtClient(event.clientX, event.clientY)
  if (!hit) return

  event.stopPropagation()
  event.preventDefault()

  // 立即选中：不用等浏览器补发 click，拖动过程中属性面板就能看到。
  // Ctrl / Cmd / Shift 为多选切换；组内成员会自动选中整组。
  sceneEditorStore.setSelectedObject(hit.root.uuid, {
    additive: Boolean(event.ctrlKey || event.metaKey || event.shiftKey),
  })
  // 选中已经在 pointerdown 落地，浏览器补发的 click 不要再改一次
  // （多选时若再走一遍 additive，会把自己刚加上的对象又切掉）
  suppressNextClick = true

  // 变换模式下的拖动物体交给 gizmo：旧的「按住水平拖动」只在选择模式启用
  if (transformMode.value !== 'select') return
  if (sceneEditorStore.selectedObjectUuids.length !== 1) return

  dragState = {
    uuid: hit.root.uuid,
    object: hit.root,
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    planeY: hit.root.position.y,
    offset: new THREE.Vector3(
      hit.root.position.x - hit.point.x,
      0,
      hit.root.position.z - hit.point.z,
    ),
    beforeDocument: sceneEditorStore.snapshotForHistory(),
    moved: false,
    wasPaused: sceneEditorStore.simulationState.isPaused,
  }

  // 拖拽期间停物理：否则刚体每帧把 mesh 拉回去，拖起来像在跟弹簧较劲
  sceneEditorStore.simulationState.isPaused = true
  if (containerRef.value) {
    containerRef.value.style.cursor = 'grabbing'
    try {
      containerRef.value.setPointerCapture(event.pointerId)
    } catch {
      // jsdom / 老浏览器不支持指针捕获：window 监听仍能收到 move/up
    }
  }

  window.addEventListener('pointermove', handlePointerMove, { passive: false })
  window.addEventListener('pointerup', handlePointerUp)
  window.addEventListener('pointercancel', handlePointerUp)
}

/** 把最新一次拖拽指针位置落到对象上（每帧最多一次） */
const flushDragMove = () => {
  const state = dragState
  const pending = pendingDragPointer
  pendingDragPointer = null
  if (!state || !pending) return

  if (!state.moved) {
    const distance = Math.hypot(
      pending.clientX - state.startClientX,
      pending.clientY - state.startClientY,
    )
    if (distance < DRAG_THRESHOLD_PX) return

    // 第一次真正移动才入历史栈：单击选中不会留下一条空撤销
    sceneEditorStore.pushHistory('拖动物体', state.beforeDocument)
    state.moved = true
  }

  const point = intersectHorizontalPlane(pending.clientX, pending.clientY, state.planeY)
  if (!point) return

  // 留 0.4 米边距：物体中心不能被拖到地面边缘之外
  const half = Math.max(1, sceneEditorStore.worldSize / 2 - 0.4)
  // 按住 Shift 吸附到 0.5 米网格：教学/展厅里要精确对齐时不用去属性面板敲数字
  const snap = (value: number): number => (pending.shiftKey ? Math.round(value * 2) / 2 : value)
  const x = clamp(snap(point.x + state.offset.x), -half, half)
  const z = clamp(snap(point.z + state.offset.z), -half, half)
  // 指针没真正移动时不触发 store 更新：省掉一整轮面板重渲染
  if (
    Math.abs(x - state.object.position.x) < 0.0005 &&
    Math.abs(z - state.object.position.z) < 0.0005
  ) {
    return
  }

  sceneEditorStore.updateObject(state.uuid, {
    position: { x, y: state.planeY, z },
  })
}

const handlePointerMove = (event: PointerEvent) => {
  if (!dragState) return
  // preventDefault 必须同步调用：等到 rAF 再调就挡不住浏览器手势
  event.preventDefault()
  pendingDragPointer = {
    clientX: event.clientX,
    clientY: event.clientY,
    shiftKey: event.shiftKey,
  }
  if (dragFrameId !== null) return
  dragFrameId = requestAnimationFrame(() => {
    dragFrameId = null
    flushDragMove()
  })
}

/** 松手/取消前补最后一帧，并取消未执行的 rAF */
const flushPendingDragMove = () => {
  if (dragFrameId !== null) {
    cancelAnimationFrame(dragFrameId)
    dragFrameId = null
  }
  flushDragMove()
}

const handlePointerUp = () => {
  const state = dragState
  if (!state) return
  flushPendingDragMove()
  dragState = null

  // 恢复用户原来的暂停状态：本来暂停就继续暂停，本来在跑就继续跑
  sceneEditorStore.simulationState.isPaused = state.wasPaused
  if (containerRef.value) {
    containerRef.value.style.cursor = ' '
    try {
      containerRef.value.releasePointerCapture(state.pointerId)
    } catch {
      // 没捕获成功时释放会抛错：忽略
    }
  }

  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('pointerup', handlePointerUp)
  window.removeEventListener('pointercancel', handlePointerUp)
}

/** 松手时记录这一次按下有没有移动过：移动过就抑制随后补发的 click */
const handleContainerPointerUp = (event: PointerEvent) => {
  if (event.button !== 0 || !pressStart) return
  const distance = Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y)
  if (distance > DRAG_THRESHOLD_PX) suppressNextClick = true
  pressStart = null
}

/** 悬停到可拖拽物体上时把光标换成抓取手型；gizmo 模式下同时刷新轴柄命中的光标 */
const handleHover = (event: PointerEvent) => {
  if (dragState || gizmoDrag || !containerRef.value) return
  if (isUiTarget(event.target)) {
    containerRef.value.style.cursor = ''
    return
  }

  if (transformMode.value !== 'select' && transformControls?.object) {
    const pointer = gizmoPointer(event.clientX, event.clientY, -1)
    if (pointer) {
      transformControls.pointerHover(pointer)
      containerRef.value.style.cursor = transformControls.axis ? 'grab' : ''
      return
    }
  }

  const hit = pickAtClient(event.clientX, event.clientY)
  containerRef.value.style.cursor = hit ? 'grab' : ''
}

/**
 * 处理尺寸变化：调整渲染器和相机
 */
const handleResize = () => {
  if (!containerRef.value || !props.renderer || !props.camera) return

  const { clientWidth, clientHeight } = containerRef.value
  // 尺寸为 0 时算出来的比例是 NaN，会让整个投影矩阵失效
  if (clientWidth <= 0 || clientHeight <= 0) return

  props.renderer.setSize(clientWidth, clientHeight, false)
  enhancement?.setSize(clientWidth, clientHeight)

  // 发送事件让父组件更新相机，而不是直接修改props
  // 仅对透视相机/正交相机处理aspect（解决"updateProjectionMatrix不存在"的问题）
  if (props.camera instanceof THREE.PerspectiveCamera) {
    emit('update-camera', {
      type: 'perspective',
      aspect: clientWidth / clientHeight,
    })
  } else if (props.camera instanceof THREE.OrthographicCamera) {
    // 正交相机特殊处理（根据需要调整）
    emit('update-camera', {
      type: 'orthographic',
      left: -clientWidth / 2,
      right: clientWidth / 2,
      top: clientHeight / 2,
      bottom: -clientHeight / 2,
    })
  }

  // ⚠️ 同步补一帧渲染：setSize 重置 drawing buffer（清空画布），渲染循环的
  // 下一帧在下一个 rAF 才到——清空帧会被合成器采样输出成黑闪（侧边栏
  // hover 展开每次交互闪 1-2 次的最终根因）。同一回调内立即 render，
  // 清空帧被新内容覆盖，合成器无空帧可采。
  if (props.scene) {
    props.renderer.render(props.scene, props.camera)
  }
}

// 生命周期
onMounted(() => {
  const container = containerRef.value
  if (!container) {
    return
  }

  // 使用nextTick确保DOM完全渲染后再初始化
  nextTick(() => {
    // 初始化渲染器
    initRenderer()

    // 右侧环境面板变更时同步天空/天气（灯光仍由面板统一控制）
    window.addEventListener('apply-scene-environment', onSceneEnvironmentChange)

    // 启动渲染循环
    startRendering()

    // gizmo：挂载时按当前模式/选择同步一次（通常还没有选择，是空操作）
    syncTransformControls()

    // 绑定点击事件（选中/取消选中）
    container.addEventListener('click', handleClick)
    // 拖拽：捕获阶段拦下按在物体上的 pointerdown，避免 OrbitControls 同时转相机
    container.addEventListener('pointerdown', handlePointerDown, true)
    container.addEventListener('pointerup', handleContainerPointerUp)
    container.addEventListener('pointermove', handleHover)
    pressStart = null
    suppressNextClick = false
    container.addEventListener('pointerleave', () => {
      if (!dragState && containerRef.value) containerRef.value.style.cursor = ''
    })

    // 监听尺寸变化（使用ResizeObserver替代useThree.size，避免依赖）。
    // ⚠️ 回调防抖：侧边栏 hover 展开是 CSS 过渡，宽度每帧都在变——
    // ResizeObserver 每帧触发 setSize 会反复重置 drawing buffer（清空画布）
    // → 肉眼可见的闪烁。防抖到过渡结束后一次性精确对齐；过渡期间 canvas
    // 由 CSS width/height 100% 平滑拉伸显示，无跳变。
    resizeObserver = new ResizeObserver(() => {
      if (resizeDebounce !== null) window.clearTimeout(resizeDebounce)
      resizeDebounce = window.setTimeout(() => {
        resizeDebounce = null
        if (!isUnmounted.value) handleResize()
      }, 220)
    })
    resizeObserver.observe(container)
  })
})

onUnmounted(() => {
  // 标记组件已卸载
  isUnmounted.value = true

  // 清理环境事件监听
  window.removeEventListener('apply-scene-environment', onSceneEnvironmentChange)

  // 清理渲染循环
  stopRendering()

  // 清理防抖
  if (resizeDebounce !== null) {
    window.clearTimeout(resizeDebounce)
    resizeDebounce = null
  }

  // 移除事件监听
  const container = containerRef.value
  if (container) {
    container.removeEventListener('click', handleClick)
    container.removeEventListener('pointerdown', handlePointerDown, true)
    container.removeEventListener('pointerup', handleContainerPointerUp)
    container.removeEventListener('pointermove', handleHover)
  }

  // 拖到一半卸载：把 window 上的临时监听与暂停状态收干净
  if (dragState) {
    dragState = null
    sceneEditorStore.simulationState.isPaused = false
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', handlePointerUp)
    window.removeEventListener('pointercancel', handlePointerUp)
  }

  // gizmo：中止拖拽、detach、移除辅助对象并 dispose
  endGizmoDrag()
  disposeTransformControls()
  removeGizmoPivot()

  // 释放环境反射与后处理资源
  enhancement?.dispose()
  enhancement = null

  // 停止尺寸监听
  if (resizeObserver) {
    resizeObserver.disconnect()
  }
})

// 监听props变化（场景/相机/渲染器更新时重新初始化）
watch(
  () => [props.scene, props.camera, props.renderer],
  (newValues) => {    // 只有当所有三个值都存在时，才重新初始化渲染器
    if (newValues[0] && newValues[1] && newValues[2]) {
      // 确保canvas已添加到DOM中
      const renderer = newValues[2]
      if (
        containerRef.value &&
        renderer instanceof THREE.WebGLRenderer &&
        !containerRef.value.contains(renderer.domElement)
      ) {
        containerRef.value.appendChild(renderer.domElement)
      }

      // 重新初始化渲染器尺寸与相机比例
      // 相机可能比视口晚到（物理引擎是异步加载的）：
      // 这一步必须把比例重新发出去，否则画面会一直停在初始的 4:3。
      const container = containerRef.value
      if (container) {
        handleResize()
      }
    }
  },
)

// 监听场景/相机/模式/选择变化：gizmo 要跟着重新挂载或卸载
watch(
  () => [
    props.scene,
    props.camera,
    transformMode.value,
    sceneEditorStore.selectedObjectUuids.join('|'),
  ],
  () => {
    if (!gizmoDrag) syncTransformControls()
  },
)

// 监听 store 的仿真状态
//
// ⚠️ 这里**只能**启动渲染，不能因为标志变 false 就停：
// `renderState.isSimulationRunning` 是「仿真/记账循环是否在跑」的标志，
// 「暂停模拟」会把它置为 false。若把它当成渲染开关，暂停就会把整个画布冻住
// （画面不再刷新、连相机都转不动）。
// 渲染循环的生命周期归组件所有：挂载时启动，卸载时停止。
watch(
  () => sceneEditorStore.renderState.isSimulationRunning,
  (newState) => {
    if (newState && !isRendering.value) {
      startRendering()
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.viewport-container {
  width: 100%;
  height: 100%;
  min-height: 500px; /* 确保有最小高度 */
  overflow: hidden;
  position: relative;
  background-color: var(--bg-canvas); /* 深色背景，便于区分3D物体 */
  transition: background-color 0.5s ease; /* 添加过渡效果 */
}

/* 窄屏（编辑器上下布局）：父容器固定 420px，子视口不再强制 500px，否则溢出 */
@media (max-width: 992px) {
  .viewport-container {
    min-height: 0;
  }
}

/* 变换工具条：贴在视口左上角，只拦截自己的点击 */
.viewport-mode-toolbar {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: rgba(16, 20, 26, 0.86);
  backdrop-filter: blur(8px);
}

/* 网格开关：默认关闭，需要时再开；只保留一个朴素复选框，不抢视口 */
.viewport-grid-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
}

.viewport-mode-button {
  padding: 4px 10px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
  background-color: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  transition:
    background-color 0.2s,
    color 0.2s,
    border-color 0.2s;
}

.viewport-mode-button:hover {
  color: var(--text-1);
  background-color: var(--bg-hover);
}

.viewport-mode-button.active {
  color: var(--accent);
  background-color: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.4);
}

/* 组件加载时的特殊样式 */
.viewport-container.loading {
  background-color: var(--bg-inset); /* 加载时的背景色 */
  animation: pulse 2s infinite; /* 脉冲动画 */
}

@keyframes pulse {
  0% {
    border-color: var(--accent);
  }
  50% {
    border-color: var(--success);
  }
  100% {
    border-color: var(--accent);
  }
}

/* 确保Three.js画布占满容器 */
:deep(canvas) {
  display: block;
  width: 100% !important;
  height: 100% !important;
  touch-action: none; /* 禁用触摸缩放，避免交互冲突 */
}
</style>
