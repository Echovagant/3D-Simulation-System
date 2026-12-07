import { describe, expect, it } from 'vitest'
import {
  computeMoveDirection,
  hasMoveInput,
  MAX_STEP_HEIGHT,
  pickCharacterClip,
  resolveCharacterAction,
  resolvePlanarSpeed,
  RUN_SPEED,
  selectSupportHeight,
  WALK_SPEED,
} from './characterLocomotion'

describe('角色动作状态机', () => {
  const base = { inputX: 0, inputZ: 0, sprint: false, grounded: true, verticalVelocity: 0 }

  it('着地且无输入 → idle，速度为 0', () => {
    const action = resolveCharacterAction(base)
    expect(action).toBe('idle')
    expect(resolvePlanarSpeed(action)).toBe(0)
  })

  it('着地 + 有输入 → 走；按住奔跑键 → 跑', () => {
    expect(resolveCharacterAction({ ...base, inputZ: 1 })).toBe('walk')
    expect(resolveCharacterAction({ ...base, inputZ: 1, sprint: true })).toBe('run')
    expect(resolvePlanarSpeed('walk')).toBe(WALK_SPEED)
    expect(resolvePlanarSpeed('run')).toBe(RUN_SPEED)
  })

  it('腾空上升 → jump；腾空下降 → fall（与是否推杆无关）', () => {
    expect(
      resolveCharacterAction({ ...base, grounded: false, verticalVelocity: 3 }),
    ).toBe('jump')
    expect(
      resolveCharacterAction({ ...base, grounded: false, verticalVelocity: -3 }),
    ).toBe('fall')
  })

  it('输入死区内的微小值不算移动', () => {
    expect(hasMoveInput(0.01, 0.01)).toBe(false)
    expect(resolveCharacterAction({ ...base, inputX: 0.02, inputZ: 0.02 })).toBe('idle')
  })
})

describe('相机相对移动方向', () => {
  it('yaw=0（相机朝 -Z）时：W 向前 = -Z，D 向右 = +X', () => {
    const forward = computeMoveDirection(0, 1, 0)
    expect(forward.x).toBeCloseTo(0)
    expect(forward.z).toBeCloseTo(-1)

    const right = computeMoveDirection(1, 0, 0)
    expect(right.x).toBeCloseTo(1)
    expect(right.z).toBeCloseTo(0)
  })

  it('无输入返回零向量', () => {
    expect(computeMoveDirection(0, 0, 1.2)).toEqual({ x: 0, z: 0 })
  })

  it('输出始终是单位向量（斜向也不加速）', () => {
    const dir = computeMoveDirection(1, 1, 0.7)
    expect(Math.hypot(dir.x, dir.z)).toBeCloseTo(1)
  })
})

describe('支撑面筛选', () => {
  it('只接受不高于脚底 + 步高的表面，忽略头顶/高处的物体', () => {
    // 地面 0m + 无人机顶面 4.4m：角色在地面时只能站在地面
    expect(selectSupportHeight([0, 4.4], 0)).toBe(0)
    // 低台阶（0.3m）可以迈上去
    expect(selectSupportHeight([0, 0.3], 0)).toBe(0.3)
    // 没有任何可支撑面时返回 -Infinity
    expect(selectSupportHeight([4.4], 0)).toBe(Number.NEGATIVE_INFINITY)
  })

  it('已经站在高处时，该表面仍可作为支撑面', () => {
    expect(selectSupportHeight([0, 4.4], 4.4)).toBe(4.4)
  })

  it('步高上限可配置，且默认值是 0.45m', () => {
    expect(MAX_STEP_HEIGHT).toBe(0.45)
    expect(selectSupportHeight([0, 0.6], 0)).toBe(0)
    expect(selectSupportHeight([0, 0.6], 0, 0.7)).toBe(0.6)
  })
})

describe('动画剪辑选择', () => {
  const clips = ['idle', 'walk', 'sprint', 'jump', 'fall']

  it('按动作选到对应剪辑', () => {
    expect(pickCharacterClip('idle', clips)).toBe('idle')
    expect(pickCharacterClip('walk', clips)).toBe('walk')
    expect(pickCharacterClip('run', clips)).toBe('sprint')
    expect(pickCharacterClip('jump', clips)).toBe('jump')
    expect(pickCharacterClip('fall', clips)).toBe('fall')
  })

  it('剪辑缺失时回落到可用项，不返回 undefined', () => {
    expect(pickCharacterClip('run', ['idle', 'walk'])).toBe('walk')
    expect(pickCharacterClip('jump', ['idle'])).toBe('idle')
    expect(pickCharacterClip('idle', [])).toBeNull()
  })
})