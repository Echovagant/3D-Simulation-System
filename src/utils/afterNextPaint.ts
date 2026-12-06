/**
 * 等浏览器把当前这一帧画完，再继续后面的重活。
 *
 * 用途：把一段长时间的同步工作切开（比如仿真实验室的初始化）。
 * 挂载后直接一路同步干到首帧，主线程一次都不让出，加载态要到全部就绪才第一次上屏。
 *
 * 两次 rAF 而不是一次：rAF 回调跑在样式、布局、绘制之前，只等一次的话，
 * 回调里接着干的重活仍然排在绘制前面，等于没让。
 * 后台标签页里 rAF 不会触发，用定时器兜底放行，初始化不至于停到用户切回来。
 */
const FALLBACK_MS = 250

export const afterNextPaint = (): Promise<void> =>
  new Promise((resolve) => {
    if (document.hidden || typeof requestAnimationFrame !== 'function') {
      resolve()
      return
    }
    const fallback = window.setTimeout(resolve, FALLBACK_MS)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.clearTimeout(fallback)
        resolve()
      })
    })
  })
