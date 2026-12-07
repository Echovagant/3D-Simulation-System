/**
 * 仿真实验室「角色漫游」控制器。
 *
 * 一个自包含的第三人称可控角色：
 * - WASD 相对相机移动、Shift 奔跑、空格跳跃、Esc 退出；
 * - 用胶囊足迹（CAPSULE_RADIUS / CAPSULE_HEIGHT）+ 向下射线接地 + 向前射线挡墙，
 *   不依赖物理引擎的步进节奏，暂停仿真时也能自由走动；
 * - 动作状态机（idle/walk/run/jump/fall）驱动 robot.glb 的骨骼动画做交叉淡入淡出；
 * - 第三人称跟随相机自动绕到角色身后。
 *
 * 之所以不挂进 Rapier：实验室的物理世界只在「播放」时步进，把角色做成运动学刚体
 * 就要求每帧 step，会让暂停期间动态物体也被推进。这里用射线法把角色与仿真步进解耦。
 */
import * as THREE from 'three'
import { ref, type Ref } from 'vue'
import { loadGlbModelWithAnimations } from '@/utils/glbLoader'
import {
  CAPSULE_HEIGHT,
  CAPSULE_RADIUS,
  CHARACTER_GRAVITY,
  JUMP_SPEED,
  RUN_SPEED,
  WALK_SPEED,
  computeMoveDirection,
  hasMoveInput,
  pickCharacterClip,
  resolveCharacterAction,
  selectSupportHeight,
  type CharacterAction,
} from '@/utils/characterLocomotion'

export interface CharacterControllerOptions {
  getScene: () => THREE.Scene | null
  getCamera: () => THREE.PerspectiveCamera | null
  getDomElement: () => HTMLElement | null
  getWorldSize: () => number
  /** robot.glb 地址，默认用资产库里的带骨骼动画模型 */
  modelUrl?: string
}

export interface CharacterController {
  /** 是否处于「角色漫游」模式 */
  active: Ref<boolean>
  /** 当前动画动作（供 HUD/调试） */
  action: Ref<CharacterAction>
  /** 进入/退出漫游 */
  toggle: () => Promise<void>
  /** 每帧调用：只在本模式下真正推进角色，否则直接返回 */
  update: (delta: number) => void
  dispose: () => void
}

const MODEL_URL = '/assets/models/characters/robot.glb'
const CAM_DISTANCE = 5
const CAM_HEIGHT = 2.6
const CAM_LOOK_HEIGHT = 1.2
const TURN_LERP = 12
const CAM_LERP = 8

