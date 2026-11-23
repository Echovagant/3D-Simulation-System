/**
 * 多选变换 gizmo 的 delta 应用（纯计算）。
 *
 * 多选时 TransformControls 挂在一个临时 pivot 上（位于选区中心），
 * 拖动过程中 pivot 的变换发生变化；这里把「pivot 的变化」换算成
 * 每个选中对象的新变换，再交给 store 写回 mesh 与刚体。
 *
 * 支持范围（不要当成完整的 Blender 变换）：
 * - 移动：各轴独立位移，支持三轴；
 * - 旋转：绕 pivot 的刚体旋转，位置随旋转绕 pivot 转动，对象自身旋转叠加同一 delta；
 * - 缩放：**等比**。TransformControls 的缩放轴柄会只改一个轴，
 *   这里取三轴比例的平均值作为统一缩放系数，位置也按同一系数相对 pivot 缩放。
 *   多选非等比缩放会产生剪切，本版本不支持。
 */
import * as THREE from 'three'

export type GizmoMode = 'translate' | 'rotate' | 'scale'

export interface TransformTriple {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
}

/** 深拷贝一份变换，避免调用方持有的对象被后续写回污染 */
export const cloneTransform = (transform: TransformTriple): TransformTriple => ({
  position: { ...transform.position },
  rotation: { ...transform.rotation },
  scale: { ...transform.scale },
})

const toVector = (value: { x: number; y: number; z: number }): THREE.Vector3 =>
  new THREE.Vector3(value.x, value.y, value.z)

const toEuler = (value: { x: number; y: number; z: number }): THREE.Euler =>
  new THREE.Euler(value.x, value.y, value.z, 'XYZ')

const fromVector = (value: THREE.Vector3): { x: number; y: number; z: number } => ({
  x: value.x,
  y: value.y,
  z: value.z,
})

const fromEuler = (value: THREE.Euler): { x: number; y: number; z: number } => ({
  x: value.x,
  y: value.y,
  z: value.z,
})

/** 缩放比例的除数保护：起始值为 0 时视为「该轴不参与缩放」 */
const safeRatio = (now: number, start: number): number =>
  Math.abs(start) > 1e-8 ? now / start : 1

/**
 * 计算 pivot 变化后每个对象的新变换。
 *
 * `items` 是拖动开始时各对象（世界空间）的变换快照，
 * `pivotStart` / `pivotNow` 是 pivot 在拖动开始与当前时刻的变换。
 */
export const applyPivotDelta = (
  items: TransformTriple[],
  pivotStart: TransformTriple,
  pivotNow: TransformTriple,
  mode: GizmoMode,
): TransformTriple[] => {
  if (items.length === 0) return []

  if (mode === 'translate') {
    const delta = toVector(pivotNow.position).sub(toVector(pivotStart.position))
    return items.map((item) => ({
      position: {
        x: item.position.x + delta.x,
        y: item.position.y + delta.y,
        z: item.position.z + delta.z,
      },
      rotation: { ...item.rotation },
      scale: { ...item.scale },
    }))
  }

  if (mode === 'rotate') {
    const startQuaternion = new THREE.Quaternion().setFromEuler(toEuler(pivotStart.rotation))
    const nowQuaternion = new THREE.Quaternion().setFromEuler(toEuler(pivotNow.rotation))
    // delta = qNow * qStart⁻¹：从起始朝向转到当前朝向的那一步
    const delta = nowQuaternion.multiply(startQuaternion.invert())
    const pivotPosition = toVector(pivotStart.position)

    return items.map((item) => {
      const offset = toVector(item.position).sub(pivotPosition).applyQuaternion(delta)
      const position = pivotPosition.clone().add(offset)
      const rotation = delta
        .clone()
        .multiply(new THREE.Quaternion().setFromEuler(toEuler(item.rotation)))
      const euler = new THREE.Euler().setFromQuaternion(rotation, 'XYZ')

      return {
        position: fromVector(position),
        rotation: fromEuler(euler),
        scale: { ...item.scale },
      }
    })
  }

  // scale：等比（三轴比例的平均值），位置相对 pivot 同步缩放
  const factor =
    (safeRatio(pivotNow.scale.x, pivotStart.scale.x) +
      safeRatio(pivotNow.scale.y, pivotStart.scale.y) +
      safeRatio(pivotNow.scale.z, pivotStart.scale.z)) /
    3
  const uniform = Number.isFinite(factor) && factor > 0 ? factor : 1
  const pivotPosition = toVector(pivotStart.position)

  return items.map((item) => {
    const offset = toVector(item.position).sub(pivotPosition).multiplyScalar(uniform)
    const position = pivotPosition.clone().add(offset)

    return {
      position: fromVector(position),
      rotation: { ...item.rotation },
      scale: {
        x: item.scale.x * uniform,
        y: item.scale.y * uniform,
        z: item.scale.z * uniform,
      },
    }
  })
}
