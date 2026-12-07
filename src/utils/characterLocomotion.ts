/**
 * 角色行走/跑步/跳跃状态机（纯逻辑，不依赖 Three.js / 物理引擎）。
 *
 * 这里的职责只有一件事：给定「输入 + 是否着地 + 垂直速度」，
 * 判定当前应该播放哪个动作（idle/walk/run/jump/fall），并给出水平速度档位。
 * 真正的位移、接地检测、动画混合放在 `useCharacterController` 里，便于单测这块纯函数。
 */

export type CharacterAction = 'idle' | 'walk' | 'run' | 'jump' | 'fall'

/** 行走速度（m/s） */
export const WALK_SPEED = 2.4
/** 奔跑速度（m/s） */
export const RUN_SPEED = 6
/** 重力加速度（m/s²，偏游戏手感，比真实 9.8 更"跟手"） */
export const CHARACTER_GRAVITY = -22
/** 起跳初速度（m/s）：约对应 1.1m 跳高 */
export const JUMP_SPEED = 7
/** 角色胶囊半径（m） */
export const CAPSULE_RADIUS = 0.32
/** 角色胶囊总高（m） */
export const CAPSULE_HEIGHT = 1.7
/**
 * 角色可直接迈上的最大台阶高度（m）。
 *
 * 接地采样只接受「不高于脚底 + 该值」的表面：更高的物体（无人机、高台）
 * 不是脚下的地面，而是障碍/头顶物，不能被当成支撑面吸附。
 */
export const MAX_STEP_HEIGHT = 0.45
/** 水平方向输入死区：小于它视为没推杆 */
export const INPUT_DEADZONE = 0.05

/**
 * 从候选表面高度里挑出当前可站立的支撑面。
 *
 * 规则：只保留不高于 `feetY + maxStepHeight` 的表面，取其中最高者；
 * 一个都没有时返回 `-Infinity`（脚下悬空）。这样从地面走过 4.4m 高的
 * 无人机下方时，无人机顶面不会被误判为地面；从高处落下时仍能落在
 * 低于脚底+步高的物体顶面上。
 */
export const selectSupportHeight = (
  surfaceHeights: readonly number[],
  feetY: number,
  maxStepHeight = MAX_STEP_HEIGHT,
): number => {
  const ceiling = feetY + maxStepHeight
  let best = Number.NEGATIVE_INFINITY
  for (const y of surfaceHeights) {
    if (!Number.isFinite(y)) continue
    if (y <= ceiling && y > best) best = y
  }
  return best
}

export interface LocomotionInput {
  /** 横向输入 -1..1（右为正） */
  inputX: number
  /** 前向输入 -1..1（前为正） */
  inputZ: number
  /** 是否按住奔跑键（Shift） */
  sprint: boolean
  /** 本帧开始时是否着地 */
  grounded: boolean
  /** 当前垂直速度（m/s），向上为正 */
  verticalVelocity: number
}

/** 有没有有效的移动输入（超过死区） */
export const hasMoveInput = (inputX: number, inputZ: number): boolean =>
  Math.hypot(inputX, inputZ) > INPUT_DEADZONE

/**
 * 判定动作状态：
 * - 腾空：上升中判 jump，下降中判 fall；
 * - 着地：有移动输入时按是否奔跑区分 walk/run，否则 idle。
 */
export const resolveCharacterAction = (input: LocomotionInput): CharacterAction => {
  if (!input.grounded) {
    return input.verticalVelocity > 0.1 ? 'jump' : 'fall'
  }
  if (hasMoveInput(input.inputX, input.inputZ)) {
    return input.sprint ? 'run' : 'walk'
  }
  return 'idle'
}

/** 动作对应的水平速度档位（m/s）；腾空与静止为 0，空中速度由惯性保持 */
export const resolvePlanarSpeed = (action: CharacterAction): number => {
  switch (action) {
    case 'walk':
      return WALK_SPEED
    case 'run':
      return RUN_SPEED
    default:
      return 0
  }
}

/**
 * 把「相对相机的输入」转成世界坐标下的水平单位方向。
 *
 * 约定：`cameraYaw` 满足相机前方 = (-sin(yaw), 0, -cos(yaw))，即 yaw=0 时朝 -Z
 * （three.js 相机默认朝向）。因此 forward 输入沿相机前方、right 输入沿相机右方。
 * 无输入时返回零向量。
 */
export const computeMoveDirection = (
  inputX: number,
  inputZ: number,
  cameraYaw: number,
): { x: number; z: number } => {
  if (!hasMoveInput(inputX, inputZ)) return { x: 0, z: 0 }
  const forwardX = -Math.sin(cameraYaw)
  const forwardZ = -Math.cos(cameraYaw)
  const rightX = Math.cos(cameraYaw)
  const rightZ = -Math.sin(cameraYaw)
  const dirX = forwardX * inputZ + rightX * inputX
  const dirZ = forwardZ * inputZ + rightZ * inputX
  const len = Math.hypot(dirX, dirZ) || 1
  return { x: dirX / len, z: dirZ / len }
}

/**
 * 从动画剪辑名里挑出当前动作对应的剪辑。
 * 优先精确/子串匹配，退化时回落到 idle 或第一个剪辑，保证不返回 undefined。
 */
export const pickCharacterClip = (
  action: CharacterAction,
  clips: readonly string[],
): string | null => {
  if (clips.length === 0) return null
  const lower = clips.map((clip) => clip.toLowerCase())
  const find = (...candidates: string[]): string | null => {
    for (const candidate of candidates) {
      const index = lower.findIndex(
        (name) => name === candidate || name.includes(candidate),
      )
      if (index >= 0) return clips[index]
    }
    return null
  }

  switch (action) {
    case 'idle':
      return find('idle') ?? clips[0]
    case 'walk':
      return find('walk', 'walking') ?? find('idle') ?? clips[0]
    case 'run':
      return find('sprint', 'run', 'jog') ?? find('walk') ?? find('idle') ?? clips[0]
    case 'jump':
      return find('jump', 'up') ?? find('idle') ?? clips[0]
    case 'fall':
      return find('fall', 'jump') ?? find('idle') ?? clips[0]
    default:
      return clips[0]
  }
}