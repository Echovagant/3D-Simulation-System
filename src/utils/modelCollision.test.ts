// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildModelCollisionGeometry } from './modelCollision'

const makeModel = () => {
  // 根对象带位移与缩放：烘出来的顶点必须是「模型局部坐标」，不能带上它们
  const model = new THREE.Group()
  model.position.set(5, 2, -3)
  model.scale.setScalar(0.5)
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial())
  mesh.position.set(1, 0, 0)
  model.add(mesh)
  return model
}

describe('模型碰撞几何烘焙', () => {
  it('同时产出凸包与三角网格，顶点是模型局部坐标', () => {
    const geometry = buildModelCollisionGeometry(makeModel())

    expect(geometry.convexPoints?.length ?? 0).toBeGreaterThanOrEqual(12)

    const vertices = geometry.meshVertices ?? []
    const indices = geometry.meshIndices ?? []
    expect(vertices.length).toBe(24 * 3)
    expect(indices.length).toBe(12 * 3)
    for (const index of indices) {
      expect(Number.isInteger(index)).toBe(true)
      expect(index).toBeGreaterThanOrEqual(0)
      expect(index).toBeLessThan(vertices.length / 3)
    }

    // 包围盒中心在局部 x=1、半长 1：根对象的 (5,2,-3) 与 0.5 缩放都不该出现
    const xs = vertices.filter((_, i) => i % 3 === 0)
    const ys = vertices.filter((_, i) => i % 3 === 1)
    expect(Math.min(...xs)).toBeCloseTo(0, 4)
    expect(Math.max(...xs)).toBeCloseTo(2, 4)
    expect(Math.min(...ys)).toBeCloseTo(-1, 4)
    expect(Math.max(...ys)).toBeCloseTo(1, 4)
  })

  it('多网格共用一个坐标系，索引按顶点偏移拼接', () => {
    const model = new THREE.Group()
    const left = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    left.position.set(-2, 0, 0)
    const right = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
    right.position.set(2, 0, 0)
    model.add(left, right)

    const geometry = buildModelCollisionGeometry(model)
    const indices = geometry.meshIndices ?? []

    expect(geometry.meshVertices?.length).toBe(48 * 3)
    expect(indices.length).toBe(24 * 3)
    // 第二个网格的索引必须落在它自己的顶点区间里
    expect(Math.max(...indices)).toBeGreaterThanOrEqual(24)
    expect(Math.max(...indices)).toBeLessThan(48)
  })

  it('超出网格预算时整份放弃网格，但凸包仍然可用', () => {
    const model = new THREE.Group()
    // 64×64 球面约 8192 个三角面，远超预算
    model.add(new THREE.Mesh(new THREE.SphereGeometry(1, 64, 64), new THREE.MeshBasicMaterial()))

    const geometry = buildModelCollisionGeometry(model)

    expect(geometry.meshVertices).toBeUndefined()
    expect(geometry.meshIndices).toBeUndefined()
    expect(geometry.convexPoints?.length ?? 0).toBeGreaterThanOrEqual(12)
  })

  it('非索引几何也能补齐索引', () => {
    const model = new THREE.Group()
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1).toNonIndexed(),
      new THREE.MeshBasicMaterial(),
    )
    model.add(mesh)

    const geometry = buildModelCollisionGeometry(model)
    expect(geometry.meshIndices?.length).toBe(12 * 3)
  })
})
