// src/composables/useRenderer.ts
import { onMounted, onUnmounted, type ShallowRef } from 'vue'
import * as THREE from 'three'
import { useThree } from './useThree'

/**
 * `useRenderer` 不再持有渲染器，只是「用某个容器把渲染器初始化出来」这个动作。
 *
 * 渲染器的**唯一持有者是 `useThree`**（模块级单例），
 * 因此渲染循环与轨道控制器拿到的必然是同一个渲染器。
 */
export interface RendererInstance {
  renderer: ShallowRef<THREE.WebGLRenderer | null>
  initRenderer: (container: HTMLElement) => THREE.WebGLRenderer | null
  handleResize: () => void
}

export function useRenderer(): RendererInstance {
  const { renderer, camera, initRenderer: initThreeRenderer } = useThree()
  let resizeObserver: ResizeObserver | null = null
  let resizeFrame = 0
  let lastWidth = -1
  let lastHeight = -1

  const initRenderer = (container: HTMLElement): THREE.WebGLRenderer | null => {
    // canvas 由这里创建：display:block 去掉行内元素底部的空隙，
    // 否则容器会比画面多出几像素，出现滚动条
    const canvas = document.createElement('canvas')
    canvas.style.display = 'block'
    container.appendChild(canvas)
    const instance = initThreeRenderer(canvas, container.clientWidth, container.clientHeight)
    lastWidth = container.clientWidth
    lastHeight = container.clientHeight

    // 容器级尺寸监听：抽屉导航展开/收起只改容器宽度，**不触发 window resize**。
    // 只监听 window 的话，画面会被 CSS 拉伸而 camera.aspect 仍停留在旧值。
    resizeObserver?.disconnect()
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        // 连续变化（导航宽度过渡）合到下一帧，尺寸没变就不重设 drawing buffer
        if (resizeFrame) return
        resizeFrame = requestAnimationFrame(() => {
          resizeFrame = 0
          handleResize()
        })
      })
      resizeObserver.observe(container)
    }
    return instance
  }

  /**
   * 跟随容器尺寸调整渲染器与相机比例。
   *
   * 画布还没挂进容器时（初始化早期）退回窗口尺寸；
   * Math.max(height, 1) 是防极端布局下除以 0。
   */
  const handleResize = (): void => {
    const current = renderer.value
    if (!current) return
    const parent = current.domElement.parentElement
    const width = parent?.clientWidth || window.innerWidth
    const height = parent?.clientHeight || window.innerHeight
    if (width === lastWidth && height === lastHeight) return
    lastWidth = width
    lastHeight = height
    current.setSize(width, height, false)
    if (camera.value) {
      camera.value.aspect = width / Math.max(height, 1)
      camera.value.updateProjectionMatrix()
    }
  }

  onMounted(() => window.addEventListener('resize', handleResize))
  onUnmounted(() => {
    window.removeEventListener('resize', handleResize)
    resizeObserver?.disconnect()
    resizeObserver = null
    if (resizeFrame) cancelAnimationFrame(resizeFrame)
    resizeFrame = 0
  })

  return { renderer, initRenderer, handleResize }
}
