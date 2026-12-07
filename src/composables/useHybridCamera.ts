/**
 * 混合视角控制器：轨道（默认）+ 第一人称 + 第三人称。
 *
 * 参考高品质游戏的第三人称相机手感：
 * - 默认保留 OrbitControls（编辑/回看最稳）；
 * - 第一/第三人称跟随选定智能体，鼠标左键拖动旋转视角（yaw/pitch），
 *   位置用指数平滑跟随，避免硬切；
 * - R 复位回轨道视角；
 * - 切换模式只改相机，不碰场景内容与物理。
 *
 * 关于「明明切了第一/第三人称却像在看天空」的坑：
 * 旧实现从轨道相机的高机位（如 (0,27,34) 俯视）反推俯仰角，一进入跟随模式
 * 相机还带着巨大的仰角/俯角，再叠加上高度偏移，第一人称又几乎贴着角色去
 * `lookAt` 角色自身（视线接近垂直，触发万向锁翻转）。这里改成：
 * 1) 进入跟随模式时俯仰角重置到各模式的合理默认值（第三人称略俯视 ~12°、
 *    第一人称水平 0°），而不是沿用轨道机位的角度；
 * 2) 第一人称把相机放到角色眼高、沿视线方向做真正的水平朝向，不再 `lookAt`
 *    脚下那个点，从根上避开垂直退化。
 */
import * as THREE from 'three'
import { onMounted, onUnmounted, ref, watch, type Ref } from 'vue'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls'

export type ViewMode = 'orbit' | 'first' | 'third'

export interface HybridCameraOptions {
  camera: Ref<THREE.PerspectiveCamera | null>
  controls: Ref<OrbitControls | null>
  domElement: Ref<HTMLElement | null>
  /** 用于相机碰撞检测的场景；不传则不做避障 */
  scene?: Ref<THREE.Scene | null>
  /** 当前要跟随的智能体位置；没有可跟随对象时返回 null */
  getTargetPosition: () => THREE.Vector3 | null
}

export interface HybridCamera {
  mode: Ref<ViewMode>
  setMode: (mode: ViewMode) => void
  update: (delta: number) => void
  reset: () => void
}

/** 第一人称眼高（米） */
export const EYE_HEIGHT = 1.65
/** 第三人称注视点高度：略高于脚底，落在角色胸口附近 */
export const FOCUS_HEIGHT = 1.1
/** 第三人称相机与角色的距离（米） */
export const THIRD_DISTANCE = 4.2
/**
 * 进入跟随模式时的默认俯仰角（弧度）。
 * 约定：pitch > 0 表示相机位于注视点上方、向下俯视；< 0 则仰视。
 * 第三人称给一点俯视，保证地面和角色都在画面里，不会一进来就满屏天空。
 */
export const DEFAULT_THIRD_PITCH = 0.22
export const DEFAULT_FIRST_PITCH = 0
/** 各模式的俯仰角允许范围 */
const FIRST_PITCH_RANGE: [number, number] = [-1.2, 1.2]
const THIRD_PITCH_RANGE: [number, number] = [-0.85, 0.55]

export interface FollowCameraComputation {
  position: THREE.Vector3
  lookAt: THREE.Vector3
}

/**
 * 依据跟随目标、偏航/俯仰与模式算出相机位置与注视点。纯函数，便于单测。
 *
 * offsetDir（从注视点指向相机的单位向量）：
 *   (sin(yaw)·cos(pitch), sin(pitch), cos(yaw)·cos(pitch))
 * - 第三人称：相机 = 注视点 + offsetDir·distance，看向注视点；
 *   pitch > 0 → 相机在注视点上方 → 俯视（画面里能看到地面和角色）。
 * - 第一人称：相机放到眼高，视线朝 -offsetDir；pitch = 0 时是纯水平朝向，
 *   不会像旧实现那样几乎垂直看向脚下而翻转成「看天空」。
 */
export const computeFollowCamera = (
  target: THREE.Vector3,
  yaw: number,
  pitch: number,
  mode: 'first' | 'third',
): FollowCameraComputation => {
  const cosP = Math.cos(pitch)
  const offsetDir = new THREE.Vector3(
    Math.sin(yaw) * cosP,
    Math.sin(pitch),
    Math.cos(yaw) * cosP,
  )

  if (mode === 'first') {
    const eye = target.clone().add(new THREE.Vector3(0, EYE_HEIGHT, 0))
    // 相机放在眼点，沿视线反方向挪一丁点，避免和头部模型穿插
    const position = eye.clone().addScaledVector(offsetDir, 0.05)
    const lookAt = eye.clone().addScaledVector(offsetDir, -1)
    return { position, lookAt }
  }

  const focus = target.clone().add(new THREE.Vector3(0, FOCUS_HEIGHT, 0))
  const position = focus.clone().addScaledVector(offsetDir, THIRD_DISTANCE)
  return { position, lookAt: focus }
}

