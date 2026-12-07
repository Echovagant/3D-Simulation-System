/**
 * 3D 场景的取景参数。
 *
 * ⚠️ 相机位置、视野角、**目标点**必须放在一起，因为它们是配套的：
 * 轨道控制器的 `target` 和相机的 `lookAt` 必须是**同一个点**。
 *
 * 不一致时不会立刻报错——控制器会在第一次 `update()` 时把相机改瞄到 target 那个点，
 * 于是画面里的内容整体被压偏（就是「场景偏下」那一下）。
 * 仿真实验室之前就踩过：相机 `lookAt(0,0,0)`，控制器 `target.set(0,2,0)`。
 *
 * 写成一份、两个地方都从这儿取，就不会再对不上。
 */

/** 一组取景参数 */
export interface SceneFraming {
  /** 相机位置 */
  position: { x: number; y: number; z: number }
  /** 视野角（度） */
  fov: number
  /** 相机与轨道控制器共用的目标点 */
  target: { x: number; y: number; z: number }
}

/**
 * 仿真实验室的取景。
 *
 * 正对场地中心、俯角 45°、视野 60°：20×20 米的地面整块铺进画面，
 * 物体在画面里够大，上半屏不留一片黑。
 */
export const labFraming: SceneFraming = {
  position: { x: 0, y: 6, z: 6 },
  fov: 60,
  target: { x: 0, y: 0, z: 0 },
}

/**
 * AI 演武场的取景。
 *
 * 场地是 48×48 米，比实验室大一倍多，相机也得相应退远：
 * 正对中心、俯角约 38°、视野 50°，整块场地收进画面，围墙读得出来。
 */
export const arenaFraming: SceneFraming = {
  position: { x: 0, y: 27, z: 34 },
  fov: 50,
  target: { x: 0, y: 0, z: 0 },
}
/** 内容包围球：中心与半径，用于按内容取景 */
export interface ContentBounds {
  center: { x: number; y: number; z: number }
  radius: number
}

/** 从一组位置点算包围球；没有点或半径为 0 时返回 null（调用方用默认机位） */
export const boundsFromPoints = (
  points: Array<{ x: number; y?: number; z: number }>,
): ContentBounds | null => {
  if (points.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const point of points) {
    const y = point.y ?? 0
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
    minZ = Math.min(minZ, point.z)
    maxZ = Math.max(maxZ, point.z)
  }
  const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2
  if (!Number.isFinite(radius) || radius <= 0) return null
  return {
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    radius,
  }
}

/**
 * 按内容取景：让关键内容在默认画面里占够比例，而不是「小物体 + 大片空地」。
 *
 * 没有内容（或内容退化成一个点）时返回调用方给的默认机位；方向默认与编辑器一致
 * （斜 45° 俯视），可覆盖。返回的 target 与 position 仍是一组配套参数，
 * 调用方必须同时用于相机 lookAt 与 OrbitControls.target。
 */
export const fitCameraToContent = (
  bounds: ContentBounds | null,
  fallback: SceneFraming,
  options?: { padding?: number; direction?: { x: number; y: number; z: number } },
): SceneFraming => {
  if (!bounds) return fallback
  const padding = options?.padding ?? 1.35
  const direction = options?.direction ?? { x: 1, y: 0.78, z: 1 }
  const length = Math.hypot(direction.x, direction.y, direction.z) || 1
  const unit = { x: direction.x / length, y: direction.y / length, z: direction.z / length }
  const distance = (bounds.radius * padding) / Math.tan((fallback.fov * Math.PI) / 360)
  return {
    fov: fallback.fov,
    target: { ...bounds.center },
    position: {
      x: bounds.center.x + unit.x * distance,
      y: bounds.center.y + unit.y * distance,
      z: bounds.center.z + unit.z * distance,
    },
  }
}
