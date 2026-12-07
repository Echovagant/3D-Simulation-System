<template>
  <div class="app">
    <!-- 背景：几何空间（函数曲面线框 + 立方体阵列，见 style 段与 geometry-background.ts） -->
    <div class="app-background">
      <canvas ref="bgCanvas" class="bg-webgl" aria-hidden="true"></canvas>
    </div>
    <div class="app-container">
      <!-- 侧边导航 -->
      <aside
        class="shell"
        v-show="showNavigate()"
        :class="{ show: sidebarShow, 'nav-expanded': navExpanded }"
        :aria-expanded="navExpanded"
        @pointerenter="handleNavEnter"
        @pointerleave="handleNavLeave"
      >
        <div class="sidebar-content">
          <!-- 导航Logo区域 -->
          <ul class="nav-list">
            <li class="nav-item active" id="nav-logo">
              <a href="#" class="nav-link" @click.prevent>
                <div class="icon">
                  <div class="imageBox">
                    <img src="./assets/images/logo.svg" alt="3D仿真系统" class="logo-img" />
                  </div>
                </div>
                <div class="text">3D仿真系统</div>
              </a>
            </li>

            <!-- 导航链接列表 -->
            <li
              class="nav-item"
              :class="{ active: activeNavKey === 'overview' }"
              @click="setActiveNav('overview')"
            >
              <RouterLink to="/overview" class="nav-link" title="返回主门户">
                <div class="icon"><i class="fa-solid fa-house"></i></div>
                <div class="text">总览</div>
              </RouterLink>
            </li>

            <li
              class="nav-item"
              :class="{ active: activeNavKey === 'scene-editor' }"
              @click="setActiveNav('scene-editor')"
            >
              <RouterLink to="/scene-editor" class="nav-link" title="构建和编辑3D场景">
                <div class="icon"><i class="fa-solid fa-cubes"></i></div>
                <div class="text">场景编辑器</div>
              </RouterLink>
            </li>

            <li
              class="nav-item"
              :class="{ active: activeNavKey === 'simulation-lab' }"
              @click="setActiveNav('simulation-lab')"
            >
              <RouterLink to="/simulation-lab" class="nav-link" title="运行和观察物理仿真">
                <div class="icon"><i class="fa-solid fa-flask"></i></div>
                <div class="text">仿真实验室</div>
              </RouterLink>
            </li>

            <li
              class="nav-item"
              :class="{ active: activeNavKey === 'resource-center' }"
              @click="setActiveNav('resource-center')"
            >
              <RouterLink to="/resource-center" class="nav-link" title="模型、场景模板与材质">
                <div class="icon"><i class="fa-solid fa-boxes-stacked"></i></div>
                <div class="text">资源中心</div>
              </RouterLink>
            </li>

            <li
              class="nav-item"
              :class="{ active: activeNavKey === 'ai-lab' }"
              @click="setActiveNav('ai-lab')"
            >
              <RouterLink to="/ai-lab" class="nav-link" title="实时演练与评测审计">
                <div class="icon"><i class="fa-solid fa-robot"></i></div>
                <div class="text">AI 实验室</div>
              </RouterLink>
            </li>
          </ul>
        </div>
      </aside>

      <main class="main-container">
        <div class="page-content" :class="{ 'page-content--full': isFullBleed }">
          <RouterView />
        </div>
      </main>
    </div>

    <!-- 移动端菜单按钮 -->
    <div class="mobile-menu-btn" @click="toggleSidebar" v-show="showNavigate()">
      <i class="fa-solid fa-bars"></i>
    </div>
  </div>
</template>

<script lang="ts" setup name="App">
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import {
  mountGeometryBackground,
  type GeometryBackgroundHandle,
} from '@/background/geometry-background'
import { scheduleRapierWarmup } from '@/utils/rapierWarmup'
import '@/assets/styles/app-global.css'

// 「几何空间」背景：函数曲面线框 + 立方体阵列 + 坐标网格（黑金镜像空间）
const bgCanvas = ref<HTMLCanvasElement | null>(null)
/** 取消物理引擎的预热安排（组件卸载时调用） */
let cancelRapierWarmup: (() => void) | null = null
let bgHandle: GeometryBackgroundHandle | null = null

