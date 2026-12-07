// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import * as THREE from 'three'
import {
  computeFollowCamera,
  DEFAULT_FIRST_PITCH,
  DEFAULT_THIRD_PITCH,
  FOCUS_HEIGHT,
  useHybridCamera,
} from './useHybridCamera'

const makeHarness = () => {
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000)
  camera.position.set(0, 10, 10)
  const controls = {
    enabled: true,
    target: new THREE.Vector3(0, 0, 0),
    update: vi.fn(),
  }
  const target = new THREE.Vector3(2, 0, 0)
  const hybrid = useHybridCamera({
    camera: ref(camera),
    controls: ref(controls as never),
    domElement: ref(document.createElement('div')),
    getTargetPosition: () => target,
  })
  return { camera, controls, target, hybrid }
}

describe('混合视角控制器', () => {
  it('切换第一/第三人称时关闭 OrbitControls，切回轨道恢复', () => {
    const { controls, hybrid } = makeHarness()
    hybrid.setMode('first')
    expect(hybrid.mode.value).toBe('first')
    expect(controls.enabled).toBe(false)
    hybrid.setMode('third')
    expect(hybrid.mode.value).toBe('third')
    expect(controls.enabled).toBe(false)
    hybrid.setMode('orbit')
    expect(controls.enabled).toBe(true)
  })

  it('第一/第三人称 update 会把相机平滑拉向目标', () => {
    const { camera, target, hybrid } = makeHarness()
    hybrid.setMode('first')
    hybrid.update(0.1)
    expect(camera.position.distanceTo(target)).toBeLessThan(10)
    expect(hybrid.mode.value).toBe('first')
  })
})
describe('跟随相机几何（computedFollowCamera）', () => {
  const target = new THREE.Vector3(3, 0, -2)

  it('第三人称默认俯仰时相机在注视点上方、向下看向角色，不会满屏天空', () => {
    const { position, lookAt } = computeFollowCamera(target, 0, DEFAULT_THIRD_PITCH, 'third')
    // 相机高于注视点 → 俯视（画面里能看到地面与角色）
    expect(position.y).toBeGreaterThan(lookAt.y)
    // 注视点落在角色胸口高度
    expect(lookAt.y).toBeCloseTo(target.y + FOCUS_HEIGHT)
    // 相机水平方向被拉出一段距离（不是贴在角色身上）
    const horizontal = Math.hypot(position.x - lookAt.x, position.z - lookAt.z)
    expect(horizontal).toBeGreaterThan(3)
  })

  it('第一人称默认俯仰是水平的，视线几乎与地面平行（不垂直盯脚下）', () => {
    const { position, lookAt } = computeFollowCamera(target, 0.4, DEFAULT_FIRST_PITCH, 'first')
    const dir = lookAt.clone().sub(position).normalize()
    // |dir.y| 接近 0 表示水平朝向，旧实现的「看天空/看脚下」退化不再出现
    expect(Math.abs(dir.y)).toBeLessThan(0.05)
    // 相机接近角色眼高
    expect(position.y).toBeCloseTo(target.y + 1.65, 1)
  })

  it('第一人称俯仰角变大时视线随之向下/向上，仍保持有限且不反向', () => {
    const down = computeFollowCamera(target, 0, 0.6, 'first')
    const downDir = down.lookAt.clone().sub(down.position).normalize()
    expect(downDir.y).toBeLessThan(0) // pitch>0 → 向下看
    const up = computeFollowCamera(target, 0, -0.6, 'first')
    const upDir = up.lookAt.clone().sub(up.position).normalize()
    expect(upDir.y).toBeGreaterThan(0) // pitch<0 → 向上看
  })
})