/**
 * 模型碰撞几何的烘焙工具。
 *
 * 场景文档要跨层使用（编辑器 / 实验室 / 渲染页 / 后端批量仿真），
 * 但后两层没有模型文件，所以导入时把几何写成**模型局部坐标**的数值数组：
 *
 * - ``convexPoints``：凸包顶点，动态/运动学刚体用它（Rapier 对动态 trimesh 不可靠）；
 * - ``meshVertices/meshIndices``：三角网格，静态模型用它做网格级碰撞。
 *
 * 两份数据都有预算上限：超出预算的网格**整份放弃**（保留凸包），
 * 不做「截一半」——残缺网格看起来有碰撞、实际漏面，比没有更危险。
 */
import * as THREE from 'three'
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js'

/** 网格碰撞的顶点上限（与 sceneDocument 的导入校验同口径） */
export const MAX_MESH_VERTICES = 5000
/** 网格碰撞的三角面上限（与 sceneDocument 的导入校验同口径） */
export const MAX_MESH_TRIANGLES = 3000
/** 凸包采样上限：高模只取一部分顶点，避免导入时卡住界面 */
const MAX_CONVEX_SAMPLES = 1500
/** 凸包输出点数上限 */
const MAX_CONVEX_POINTS = 256

export interface ModelCollisionGeometry {
  /** 凸包顶点（扁平 xyz）；几何退化时为 null */
  convexPoints: number[] | null
  /** 三角网格顶点（扁平 xyz）；超出预算或不可用时缺省 */
  meshVertices?: number[]
  /** 三角网格索引（每三个一组） */
  meshIndices?: number[]
}

interface MeshSource {
  geometry: THREE.BufferGeometry
  matrixWorld: THREE.Matrix4
  position: THREE.BufferAttribute
  index: THREE.BufferAttribute | null
  triangleCount: number
}

const collectMeshSources = (model: THREE.Object3D): MeshSource[] => {
  const sources: MeshSource[] = []
  model.traverse((child) => {
    const mesh = child as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry) return
    const position = mesh.geometry.getAttribute('position')
    if (!position) return
    const index = mesh.geometry.getIndex()
    // 只处理三角形拓扑：index 存在时按 index 数算，否则按顶点数算
    const elementCount = index ? index.count : position.count
    if (elementCount < 3 || elementCount % 3 !== 0) return
    sources.push({
      geometry: mesh.geometry,
      matrixWorld: mesh.matrixWorld,
      position: position as THREE.BufferAttribute,
      index: (index as THREE.BufferAttribute | null) ?? null,
      triangleCount: elementCount / 3,
    })
  })
  return sources
}

/** 从模型几何提取凸包顶点（模型局部、缩放前） */
const buildConvexPoints = (
  sources: MeshSource[],
  rootInverse: THREE.Matrix4,
): number[] | null => {
  const totalVertices = sources.reduce((sum, source) => sum + source.position.count, 0)
  if (totalVertices < 4) return null
  const stride = Math.max(1, Math.ceil(totalVertices / MAX_CONVEX_SAMPLES))

  const points: THREE.Vector3[] = []
  let cursor = 0
  for (const source of sources) {
    for (let i = 0; i < source.position.count; i++) {
      const globalIndex = cursor + i
      if (globalIndex % stride !== 0) continue
      const vertex = new THREE.Vector3().fromBufferAttribute(source.position, i)
      vertex.applyMatrix4(source.matrixWorld).applyMatrix4(rootInverse)
      points.push(vertex)
    }
    cursor += source.position.count
  }
  if (points.length < 4) return null

  try {
    const hull = new ConvexGeometry(points)
    const positions = hull.getAttribute('position')
    const result: number[] = []
    const seen = new Set<string>()
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i)
      const y = positions.getY(i)
      const z = positions.getZ(i)
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push(Number(x.toFixed(4)), Number(y.toFixed(4)), Number(z.toFixed(4)))
      if (result.length >= MAX_CONVEX_POINTS * 3) break
    }
    hull.dispose()
    return result.length >= 12 ? result : null
  } catch {
    // 退化几何（共线/共面）算不出凸包：退回包围盒即可
    return null
  }
}

/** 提取三角网格（模型局部、缩放前）；超预算返回 null */
const buildMeshCollision = (
  sources: MeshSource[],
  rootInverse: THREE.Matrix4,
): { vertices: number[]; indices: number[] } | null => {
  const totalVertices = sources.reduce((sum, source) => sum + source.position.count, 0)
  const totalTriangles = sources.reduce((sum, source) => sum + source.triangleCount, 0)
  if (
    totalVertices < 3 ||
    totalTriangles < 1 ||
    totalVertices > MAX_MESH_VERTICES ||
    totalTriangles > MAX_MESH_TRIANGLES
  ) {
    return null
  }

  const vertices: number[] = []
  const indices: number[] = []
  for (const source of sources) {
    const base = vertices.length / 3
    for (let i = 0; i < source.position.count; i++) {
      const vertex = new THREE.Vector3().fromBufferAttribute(source.position, i)
      vertex.applyMatrix4(source.matrixWorld).applyMatrix4(rootInverse)
      vertices.push(
        Number(vertex.x.toFixed(4)),
        Number(vertex.y.toFixed(4)),
        Number(vertex.z.toFixed(4)),
      )
    }
    if (source.index) {
      for (let i = 0; i < source.index.count; i++) {
        indices.push(base + source.index.getX(i))
      }
    } else {
      for (let i = 0; i < source.position.count; i++) indices.push(base + i)
    }
  }

  if (indices.length < 3 || indices.length % 3 !== 0) return null
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= vertices.length / 3) return null
  }
  return { vertices, indices }
}

/**
 * 烘焙一个模型的碰撞几何（模型局部坐标，已除掉根对象的位移/缩放）。
 *
 * 调用方负责在模型加载完成、尺度归一之后调用；返回的数组可直接写进场景文档。
 */
export const buildModelCollisionGeometry = (
  model: THREE.Object3D,
): ModelCollisionGeometry => {
  model.updateMatrixWorld(true)
  const rootInverse = new THREE.Matrix4().copy(model.matrixWorld).invert()
  const sources = collectMeshSources(model)
  const convexPoints = buildConvexPoints(sources, rootInverse)
  const mesh = buildMeshCollision(sources, rootInverse)
  return {
    convexPoints,
    ...(mesh ? { meshVertices: mesh.vertices, meshIndices: mesh.indices } : {}),
  }
}