const isMobile = ref(false)
// 监听窗口大小变化，更新设备类型
const checkIsMobile = () => {
  isMobile.value = window.innerWidth < 768
}
// 原有路由逻辑保留
const $route = useRoute()
// 新增：控制侧边栏激活状态（解决路由切换时active样式同步）
const activeNavKey = ref('overview')
// 新增：移动端侧边栏显示控制
const sidebarShow = ref(false)

/**
 * 桌面端抽屉导航：默认收起为 68px 窄轨；鼠标进入窄轨或已展开的抽屉后展开，
 * 移出后自动收起。
 *
 * 展开/收起都有短暂的意图确认：划过窄轨不误触展开，离开抽屉后也不立刻收回，
 * 避免鼠标在导航项之间移动时反复开合。主内容区的 margin 与抽屉宽度同源过渡。
 */
const navExpanded = ref(false)
let navExpandTimer: ReturnType<typeof setTimeout> | null = null
let navCollapseTimer: ReturnType<typeof setTimeout> | null = null

const clearNavTimer = (timer: ReturnType<typeof setTimeout> | null): null => {
  if (timer !== null) clearTimeout(timer)
  return null
}

const handleNavEnter = (): void => {
  navCollapseTimer = clearNavTimer(navCollapseTimer)
  if (navExpanded.value || navExpandTimer !== null) return
  // 90ms 的进入确认：快速划过窄轨不展开，避免误触
  navExpandTimer = setTimeout(() => {
    navExpanded.value = true
    navExpandTimer = null
  }, 90)
}

const handleNavLeave = (): void => {
  navExpandTimer = clearNavTimer(navExpandTimer)
  if (!navExpanded.value || navCollapseTimer !== null) return
  // 200ms 的离开缓冲：鼠标短暂移出（去点相邻区域）不立刻收起
  navCollapseTimer = setTimeout(() => {
    navExpanded.value = false
    navCollapseTimer = null
  }, 200)
}

// 原有导航显示逻辑保留。注意：'/home'、'/ai_star'、'/ai-2' 是历史遗留路径，
// 当前路由表里已经没有对应页面——这个判断实际恒为真，导航始终显示。
const showNavigate = () => {
  return !['/home', '/ai_star', '/ai-2'].includes($route.path)
}

/**
 * 3D 场景要铺满，不受页面容器限制。
 *
 * 页面容器默认有 `max-width: 1400px` + 居中留白 + 30px 内边距，
 * 在 1600px 的屏上，演武场的 3D 视口被压到 754px 宽、上下还各空一截。
 * 这些页面要让 3D 场景占满可用区域——**不论父容器怎么限制**。
 * 按前缀匹配：`/ai-lab` 的两个子页签、编辑器的高级入口都算铺满页面。
 */
const FULL_BLEED_ROUTES = ['/ai-lab', '/simulation-lab', '/scene-editor']
const isFullBleed = computed(() =>
  FULL_BLEED_ROUTES.some(
    (prefix) => $route.path === prefix || $route.path.startsWith(`${prefix}/`),
  ),
)

/**
 * 这三个页面各自要创建高性能 WebGL 上下文。
 *
 * 装饰背景进入 3D 主页面时**暂停并隐藏**，而不是销毁重建：
 * 反复 forceContextLoss + 新建 canvas 会把 WebGL 上下文预算耗光，
 * 背景 canvas 最终丢上下文并被画成白色，盖住下面的深色渐变。
 * 保留一个低功耗上下文、只停渲染，既不影响主视口性能，也不会丢上下文。
 */
const isHeavy3DRoute = (path: string) =>
  FULL_BLEED_ROUTES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))

const startBackground = () => {
  if (bgHandle || isHeavy3DRoute($route.path)) return
  const canvas = bgCanvas.value
  if (!canvas) return
  try {
    bgHandle = mountGeometryBackground(canvas)
  } catch (error) {
    console.warn('[App] 背景渲染初始化失败，已跳过装饰背景', error)
    bgHandle = null
  }
}

const suspendBackground = () => {
  bgHandle?.setRunning(false)
  // 隐藏而不销毁：丢上下文的 canvas 在部分机器上会画成白色
  if (bgCanvas.value) bgCanvas.value.style.visibility = 'hidden'
}

