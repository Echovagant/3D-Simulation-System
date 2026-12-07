// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import * as THREE from 'three'
import { useHybridCamera } from './useHybridCamera'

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