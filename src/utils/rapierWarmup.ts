/**
 * 物理引擎（Rapier，wasm 线上压缩后约 1.18 MB）的预热时机。
 *
 * 预热 = 提前把引擎下载并初始化好，进 3D 页面时不用现等。
 * 代价是这 1.18 MB 会和用户真正想看的内容抢带宽，所以不能一进站就下：
 * 等首屏画完、并且网络**连续**安静了一段时间（quietMs）再下。
 * 「刚画完就点走」是最常见的操作，那一刻网络只是瞬时空闲——
 * 只看「此刻空不空闲」，预热会正好压在用户要点开的内容前面
 * （限速 1.6 Mbps 实测：进站 2.5 秒后进模型库，24 张缩略图全部出来晚 0.74 秒）。
 *
 * 网络是否安静只能从「请求结束」事件上判断：Resource Timing 在请求结束时
 * 才有条目，在途的请求页面里看不见。所以口径是「上一个请求结束满了 quietMs」，
 * 期间每结束一个请求就重新计时。
 *
 * 一切都从首屏画完那一刻起算：后台标签页不画屏，就不替它白花这 1.18 MB。
 * 画完之后页面一直在请求、安静窗口凑不满时，到兜底时间直接预热。
 * 省流量模式不预热。纯调度逻辑，浏览器依赖全部由调用方注入（见 RapierWarmupEnv），
 * 可单测。
 */

export interface RapierWarmupEnv {
  /** 真正的加载动作；失败不向外抛（进入页面时会按需重试） */
  load: () => unknown
  /** 省流量模式：不替用户花这 1.18 MB */
  saveData?: boolean
  /** 订阅「首屏已渲染」；返回取消订阅，浏览器不支持时返回 null（按已渲染处理） */
  watchFirstPaint?: (painted: () => void) => (() => void) | null
  /** 订阅「有一个请求结束了」；返回取消订阅，拿不到时返回 null（不再重新计时） */
  watchRequests?: (finished: () => void) => (() => void) | null
  /** 条件满足后，把加载动作交给浏览器的空闲时段 */
  whenIdle: (task: () => void) => void
}

export interface RapierWarmupTiming {
  /** 首屏画完后，网络要连续安静多久才开始预热 */
  quietMs: number
  /** 兜底：首屏画完之后最多等这么久，等不到安静窗口也直接预热 */
  deadlineMs: number
}

export const DEFAULT_WARMUP_TIMING: RapierWarmupTiming = { quietMs: 3000, deadlineMs: 6000 }

/**
 * 安排一次预热，返回取消函数（组件卸载时调用，之后不再预热）。
 *
 * 状态只有一条路：等待条件 → 已交给空闲回调 → 已加载；
 * 等待中和已交给空闲回调时都可以被取消。
 */
export const scheduleRapierWarmup = (
  env: RapierWarmupEnv,
  timing: RapierWarmupTiming = DEFAULT_WARMUP_TIMING,
): (() => void) => {
  // 省流量模式：不替用户花这 1.18 MB
  if (env.saveData) return () => {}

  let state: 'waiting' | 'scheduled' | 'done' | 'cancelled' = 'waiting'
  let painted = false
  let quietTimer: ReturnType<typeof setTimeout> | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  const unwatchers: Array<() => void> = []

  function stopWaiting(): void {
    while (unwatchers.length) unwatchers.pop()?.()
    if (quietTimer !== null) clearTimeout(quietTimer)
    if (deadlineTimer !== null) clearTimeout(deadlineTimer)
    quietTimer = null
    deadlineTimer = null
  }

  const warm = (): void => {
    if (state !== 'waiting') return
    state = 'scheduled'
    stopWaiting()
    env.whenIdle(() => {
      // 交给空闲时段之后，组件可能已经卸载
      if (state !== 'scheduled') return
      state = 'done'
      try {
        // 预热失败不响应用户：真正进入页面时按需加载会重试
        void Promise.resolve(env.load()).catch(() => {})
      } catch {
        // 同上：加载动作同步抛错也吞掉
      }
    })
  }

  /** 首屏画完之后，从「现在」起重新量这段安静 */
  const restartQuietTimer = (): void => {
    if (state !== 'waiting' || !painted) return
    if (quietTimer !== null) clearTimeout(quietTimer)
    quietTimer = setTimeout(warm, timing.quietMs)
  }

  const onFirstPaint = (): void => {
    if (state !== 'waiting' || painted) return
    painted = true
    restartQuietTimer()
    deadlineTimer = setTimeout(warm, timing.deadlineMs)
  }

  // 拿不到首屏上报的浏览器：不因为它一直等，现在就当画完了
  let observesPaint = false
  if (env.watchFirstPaint) {
    const unwatch = env.watchFirstPaint(onFirstPaint)
    if (unwatch) {
      unwatchers.push(unwatch)
      observesPaint = true
    }
  }
  if (env.watchRequests) {
    const unwatch = env.watchRequests(restartQuietTimer)
    if (unwatch) unwatchers.push(unwatch)
  }
  if (!observesPaint) onFirstPaint()

  return () => {
    if (state === 'done') return
    state = 'cancelled'
    stopWaiting()
  }
}
