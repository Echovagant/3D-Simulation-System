import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { scheduleRapierWarmup, type RapierWarmupEnv } from './rapierWarmup'

/**
 * 预热时机的回归网：什么时候该下载、什么时候不该、兜底与取消。
 * 定时器用假的，首屏渲染与请求结束都由用例拨动。
 */

const TIMING = { quietMs: 3000, deadlineMs: 6000 }

/** 可控的环境替身：首屏是否画完、请求何时结束、空闲回调队列都由用例决定 */
const makeEnv = (overrides: Partial<RapierWarmupEnv> = {}) => {
  const state = { painted: false }
  const idle: (() => void)[] = []
  let paintWatcher: (() => void) | null = null
  let requestWatcher: (() => void) | null = null
  const unsubscribed: string[] = []
  const env: RapierWarmupEnv = {
    load: vi.fn(),
    watchFirstPaint: (painted) => {
      paintWatcher = painted
      // 和带 buffered 的性能观察器一致：首屏在订阅之前就已经画完，订阅时立刻上报
      if (state.painted) painted()
      return () => {
        unsubscribed.push('paint')
        paintWatcher = null
      }
    },
    watchRequests: (finished) => {
      requestWatcher = finished
      return () => {
        unsubscribed.push('requests')
        requestWatcher = null
      }
    },
    whenIdle: (task) => {
      idle.push(task)
    },
    ...overrides,
  }
  return {
    env,
    state,
    load: env.load as ReturnType<typeof vi.fn>,
    unsubscribed,
    /** 模拟浏览器上报首屏渲染 */
    paint: () => {
      state.painted = true
      paintWatcher?.()
    },
    /** 模拟浏览器上报「有一个请求结束了」 */
    finishRequest: () => requestWatcher?.(),
    /** 跑完排队中的空闲回调（真正触发加载） */
    runIdle: () => {
      const pending = [...idle]
      idle.length = 0
      pending.forEach((task) => task())
    },
    idlePending: () => idle.length,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('物理引擎预热的时机', () => {
  it('首屏已画完：网络连续安静满窗口才下载，且只下一次', () => {
    const h = makeEnv()
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(TIMING.quietMs - 1)
    expect(h.idlePending()).toBe(0)
    expect(h.load).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)

    // 之后不管过多久都不会再排一次
    vi.advanceTimersByTime(TIMING.deadlineMs * 2)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('首屏还没画完时不下载；画完之后才开始量安静窗口', () => {
    const h = makeEnv()
    scheduleRapierWarmup(h.env, TIMING)

    // 没到兜底时间之前，首屏不画就一直不下载
    vi.advanceTimersByTime(TIMING.quietMs * 2 - 1000)
    expect(h.idlePending()).toBe(0)

    h.paint()
    vi.advanceTimersByTime(TIMING.quietMs - 1)
    expect(h.idlePending()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('安静窗口内又结束了一个请求：从头重新计时', () => {
    const h = makeEnv()
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(TIMING.quietMs - 500)
    h.finishRequest()
    vi.advanceTimersByTime(TIMING.quietMs - 1)
    expect(h.idlePending()).toBe(0)

    vi.advanceTimersByTime(1)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('请求一个接一个地结束：每来一个都重新计时，直到真正安静下来', () => {
    const h = makeEnv()
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(1000)
      h.finishRequest()
    }
    expect(h.idlePending()).toBe(0)

    vi.advanceTimersByTime(TIMING.quietMs - 1)
    expect(h.idlePending()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('首屏画完之前结束的请求不计时：计时从画完那一刻算', () => {
    const h = makeEnv()
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(500)
    h.finishRequest()
    vi.advanceTimersByTime(500)
    h.paint()

    vi.advanceTimersByTime(TIMING.quietMs - 1)
    expect(h.idlePending()).toBe(0)
    vi.advanceTimersByTime(1)
    expect(h.idlePending()).toBe(1)
  })

  it('请求一直不停：到兜底时间也下载，且只下载一次', () => {
    const h = makeEnv()
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    for (let elapsed = 500; elapsed < TIMING.deadlineMs; elapsed += 500) {
      vi.advanceTimersByTime(500)
      h.finishRequest()
      expect(h.idlePending()).toBe(0)
    }
    vi.advanceTimersByTime(500)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(TIMING.deadlineMs)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('首屏迟迟不画：一直不下载（后台标签页不白花流量）', () => {
    const h = makeEnv()
    scheduleRapierWarmup(h.env, TIMING)

    // 期间就算有请求结束、过了兜底时间，也不起计时
    vi.advanceTimersByTime(TIMING.deadlineMs * 2)
    h.finishRequest()
    vi.advanceTimersByTime(TIMING.deadlineMs * 2)
    expect(h.idlePending()).toBe(0)
    expect(h.load).not.toHaveBeenCalled()

    // 画完之后照常计时
    h.paint()
    vi.advanceTimersByTime(TIMING.quietMs)
    expect(h.idlePending()).toBe(1)
  })

  it('省流量模式：完全不下载', () => {
    const h = makeEnv({ saveData: true })
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(TIMING.deadlineMs * 3)
    h.runIdle()
    expect(h.load).not.toHaveBeenCalled()
    expect(h.idlePending()).toBe(0)
  })

  it('浏览器不上报首屏渲染：按已画完处理，安静满窗口就下载', () => {
    const h = makeEnv({ watchFirstPaint: () => null })
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(TIMING.quietMs)
    expect(h.idlePending()).toBe(1)
  })

  it('浏览器不上报请求结束：画完后安静满窗口就下载', () => {
    const h = makeEnv({ watchRequests: () => null })
    h.paint()
    scheduleRapierWarmup(h.env, TIMING)

    vi.advanceTimersByTime(TIMING.quietMs)
    expect(h.idlePending()).toBe(1)
    h.runIdle()
    expect(h.load).toHaveBeenCalledTimes(1)
  })

  it('等待中被取消：两个订阅都退掉，之后既不计时也不下载', () => {
    const h = makeEnv()
    const cancel = scheduleRapierWarmup(h.env, TIMING)
    expect(h.unsubscribed).toEqual([])

    cancel()
    expect(h.unsubscribed.sort()).toEqual(['paint', 'requests'])

    h.paint()
    vi.advanceTimersByTime(TIMING.deadlineMs * 2)
    expect(h.idlePending()).toBe(0)
    expect(h.load).not.toHaveBeenCalled()
  })

  it('已交给空闲时段但还没执行时被取消：不下载', () => {
    const h = makeEnv()
    h.paint()
    const cancel = scheduleRapierWarmup(h.env, TIMING)
    vi.advanceTimersByTime(TIMING.quietMs)
    expect(h.idlePending()).toBe(1)

    cancel()
    h.runIdle()
    expect(h.load).not.toHaveBeenCalled()
  })

  it('加载失败不留未处理的异常：同步抛错与返回被拒绝的 Promise 都吞掉', async () => {
    const sync = makeEnv({ load: () => { throw new Error('sync') } })
    sync.paint()
    scheduleRapierWarmup(sync.env, TIMING)
    vi.advanceTimersByTime(TIMING.quietMs)
    expect(() => sync.runIdle()).not.toThrow()

    const rejected = makeEnv({ load: () => Promise.reject(new Error('async')) })
    rejected.paint()
    scheduleRapierWarmup(rejected.env, TIMING)
    vi.advanceTimersByTime(TIMING.quietMs)
    expect(() => rejected.runIdle()).not.toThrow()
    await Promise.resolve()
    await Promise.resolve()
  })
})
