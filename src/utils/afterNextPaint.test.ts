// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { afterNextPaint } from './afterNextPaint'

type Frame = (time: number) => void

/** 可控的帧队列：用例决定何时跑第几帧 */
const installFrames = () => {
  const queue: Frame[] = []
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: Frame) => {
    queue.push(cb)
    return queue.length
  })
  return {
    runFrame: () => {
      const pending = [...queue]
      queue.length = 0
      pending.forEach((cb) => cb(0))
    },
    pending: () => queue.length,
  }
}

/** Promise 的回调排在微任务里：触发之后要把微任务走完再断言 */
const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
})

describe('afterNextPaint', () => {
  it('只等一次帧还不够：第二帧之后才继续', async () => {
    const frames = installFrames()
    let continued = false
    void afterNextPaint().then(() => {
      continued = true
    })

    frames.runFrame()
    await flush()
    expect(continued).toBe(false)

    frames.runFrame()
    await flush()
    expect(continued).toBe(true)
  })

  it('后台标签页里 rAF 不触发：直接放行，不排队', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    const frames = installFrames()
    let continued = false
    void afterNextPaint().then(() => {
      continued = true
    })

    await flush()
    expect(continued).toBe(true)
    expect(frames.pending()).toBe(0)
  })

  it('帧一直不来（标签页中途切到后台）：到点由定时器兜底放行', async () => {
    vi.useFakeTimers()
    installFrames()
    let continued = false
    void afterNextPaint().then(() => {
      continued = true
    })

    vi.advanceTimersByTime(249)
    await flush()
    expect(continued).toBe(false)
    vi.advanceTimersByTime(1)
    await flush()
    expect(continued).toBe(true)
  })

  it('正常等到第二帧后，兜底定时器要清掉', async () => {
    vi.useFakeTimers()
    const frames = installFrames()
    let continued = false
    void afterNextPaint().then(() => {
      continued = true
    })

    frames.runFrame()
    frames.runFrame()
    await flush()
    expect(continued).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
