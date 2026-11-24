/**
 * 「点击施力」的纯计算层。
 *
 * 单独放成模块的原因：冲量的方向归一化、力度映射与「能不能施力」的判断
 * 都是纯逻辑，可以在 jsdom 与 Node 里直接单测，不必把仿真实验室的
 * Three.js / Rapier 环境整个拉起来。
 *
 * 约定：
 * - 水平方向由相机朝向决定（调用方传 `camera.getWorldDirection()`），
 *   这里的 `y` 分量一律忽略——冲量只沿水平面推，不把人往天上打；
 * - 垂直分量固定为一个小上抬，贴地物体才推得动；
 * - 静态 / 运动学 / 没有刚体的物体一律不施力，返回 false 而不是抛错。
 */

/** 三维向量（与 Rapier 的 `{x,y,z}` 结构一致） */
export interface ImpulseVec3 {
  x: number
  y: number
  z: number
}

/** 力度档位对应的水平冲量大小（N·s）；「左右」即总冲量再叠加下方上抬分量 */
export const IMPULSE_STRENGTHS = {
  light: 1,
  medium: 3,
  heavy: 6,
} as const

export type ImpulseStrength = keyof typeof IMPULSE_STRENGTHS

/** 垂直分量：给一点上抬，贴地物体也能被推动 */
export const IMPULSE_LIFT = 0.5

/** 相机几乎垂直朝下（水平分量退化为 0）时的兜底方向：朝 -z */
export const DEFAULT_IMPULSE_DIRECTION = { x: 0, z: -1 } as const

/** 有限数字才采用，其余（NaN / Infinity / 非数字）一律当 0 */
const finiteOrZero = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

/** 力度档位 → 水平冲量大小；未知档位回退到「中」 */
export const getImpulseMagnitude = (strength: ImpulseStrength): number => {
  const magnitude = IMPULSE_STRENGTHS[strength]
  return typeof magnitude === 'number' ? magnitude : IMPULSE_STRENGTHS.medium
}

/**
 * 把「相机朝向 → 冲量向量」算出来。
 *
 * - 只取 `direction.x` / `direction.z`，水平归一化后再乘力度；
 * - 水平分量为零（垂直俯视 / 零向量 / 非法值）时回退到 `DEFAULT_IMPULSE_DIRECTION`；
 * - 返回值始终带 `y = IMPULSE_LIFT`。
 */
export const computeClickImpulse = (
  direction: Partial<ImpulseVec3> | null | undefined,
  strength: ImpulseStrength,
): ImpulseVec3 => {
  const x = finiteOrZero(direction?.x)
  const z = finiteOrZero(direction?.z)
  const length = Math.hypot(x, z)
  const magnitude = getImpulseMagnitude(strength)

  if (length > 1e-6) {
    const scale = magnitude / length
    return { x: x * scale, y: IMPULSE_LIFT, z: z * scale }
  }

  return {
    x: DEFAULT_IMPULSE_DIRECTION.x * magnitude,
    y: IMPULSE_LIFT,
    z: DEFAULT_IMPULSE_DIRECTION.z * magnitude,
  }
}

/** 施力只认这一个接口：Rapier 的 `RigidBody.applyImpulse(impulse, wakeUp)` */
interface ImpulseBodyLike {
  applyImpulse?: (impulse: ImpulseVec3, wakeUp: boolean) => void
}

/** 带物体物理描述的结构（Three.js 的 `object.userData.physics`） */
export interface ImpulseTargetLike {
  userData?: {
    physics?: {
      type?: string
      mass?: number
      body?: ImpulseBodyLike | null
    } | null
  } | null
}

/**
 * 把冲量施加给动态刚体。
 *
 * @returns 是否真的施加了冲量：静态 / 运动学 / 质量 ≤ 0 / 没有刚体都返回 false，
 * 绝不抛错——点击空白或点地面不该让页面报错。
 */
export const applyClickImpulse = (
  object: ImpulseTargetLike | null | undefined,
  impulse: ImpulseVec3,
): boolean => {
  const physics = object?.userData?.physics
  const body = physics?.body
  if (!physics || !body?.applyImpulse) return false
  if (physics.type === 'static' || physics.type === 'kinematic') return false
  if (typeof physics.mass === 'number' && physics.mass <= 0) return false

  body.applyImpulse(impulse, true)
  return true
}