export const useHybridCamera = (options: HybridCameraOptions): HybridCamera => {
  const mode = ref<ViewMode>('orbit')
  let yaw = 0
  let pitch = DEFAULT_THIRD_PITCH
  let dragging = false
  let lastX = 0
  let lastY = 0
  let savedOrbit: { position: THREE.Vector3; target: THREE.Vector3 } | null = null
  const smoothedTarget = new THREE.Vector3()
  const raycaster = new THREE.Raycaster()

  const pitchRange = (): [number, number] =>
    mode.value === 'first' ? FIRST_PITCH_RANGE : THIRD_PITCH_RANGE

  /** 下拉/按钮/输入框上的 pointerdown 不能被视角拖拽拦截，否则选不了视角 */
  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false
    return Boolean(
      target.closest('[data-camera-ui], .ai-view-mode-overlay, select, button, input, label, a'),
    )
  }

  const onPointerDown = (event: PointerEvent): void => {
    if (mode.value === 'orbit' || event.button !== 0 || isInteractiveTarget(event.target)) return
    dragging = true
    lastX = event.clientX
    lastY = event.clientY
    event.preventDefault()
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return
    // pointerup 可能落在窗口外收不到：左键已经松开就结束拖拽
    if ((event.buttons & 1) === 0) {
      dragging = false
      return
    }
    const dx = event.clientX - lastX
    const dy = event.clientY - lastY
    lastX = event.clientX
    lastY = event.clientY
    yaw -= dx * 0.004
    const [minPitch, maxPitch] = pitchRange()
    pitch = Math.max(minPitch, Math.min(maxPitch, pitch + dy * 0.003))
  }

  const onPointerUp = (): void => {
    dragging = false
  }

  // 容器 ref 在 setup 时可能还没挂载：watch 到真实 DOM 后再绑定 pointerdown。
  // pointermove/up 挂 window，鼠标拖出视口也还能继续旋转。
  watch(
    options.domElement,
    (element, previous) => {
      previous?.removeEventListener('pointerdown', onPointerDown)
      element?.addEventListener('pointerdown', onPointerDown)
    },
    { immediate: true, flush: 'post' },
  )
  onMounted(() => {
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
  })
  onUnmounted(() => {
    options.domElement.value?.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
  })

  const setMode = (next: ViewMode): void => {
    const camera = options.camera.value
    const controls = options.controls.value
    if (next === mode.value) return

    if (next === 'orbit') {
      if (savedOrbit && camera && controls) {
        camera.position.copy(savedOrbit.position)
        controls.target.copy(savedOrbit.target)
        controls.update()
      }
      if (controls) controls.enabled = true
    } else {
      if (!savedOrbit && camera && controls) {
        savedOrbit = { position: camera.position.clone(), target: controls.target.clone() }
      }
      if (controls) controls.enabled = false
      const target = options.getTargetPosition()
      if (target) {
        smoothedTarget.copy(target)
        if (camera) {
          // 水平朝向沿用切换前的机位方位，避免「一进跟随就跳到角色背面」；
          // 俯仰角则重置到该模式的合理默认值，不再沿用轨道机位的高仰角。
          const offset = camera.position.clone().sub(target)
          yaw = Math.atan2(offset.x, offset.z)
          pitch = next === 'first' ? DEFAULT_FIRST_PITCH : DEFAULT_THIRD_PITCH
        }
      }
    }
    mode.value = next
  }

  const update = (delta: number): void => {
    if (mode.value === 'orbit') return
    const camera = options.camera.value
    const target = options.getTargetPosition()
    if (!camera || !target) return

    // 指数平滑：低帧率下也不会突然跳，和游戏第三人称的跟随手感一致
    const blend = 1 - Math.pow(0.001, Math.max(delta, 0))
    smoothedTarget.lerp(target, blend)

    const computed = computeFollowCamera(smoothedTarget, yaw, pitch, mode.value)
    const desired = computed.position

    // 相机碰撞：仅第三人称需要——从注视点向相机位置发一条射线，命中地面/墙体时
    // 把相机拉近，避免第三人称穿墙穿地。第一人称相机就在角色头部，无需避障。
    if (mode.value === 'third') {
      const scene = options.scene?.value
      if (scene) {
        const focus = computed.lookAt
        const rayDirection = desired.clone().sub(focus)
        const rayLength = rayDirection.length()
        if (rayLength > 0.001) {
          raycaster.set(focus, rayDirection.normalize())
          raycaster.far = rayLength
          const hit = raycaster
            .intersectObjects(scene.children, true)
            .find((item) => !item.object.name.startsWith('ai-agent-'))
          if (hit) {
            const safeDistance = Math.max(0.35, hit.distance - 0.25)
            desired.copy(focus).addScaledVector(rayDirection, safeDistance)
          }
        }
      }
    }

    camera.position.lerp(desired, blend)
    camera.lookAt(computed.lookAt)
  }

  const reset = (): void => {
    setMode('orbit')
  }

  return { mode, setMode, update, reset }
}