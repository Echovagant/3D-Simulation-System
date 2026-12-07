// src/composables/useScene.ts
import { onMounted, watch } from 'vue'
import * as THREE from 'three'
import { SCENE_PRESENTATION } from '@/config/scenePresentation'
import type { SceneEnvironmentLightRig } from '@/utils/sceneEnvironmentApply'
import { useThree } from './useThree'

const GRID_NAME = 'ai-arena-grid'
const AMBIENT_LIGHT_NAME = 'ai-arena-ambient-light'
const HEMISPHERE_LIGHT_NAME = 'ai-arena-hemisphere-light'
const DIRECTIONAL_LIGHT_NAME = 'ai-arena-directional-light'
const FILL_LIGHT_NAME = 'ai-arena-fill-light'
const RIM_LIGHT_NAME = 'ai-arena-rim-light'

/**
 * 演武场的静态布景：网格 + 灯光。
 *
 * ⚠️ 场景本身由 `useThree` 单例持有，这里只往里放东西；
 * `addLights` / `addGrid` 都是**幂等**的（按名字查重），
 * 避免历史上"onMounted 里重复调用"造成的 2 个地面 + 4 个灯。
 *
 * ⚠️ 地面**不在这里**建：地面的外观与碰撞体必须是同一个物体，
 * 否则会出现"看起来的地板"和"实际的地板"两个东西——
 * 智能体会浮在看起来的地面上，或者陷进地板里。
 * 地面由物理引擎在 `useAI.initPhysics()` 里一并建出来。
 */
export function useScene() {
  const { scene, camera, renderer, initThree } = useThree()

  /** 环境光 + 三点布光（与编辑器/仿真同一套 SCENE_PRESENTATION 参数；幂等） */
  const addLights = (): void => {
    if (!scene.value) return
    const addOrUpdate = (name: string, create: () => THREE.Light): void => {
      const existing = scene.value?.getObjectByName(name) as THREE.Light | undefined
      if (existing) {
        // 单例场景跨页面保留时，参数也要统一到当前口径，不是只认第一次创建的值
        const next = create()
        existing.color.copy(next.color)
        existing.intensity = next.intensity
        existing.position.copy(next.position)
        return
      }
      const light = create()
      light.name = name
      scene.value?.add(light)
    }

    addOrUpdate(
      AMBIENT_LIGHT_NAME,
      () => new THREE.AmbientLight(0xffffff, SCENE_PRESENTATION.ambientIntensity),
    )
    addOrUpdate(
      HEMISPHERE_LIGHT_NAME,
      () =>
        new THREE.HemisphereLight(
          SCENE_PRESENTATION.hemiSky,
          SCENE_PRESENTATION.hemiGround,
          SCENE_PRESENTATION.hemiIntensity,
        ),
    )
    addOrUpdate(DIRECTIONAL_LIGHT_NAME, () => {
      const sun = new THREE.DirectionalLight(
        SCENE_PRESENTATION.keyLight,
        SCENE_PRESENTATION.keyIntensity,
      )
      sun.position.set(12, 24, 12)
      sun.castShadow = true
      sun.shadow.mapSize.set(2048, 2048)
      sun.shadow.bias = -0.0004
      sun.shadow.normalBias = 0.02
      return sun
    })
    addOrUpdate(FILL_LIGHT_NAME, () => {
      const fill = new THREE.DirectionalLight(
        SCENE_PRESENTATION.fillLight,
        SCENE_PRESENTATION.fillIntensity,
      )
      fill.position.set(-16, 12, -14)
      return fill
    })
    addOrUpdate(RIM_LIGHT_NAME, () => {
      const rim = new THREE.DirectionalLight(
        SCENE_PRESENTATION.rimLight,
        SCENE_PRESENTATION.rimIntensity,
      )
      rim.position.set(-6, 20, -26)
      return rim
    })
  }

  /** 网格辅助线（幂等）——贴在地面顶面之上 1 厘米 */
  const addGrid = (): void => {
    if (!scene.value) return
    if (!scene.value.getObjectByName(GRID_NAME)) {
      // 网格不用智能体那道亮黄——画面里唯一的黄色像素应当是智能体本身
      const grid = new THREE.GridHelper(60, 60, 0x6f7c8c, 0x39414f)
      grid.name = GRID_NAME
      grid.position.y = 0.01
      scene.value.add(grid)
    }
  }

  /** 取当前场景的灯光引用：统一环境应用据此写入强度/颜色 */
  const getLightRig = (): SceneEnvironmentLightRig => ({
    ambient: (scene.value?.getObjectByName(AMBIENT_LIGHT_NAME) as
      | THREE.AmbientLight
      | undefined) ?? null,
    hemisphere: (scene.value?.getObjectByName(HEMISPHERE_LIGHT_NAME) as
      | THREE.HemisphereLight
      | undefined) ?? null,
    sun: (scene.value?.getObjectByName(DIRECTIONAL_LIGHT_NAME) as
      | THREE.DirectionalLight
      | undefined) ?? null,
    fill: (scene.value?.getObjectByName(FILL_LIGHT_NAME) as
      | THREE.DirectionalLight
      | undefined) ?? null,
    rim: (scene.value?.getObjectByName(RIM_LIGHT_NAME) as
      | THREE.DirectionalLight
      | undefined) ?? null,
  })

  /** 确保场景存在并把布景放进去（可重复调用） */
  const initScene = (): void => {
    initThree()
    addLights()
    addGrid()
  }

  // 渲染器就绪后按画布尺寸校正相机比例（保持画面不失真）
  watch(renderer, (current) => {
    if (!current || !camera.value) return
    const element = current.domElement
    const width = element.clientWidth || element.width || window.innerWidth
    const height = element.clientHeight || element.height || window.innerHeight
    camera.value.aspect = width / Math.max(height, 1)
    camera.value.updateProjectionMatrix()
  })

  onMounted(() => {
    initScene()
  })

  return {
    scene,
    initScene,
    addLights,
    addGrid,
    getLightRig,
  }
}
