/**
 * 混合视角控制器：轨道（默认）+ 第一人称 + 第三人称。
 *
 * 参考高品质游戏的第三人称相机手感：
 * - 默认保留 OrbitControls（编辑/回看最稳）；
 * - 第一/第三人称跟随选定智能体，鼠标左键拖动旋转视角（yaw/pitch），
 *   位置用指数平滑跟随，避免硬切；
 * - R 复位回轨道视角；
 * - 切换模式只改相机，不碰场景内容与物理。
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

export const useHybridCamera = (options: HybridCameraOptions): HybridCamera => {
  const mode = ref<ViewMode>('orbit')
  let yaw = 0
  let pitch = 0.18
  let dragging = false
  let lastX = 0
  let lastY = 0
  let savedOrbit: { position: THREE.Vector3; target: THREE.Vector3 } | null = null
  const smoothedTarget = new THREE.Vector3()
  const raycaster = new THREE.Raycaster()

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
    pitch = Math.max(-0.55, Math.min(1.05, pitch + dy * 0.003))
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
          const offset = camera.position.clone().sub(target)
          yaw = Math.atan2(offset.x, offset.z)
          const horizontal = Math.hypot(offset.x, offset.z)
          pitch = Math.max(-0.4, Math.min(0.9, Math.atan2(offset.y, horizontal)))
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

    const distance = mode.value === 'first' ? 0.25 : 4.2
    const height = mode.value === 'first' ? 0.75 : 1.4
    const direction = new THREE.Vector3(
      Math.sin(yaw) * Math.cos(pitch),
      Math.sin(pitch),
      Math.cos(yaw) * Math.cos(pitch),
    )
    const desired = smoothedTarget
      .clone()
      .add(new THREE.Vector3(0, height, 0))
      .add(direction.multiplyScalar(distance))

    // 相机碰撞：从跟随点向相机位置发一条射线，命中地面/墙体时把相机拉近，
    // 避免第三人称穿墙穿地。智能体自身排除，避免始终贴着角色。
    const scene = options.scene?.value
    if (scene) {
      const rayDirection = desired.clone().sub(smoothedTarget)
      const rayLength = rayDirection.length()
      raycaster.set(smoothedTarget, rayDirection.normalize())
      raycaster.far = rayLength
      const hit = raycaster
        .intersectObjects(scene.children, true)
        .find((item) => !item.object.name.startsWith('ai-agent-'))
      if (hit) {
        const safeDistance = Math.max(0.35, hit.distance - 0.25)
        desired.copy(smoothedTarget).addScaledVector(rayDirection, safeDistance)
      }
    }

    camera.position.lerp(desired, blend)
    camera.lookAt(smoothedTarget.x, smoothedTarget.y + 0.7, smoothedTarget.z)
  }

  const reset = (): void => {
    setMode('orbit')
  }


  return { mode, setMode, update, reset }
}