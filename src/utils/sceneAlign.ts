/**
 * 多选对齐的纯计算。
 *
 * 输入是各对象的**世界包围盒**（由调用方用 Box3.setFromObject 算好），
 * 输出是每个对象位置需要施加的位移。这里不碰 three 对象，也不改 store——
 * 视口与属性面板只负责把结果写回场景。
 */

export type AlignAxis = 'x' | 'y' | 'z'
export type AlignMode = 'min' | 'center' | 'max'

export interface AlignBox {
  min: { x: number; y: number; z: number }
  max: { x: number; y: number; z: number }
}

export interface AlignOffset {
  x: number
  y: number
  z: number
}

/**
 * 组合包围盒在该轴上的对齐目标值。
 *
 * - min：所有包围盒的最小值（整体贴左/贴下/贴后）
 * - max：所有包围盒的最大值（整体贴右/贴上/贴前）
 * - center：组合包围盒的中点
 */
export const resolveAlignTarget = (
  boxes: AlignBox[],
  axis: AlignAxis,
  mode: AlignMode,
): number => {
  if (boxes.length === 0) return 0

  if (mode === 'min') {
    return Math.min(...boxes.map((box) => box.min[axis]))
  }
  if (mode === 'max') {
    return Math.max(...boxes.map((box) => box.max[axis]))
  }

  const min = Math.min(...boxes.map((box) => box.min[axis]))
  const max = Math.max(...boxes.map((box) => box.max[axis]))
  return (min + max) / 2
}

/**
 * 每个对象为了让自己的「边 / 中点」落到目标值，需要移动的位移。
 *
 * 返回值与 boxes 一一对应；只在指定轴上非零，其余轴保持 0。
 */
export const computeAlignOffsets = (
  boxes: AlignBox[],
  axis: AlignAxis,
  mode: AlignMode,
): AlignOffset[] => {
  const target = resolveAlignTarget(boxes, axis, mode)

  return boxes.map((box) => {
    const current =
      mode === 'min'
        ? box.min[axis]
        : mode === 'max'
          ? box.max[axis]
          : (box.min[axis] + box.max[axis]) / 2
    const delta = target - current

    return {
      x: axis === 'x' ? delta : 0,
      y: axis === 'y' ? delta : 0,
      z: axis === 'z' ? delta : 0,
    }
  })
}