/** 上下文只重建一次：避免「坏了就无限重建」再次把上下文预算耗光 */
let backgroundRecoveryUsed = false

const replaceBackgroundCanvas = (): HTMLCanvasElement | null => {
  const old = bgCanvas.value
  if (!old?.parentElement) return null
  const fresh = document.createElement('canvas')
  fresh.className = old.className
  fresh.setAttribute('aria-hidden', 'true')
  old.replaceWith(fresh)
  bgCanvas.value = fresh
  return fresh
}

const resumeBackground = () => {
  if (!bgCanvas.value) return
  if (bgHandle?.isLost()) {
    // 真丢了上下文（例如双显卡切换）：允许一次重建，之后只保留 CSS 渐变兜底
    disposeBackground()
    if (backgroundRecoveryUsed) return
    backgroundRecoveryUsed = true
    if (!replaceBackgroundCanvas()) return
  }
  if (!bgHandle) startBackground()
  if (!bgHandle) return
  if (bgHandle.isLost()) return
  bgCanvas.value.style.visibility = 'visible'
  bgHandle.setRunning(true)
}

const disposeBackground = () => {
  bgHandle?.dispose()
  bgHandle = null
}

const syncBackgroundForRoute = (path: string) => {
  if (isHeavy3DRoute(path)) suspendBackground()
  else {
    startBackground()
    resumeBackground()
  }
}

// 导航高亮：按路径前缀归并到五个入口。
// 旧地址（/model-library、/ai-playground 等）重定向后路径已变成新地址，
// 因此这里只需认新路径，高亮不会丢。
const navKeyForPath = (path: string): string => {
  if (path === '/resource-center' || path.startsWith('/resource-center/')) return 'resource-center'
  if (path === '/ai-lab' || path.startsWith('/ai-lab/')) return 'ai-lab'
  if (path === '/scene-editor' || path.startsWith('/scene-editor/')) return 'scene-editor'
  if (path === '/simulation-lab' || path.startsWith('/simulation-lab/')) return 'simulation-lab'
  return 'overview'
}

// 设置导航激活状态
const setActiveNav = (key: string) => {
  activeNavKey.value = key
}

// 移动端侧边栏切换
const toggleSidebar = () => {
  sidebarShow.value = !sidebarShow.value
}

// 点击侧边栏外部区域关闭侧边栏
const handleOutsideClick = (event: MouseEvent) => {
  // 确保在移动端且侧边栏可见
  if (isMobile.value && sidebarShow.value) {
    // 使用更健壮的方式获取元素
    const sidebar = document.querySelector('.shell.show') || document.querySelector('.shell')
    const menuBtn = document.querySelector('.mobile-menu-btn')

    // 检查元素是否存在
    if (sidebar && menuBtn) {
      const target = event.target as HTMLElement

      // 检查点击目标是否不是侧边栏及其子元素，也不是菜单按钮
      if (!sidebar.contains(target) && !menuBtn.contains(target)) {
        // 防止点击事件被其他元素阻止
        event.stopPropagation()
        sidebarShow.value = false
      }
    }
  }
}

