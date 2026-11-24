import type * as RapierModule from '@dimforge/rapier3d'

/** compat 构建的初始化 Promise——只跑一次 */
let initPromise: Promise<void> | null = null
/** 整条加载链（动态 import + WASM 初始化）的共享 Promise；失败后清空，允许重试 */
let loadPromise: Promise<typeof RapierModule> | null = null

/**
 * 引擎加载上限：WASM 下载/实例化卡住时不能无限等待。
 *
 * 场景编辑器、仿真实验室、渲染页都共用这一层；超时后必须清掉缓存，
 * 否则「重试」会永远复用同一个失败/挂起的 Promise。
 */
const RAPIER_LOAD_TIMEOUT_MS = 12000

const withTimeout = async <T>(task: Promise<T>, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label}超时（${RAPIER_LOAD_TIMEOUT_MS / 1000} 秒）`)),
      RAPIER_LOAD_TIMEOUT_MS,
    )
  })
  try {
    return await Promise.race([task, timeout])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

const loadRapierOnce = async (): Promise<typeof RapierModule> => {
  const rapierModule = await import('@dimforge/rapier3d')
  const maybeInit = (rapierModule as { init?: () => Promise<void> }).init
  if (typeof maybeInit === 'function') {
    // compat 的 init() 只能跑一次：重复调用会重复解一遍内联的 WASM
    initPromise = initPromise ?? maybeInit()
    try {
      await initPromise
    } catch (error) {
      // 失败的 init Promise 不能留着：留着会让后续每次重试都立刻失败
      initPromise = null
      throw error
    }
  }
  // 诊断钩子：性能测量脚本用它确认 wasm 已就绪（空闲预热生效与否）
  if (typeof window !== 'undefined') {
    ;(window as { __rapierWarm?: boolean }).__rapierWarm = true
  }
  return rapierModule
}

/**
 * 物理引擎按需加载：Rapier 带 WASM，体积大，不能进主包。
 *
 * 单独成模块（而不是直接写在 useSceneEditor 里）的唯一原因是可测性——
 * 测试可以用替身替换掉这一层动态 import，从而在 jsdom 里跑通
 * 「创建物体 → 删除物体 → 刚体离开物理世界」的完整链路。
 * 生产环境的行为与之前完全一致：仍然是运行时才加载 Rapier。
 *
 * ⚠️ 官方包（`@dimforge/rapier3d`）在 import 时就自己完成了 WASM 初始化，
 * 压根不导出 `init`；compat 包（`@dimforge/rapier3d-compat`）则必须显式
 * `await init()` 才会加载内联的 WASM。测试环境把官方包别名到了 compat，
 * 所以这里按"有没有 init"来区分——两条路径都能用，且官方路径不会触发
 * compat 内部那条弃用警告。
 */
export const loadRapier = async (): Promise<typeof RapierModule> => {
  if (!loadPromise) {
    loadPromise = withTimeout(loadRapierOnce(), '物理引擎加载').catch((error) => {
      // 失败/超时后必须清空：下一次调用（重试、另一个页面）重新尝试
      loadPromise = null
      throw error
    })
  }
  return await loadPromise
}