export const useCharacterController = (
  options: CharacterControllerOptions,
): CharacterController => {
  const active = ref(false)
  const action = ref<CharacterAction>('idle')

  const root = new THREE.Group()
  root.name = 'player-character'


  let mixer: THREE.AnimationMixer | null = null
  let clips: THREE.AnimationClip[] = []
  let clipNames: string[] = []
  const actions = new Map<string, THREE.AnimationAction>()
  let currentClip: string | null = null
  let loaded = false
  let loading: Promise<void> | null = null

  const position = new THREE.Vector3(0, 0, 0)
  let velocityY = 0
  let grounded = true
  let facing = 0
  let camYaw = 0

  const keys = new Set<string>()
  const downRay = new THREE.Raycaster()
  const forwardRay = new THREE.Raycaster()
  const DOWN = new THREE.Vector3(0, -1, 0)
  const tmpBox = new THREE.Box3()

  /**
   * 射线不该命中的非支撑物：角色自身、动态天空/星空、天气粒子。
   * 这些对象不是「地面」，命中它们会把角色抬到天空或雨幕上。
   */
  const NON_SUPPORT_NAMES = new Set(['DynamicSky', 'DynamicStars', 'Precipitation'])
  const isNonSupport = (object: THREE.Object3D | null): boolean => {
    let current: THREE.Object3D | null = object
    while (current) {
      if (current === root || NON_SUPPORT_NAMES.has(current.name)) return true
      current = current.parent
    }
    return false
  }

  const groundMeshes = (): THREE.Object3D[] => {
    const scene = options.getScene()
    if (!scene) return []
    return scene.children.filter((child) => child !== root && child.visible)
  }

  /**
   * 向下打射线，取「脚下可站立」的最高表面。
   *
   * 只接受不高于脚底 + MAX_STEP_HEIGHT 的表面：高于该阈值的物体（如悬停的
   * 无人机）是障碍或头顶物，不是地面；没有可站立面时返回 -Infinity。
   */
  const sampleGroundY = (x: number, z: number, feetY: number): number => {
    downRay.set(new THREE.Vector3(x, 200, z), DOWN)
    downRay.far = 400
    const hits = downRay.intersectObjects(groundMeshes(), true)
    const surfaces = hits
      .filter((hit) => !isNonSupport(hit.object))
      .map((hit) => hit.point.y)
    return selectSupportHeight(surfaces, feetY)
  }

  /** 从躯干高度沿水平方向打一条短射线，判断前方是否被挡住 */
  const blockedAhead = (dirX: number, dirZ: number, distance: number): boolean => {
    if (Math.hypot(dirX, dirZ) < 1e-4) return false
    forwardRay.set(
      new THREE.Vector3(position.x, position.y + CAPSULE_HEIGHT * 0.5, position.z),
      new THREE.Vector3(dirX, 0, dirZ).normalize(),
    )
    forwardRay.far = distance
    const hits = forwardRay
      .intersectObjects(groundMeshes(), true)
      .filter((hit) => !isNonSupport(hit.object))
    return hits.length > 0 && hits[0].distance < distance
  }

  const getClipAction = (clip: THREE.AnimationClip): THREE.AnimationAction | null => {
    if (!mixer) return null
    const existing = actions.get(clip.name)
    if (existing) return existing
    const created = mixer.clipAction(clip)
    actions.set(clip.name, created)
    return created
  }

  const playAction = (next: CharacterAction): void => {
    action.value = next
    if (!mixer || clips.length === 0) return
    const clipName = pickCharacterClip(next, clipNames)
    if (!clipName) return
    if (clipName === currentClip) return
    const clip = clips.find((item) => item.name === clipName)
    if (!clip) return
    const nextAction = getClipAction(clip)
    if (!nextAction) return
    const prevAction = currentClip ? actions.get(currentClip) : null
    nextAction.reset()
    nextAction.enabled = true
    nextAction.setEffectiveTimeScale(1)
    nextAction.setEffectiveWeight(1)
    nextAction.fadeIn(0.18)
    nextAction.play()
    prevAction?.fadeOut(0.18)
    currentClip = clipName
  }

  /** 首次进入时加载 robot.glb；失败则用胶囊体兜底，保证功能可用 */
  const ensureLoaded = async (): Promise<void> => {
    if (loaded) return
    if (loading) return loading
    loading = (async () => {
      try {
        const { scene: model, animations } = await loadGlbModelWithAnimations(
          options.modelUrl ?? MODEL_URL,
        )
        clips = animations
        clipNames = animations.map((clip) => clip.name)
        model.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.castShadow = true
            child.receiveShadow = false
          }
        })
        // 归一化到目标身高，并让脚底落在 root 原点
        tmpBox.setFromObject(model)
        const size = tmpBox.getSize(new THREE.Vector3())
        const scale = size.y > 0.001 ? CAPSULE_HEIGHT / size.y : 1
        model.scale.setScalar(scale)
        tmpBox.setFromObject(model)
        model.position.y -= tmpBox.min.y
        root.add(model)
        mixer = new THREE.AnimationMixer(model)
      } catch (error) {
        console.warn('[useCharacterController] robot.glb 加载失败，使用胶囊体兜底', error)
        const capsuleGeometry =
          typeof (THREE as unknown as { CapsuleGeometry?: typeof THREE.CapsuleGeometry })
            .CapsuleGeometry === 'function'
            ? new THREE.CapsuleGeometry(CAPSULE_RADIUS, CAPSULE_HEIGHT - CAPSULE_RADIUS * 2, 8, 16)
            : new THREE.CylinderGeometry(CAPSULE_RADIUS, CAPSULE_RADIUS, CAPSULE_HEIGHT, 16)
        const material = new THREE.MeshStandardMaterial({ color: 0x4aa3ff, roughness: 0.5 })
        const capsule = new THREE.Mesh(capsuleGeometry, material)
        capsule.castShadow = true
        capsule.position.y = CAPSULE_HEIGHT / 2
        root.add(capsule)
      }
      loaded = true
    })()
    try {
      await loading
    } finally {
      loading = null
    }
  }

  /** 进入 / 退出漫游 */
  const toggle = async (): Promise<void> => {
    if (active.value) {
      active.value = false
      root.removeFromParent()
      mixer?.stopAllAction()
      keys.clear()
      return
    }

    await ensureLoaded()
    const scene = options.getScene()
    if (!scene) return

    const worldSize = options.getWorldSize()
    position.set(0, 0, Math.min(worldSize * 0.25, 4))
    const groundY = sampleGroundY(position.x, position.z, position.y)
    position.y = Number.isFinite(groundY) ? groundY : 0
    velocityY = 0
    grounded = true
    facing = Math.PI
    camYaw = Math.PI
    root.position.copy(position)
    root.rotation.y = facing
    scene.add(root)
    active.value = true
    action.value = 'idle'
    currentClip = null
    playAction('idle')
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!active.value) return
    const key = event.key.toLowerCase()
    if (key === 'escape') {
      void toggle()
      return
    }
    if (['w', 'a', 's', 'd', 'shift', ' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      if (key === ' ') event.preventDefault()
      keys.add(key)
    }
  }
  const onKeyUp = (event: KeyboardEvent): void => {
    keys.delete(event.key.toLowerCase())
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)

  const update = (delta: number): void => {
    if (!active.value) return
    const camera = options.getCamera()
    if (!camera) return
    const dt = Math.min(delta, 0.05)
    if (dt <= 0) return

    // 相对相机的输入
    const right = keys.has('d') || keys.has('arrowright') ? 1 : 0
    const left = keys.has('a') || keys.has('arrowleft') ? 1 : 0
    const forwardKey = keys.has('w') || keys.has('arrowup') ? 1 : 0
    const backKey = keys.has('s') || keys.has('arrowdown') ? 1 : 0
    const inputX = right - left
    const inputZ = forwardKey - backKey
    const sprint = keys.has('shift')
    const moving = hasMoveInput(inputX, inputZ)

    // 相机朝向 → 水平前方，转成移动方向
    const forward = new THREE.Vector3()
    camera.getWorldDirection(forward)
    forward.y = 0
    forward.normalize()
    const cameraYaw = Math.atan2(-forward.x, -forward.z)
    const dir = computeMoveDirection(inputX, inputZ, cameraYaw)

    // 垂直：起跳 / 重力
    const wantsJump = keys.has(' ')
    if (wantsJump && grounded) {
      velocityY = JUMP_SPEED
      grounded = false
    }
    velocityY += CHARACTER_GRAVITY * dt

    // 水平位移
    let planarSpeed = 0
    if (moving) planarSpeed = sprint ? RUN_SPEED : WALK_SPEED
    let stepX = dir.x * planarSpeed * dt
    let stepZ = dir.z * planarSpeed * dt
    if (moving && blockedAhead(dir.x, dir.z, CAPSULE_RADIUS + Math.hypot(stepX, stepZ) + 0.05)) {
      stepX = 0
      stepZ = 0
      planarSpeed = 0
    }

    // 场地边界夹紧
    const half = Math.max(2, options.getWorldSize() / 2 - CAPSULE_RADIUS - 0.05)
    const nextX = THREE.MathUtils.clamp(position.x + stepX, -half, half)
    const nextZ = THREE.MathUtils.clamp(position.z + stepZ, -half, half)
    const nextY = position.y + velocityY * dt

    // 接地检测：只吸附脚底附近的支撑面，避免被头顶的无人机/高台吸上去
    const groundY = sampleGroundY(nextX, nextZ, position.y)
    if (Number.isFinite(groundY) && nextY <= groundY) {
      position.set(nextX, groundY, nextZ)
      velocityY = 0
      grounded = true
    } else {
      position.set(nextX, nextY, nextZ)
      grounded = false
    }

    root.position.copy(position)

    // 朝向：移动时平滑转向移动方向
    if (moving) {
      const targetFacing = Math.atan2(dir.x, dir.z)
      let diff = targetFacing - facing
      diff = Math.atan2(Math.sin(diff), Math.cos(diff))
      facing += diff * Math.min(1, TURN_LERP * dt)
      root.rotation.y = facing
    }

    // 动作状态机
    const nextAction = resolveCharacterAction({
      inputX,
      inputZ,
      sprint,
      grounded,
      verticalVelocity: velocityY,
    })
    // 空中若不推杆但水平仍在滑行，用 fall/jump 已由状态机决定；这里直接套用
    playAction(nextAction)

    // 混合动画
    mixer?.update(dt)

    // 第三人称跟随相机：绕到角色身后
    if (moving) {
      let camDiff = facing - camYaw
      camDiff = Math.atan2(Math.sin(camDiff), Math.cos(camDiff))
      camYaw += camDiff * Math.min(1, CAM_LERP * dt)
    }
    const camTarget = new THREE.Vector3(
      position.x - Math.sin(camYaw) * CAM_DISTANCE,
      position.y + CAM_HEIGHT,
      position.z - Math.cos(camYaw) * CAM_DISTANCE,
    )
    const camBlend = Math.min(1, CAM_LERP * dt)
    camera.position.lerp(camTarget, camBlend)
    camera.lookAt(position.x, position.y + CAM_LOOK_HEIGHT, position.z)
  }

  const dispose = (): void => {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    mixer?.stopAllAction()
    actions.clear()
    root.removeFromParent()
    root.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry?.dispose()
        const materials = Array.isArray(child.material) ? child.material : [child.material]
        materials.forEach((material) => material?.dispose())
      }
    })
    active.value = false
  }

  return { active, action, toggle, update, dispose }
}