// 监听路由变化，确保路由跳转后样式正确且侧边栏关闭
watch(
  () => $route.path, // 监听路由路径变化
  (newPath) => {
    // 根据新路由路径设置激活状态（子路由 / 旧地址重定向后都归到同一个入口）
    activeNavKey.value = navKeyForPath(newPath)

    // 路由跳转后关闭侧边栏
    if (sidebarShow.value) {
      sidebarShow.value = false
    }

    // 3D 主页面与装饰背景不能同时占高性能/低功耗两个上下文
    syncBackgroundForRoute(newPath)
  },
  { immediate: true }, // 组件初始化时立即执行一次（替代顶层执行）
)
// 初始化时判断一次，后续窗口变化时更新
onMounted(() => {
  checkIsMobile()
  window.addEventListener('resize', checkIsMobile)
  // 添加点击事件监听，用于关闭侧边栏
  document.addEventListener('click', handleOutsideClick)
  // 「几何空间」背景：函数曲面线框 + 立方体阵列（30fps 节流、隐藏暂停、reduced-motion 静帧）
  //
  // 背景是纯装饰：WebGL 不可用（硬件加速关闭、驱动异常）时它不能把整个应用
  // 的挂载流程带崩——否则路由页面的 onMounted 都不会执行，页面只剩加载态。
  // 3D 主页面（编辑器/实验室/AI 实验室）进入时暂停并隐藏背景，离开后恢复；上下文常驻，丢了只重建一次。
  syncBackgroundForRoute($route.path)

  // 物理引擎预热：等首屏画完、并且网络连续 3 秒没有请求结束，再下载 Rapier
  // （wasm 线上压缩后约 1.18 MB），不和用户正在看的内容抢带宽；进 3D 页面时引擎通常已就绪。
  // 画完之后最多等 6 秒兜底，省流量模式不预热。
  cancelRapierWarmup = scheduleRapierWarmup({
    load: () =>
      import('./composables/loadRapier')
        .then((m) => m.loadRapier())
        .catch(() => {}), // 预热失败不响应用户：真正进入页面时按需加载会重试
    saveData: (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData,
    watchFirstPaint: (painted) => {
      if (typeof PerformanceObserver === 'undefined') return null
      try {
        const observer = new PerformanceObserver((list) => {
          if (list.getEntries().length === 0) return
          observer.disconnect()
          painted()
        })
        observer.observe({ type: 'largest-contentful-paint', buffered: true })
        return () => observer.disconnect()
      } catch {
        return null
      }
    },
    // Resource Timing 在请求结束时才有条目（在途的请求页面里看不见），
    // 所以「网络安静」= 有一阵子没有请求结束
    watchRequests: (finished) => {
      if (typeof PerformanceObserver === 'undefined') return null
      try {
        const observer = new PerformanceObserver((list) => {
          if (list.getEntries().length > 0) finished()
        })
        observer.observe({ type: 'resource' })
        return () => observer.disconnect()
      } catch {
        return null
      }
    },
    whenIdle: (task) => {
      if (typeof globalThis.requestIdleCallback === 'function') {
        globalThis.requestIdleCallback(() => task(), { timeout: 1500 })
      } else {
        setTimeout(task, 0)
      }
    },
  })
})

// 组件卸载时移除监听，避免内存泄漏
onUnmounted(() => {
  cancelRapierWarmup?.()
  navExpandTimer = clearNavTimer(navExpandTimer)
  navCollapseTimer = clearNavTimer(navCollapseTimer)
  window.removeEventListener('resize', checkIsMobile)
  disposeBackground()
  // 移除点击事件监听
  document.removeEventListener('click', handleOutsideClick)
})
</script>

<style scoped>
/*
 * 背景：「缎面静场」（方案 A）——项目 ink 深灰系的多值缎面渐变
 * （顶部暖金微光 → 中部灰缎 → 底部沉底）+ 4% grain 防条带。
 * 纯 CSS 零 GPU，无 WebGL 依赖；reduced-motion 天然满足（全静态）。
 */
.app-background {
  position: fixed;
  inset: 0;
  z-index: 0;
  /* 缎面渐变（高可见度版）：对齐花瓣版底色的亮度级别——
     低亮度显示器上暗部会输出成黑，所以亮部直接给到 #4a4a55
     （花瓣版白灰波浪的亮度档）、底部也提到 #1a1a1f 不留死黑。
     金光 25%、范围 80% 高度。用户确认可见后再往回收口味。 */
  background:
    radial-gradient(
      1300px 620px at 50% 0%,
      rgba(255, 199, 0, 0.25) 0%,
      rgba(255, 199, 0, 0.08) 48%,
      transparent 80%
    ),
    radial-gradient(120% 90% at 50% 32%, #4a4a55 0%, #35353c 52%, #1a1a1f 100%);
  overflow: hidden;
}

/* 4% grain：防长渐变在 8bit 屏幕上的条带，加一层缎面质感。
   SVG data URI 零请求；soft-light 在近黑表面上双向调制，不压暗阴影层。 */
.app-background::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  opacity: 0.04;
  mix-blend-mode: soft-light;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}

/* 几何空间的 WebGL 层：透明底（让缎面渐变透出），线框元素由 shader 内上色 */
.bg-webgl {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
</style>
