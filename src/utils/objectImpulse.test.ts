import { describe, expect, it, vi } from 'vitest'
import {
  applyClickImpulse,
  computeClickImpulse,
  getImpulseMagnitude,
  IMPULSE_LIFT,
  IMPULSE_STRENGTHS,
  type ImpulseStrength,
} from './objectImpulse'

/**
 * 「点击施力」的纯函数回归网。
 *
 * 锁三件事：力度映射、水平归一化（含零向量兜底）、以及静态/运动学物体
 * 不施力且不抛错——页面上的点击不该因为点到地面就崩。
 */

const horizontalMagnitude = (impulse: { x: number; z: number }) =>
  Math.hypot(impulse.x, impulse.z)

describe('objectImpulse —— 力度映射', () => {
  it('三档力度分别对应 1 / 3 / 6 N·s', () => {
    expect(IMPULSE_STRENGTHS).toEqual({ light: 1, medium: 3, heavy: 6 })
    expect(getImpulseMagnitude('light')).toBe(1)
    expect(getImpulseMagnitude('medium')).toBe(3)
    expect(getImpulseMagnitude('heavy')).toBe(6)
  })

  it('未知档位回退到「中」（运行时字符串不合法时不产生 NaN 冲量）', () => {
    expect(getImpulseMagnitude('unknown' as ImpulseStrength)).toBe(3)
  })
})

describe('objectImpulse —— 水平归一化', () => {
  it('沿 +x 方向的单位向量，轻档得到 1 N·s 水平冲量', () => {
    expect(computeClickImpulse({ x: 1, y: 0, z: 0 }, 'light')).toEqual({
      x: 1,
      y: IMPULSE_LIFT,
      z: 0,
    })
  })

  it('斜向输入按水平长度归一化，水平分量长度等于力度', () => {
    const impulse = computeClickImpulse({ x: 3, y: 0, z: -4 }, 'heavy')

    expect(horizontalMagnitude(impulse)).toBeCloseTo(6, 10)
    expect(impulse.x).toBeCloseTo(3.6, 10)
    expect(impulse.z).toBeCloseTo(-4.8, 10)
    expect(impulse.y).toBe(IMPULSE_LIFT)
  })

  it('忽略输入的 y 分量：相机俯视时不会把物体往天上推', () => {
    const flat = computeClickImpulse({ x: 0, y: 0, z: -1 }, 'medium')
    const steep = computeClickImpulse({ x: 0, y: -100, z: -1 }, 'medium')

    expect(steep).toEqual(flat)
    expect(steep.y).toBe(IMPULSE_LIFT)
  })

  it('零向量回退到默认方向（-z），不产生 NaN', () => {
    const impulse = computeClickImpulse({ x: 0, y: 0, z: 0 }, 'medium')

    expect(impulse).toEqual({ x: 0, y: IMPULSE_LIFT, z: -3 })
    expect(Number.isFinite(impulse.x)).toBe(true)
    expect(Number.isFinite(impulse.z)).toBe(true)
  })

  it('非法输入（null / NaN / Infinity）同样回退到默认方向', () => {
    expect(computeClickImpulse(null, 'light')).toEqual({ x: 0, y: IMPULSE_LIFT, z: -1 })
    expect(computeClickImpulse({ x: Number.NaN, z: Number.POSITIVE_INFINITY }, 'light')).toEqual({
      x: 0,
      y: IMPULSE_LIFT,
      z: -1,
    })
    expect(computeClickImpulse(undefined, 'light')).toEqual({ x: 0, y: IMPULSE_LIFT, z: -1 })
  })
})

describe('objectImpulse —— 施加冲量的对象门槛', () => {
  const createBody = () => ({ applyImpulse: vi.fn() })

  it('动态刚体会收到冲量，wakeUp 为 true', () => {
    const body = createBody()
    const object = { userData: { physics: { type: 'dynamic', mass: 2, body } } }

    expect(applyClickImpulse(object, { x: 0, y: 0.5, z: -3 })).toBe(true)
    expect(body.applyImpulse).toHaveBeenCalledTimes(1)
    expect(body.applyImpulse).toHaveBeenCalledWith({ x: 0, y: 0.5, z: -3 }, true)
  })

  it('静态物体不施力（不调用 applyImpulse，也不抛错）', () => {
    const body = createBody()
    const object = { userData: { physics: { type: 'static', mass: 0, body } } }

    expect(applyClickImpulse(object, { x: 1, y: 0.5, z: 0 })).toBe(false)
    expect(body.applyImpulse).not.toHaveBeenCalled()
  })

  it('运动学物体不施力', () => {
    const body = createBody()
    const object = { userData: { physics: { type: 'kinematic', mass: 1, body } } }

    expect(applyClickImpulse(object, { x: 1, y: 0.5, z: 0 })).toBe(false)
    expect(body.applyImpulse).not.toHaveBeenCalled()
  })

  it('质量为 0 的物体按静态处理，不施力', () => {
    const body = createBody()
    const object = { userData: { physics: { type: 'dynamic', mass: 0, body } } }

    expect(applyClickImpulse(object, { x: 1, y: 0.5, z: 0 })).toBe(false)
    expect(body.applyImpulse).not.toHaveBeenCalled()
  })

  it('点击空白 / 没有刚体的物体返回 false，不抛错', () => {
    expect(applyClickImpulse(null, { x: 0, y: 0, z: 0 })).toBe(false)
    expect(applyClickImpulse(undefined, { x: 0, y: 0, z: 0 })).toBe(false)
    expect(applyClickImpulse({}, { x: 0, y: 0, z: 0 })).toBe(false)
    expect(
      applyClickImpulse({ userData: { physics: { type: 'dynamic', mass: 1 } } }, { x: 0, y: 0, z: 0 }),
    ).toBe(false)
  })
})
