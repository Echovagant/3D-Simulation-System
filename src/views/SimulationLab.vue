<template>
  <div
    class="simulation-lab"
    :data-init-stage="initLoading ? initStage : initError ? 'error' : 'ready'"
  >
    <!-- 初始化加载态：Rapier 是运行时加载的 WASM，加载与建世界期间盖全屏（对齐 SceneEditor 的 overlay 标准） -->
    <div v-if="initLoading" class="loading-overlay">
      <div class="loading-spinner"></div>
      <p>{{ initStage }}</p>
    </div>

    <!-- 初始化失败：给出错误信息与重试入口，不再静默黑屏 -->
    <div v-if="initError" class="error-overlay">
      <p class="error-message">{{ initError }}</p>
      <button type="button" class="retry-btn" @click="retryInit">重试</button>
    </div>

    <!-- 消息提示 -->
    <div v-if="message" class="message-toast">
      {{ message }}
    </div>

    <!-- 只读分享条：链接即演示 -->
    <div v-if="shareInfo" class="share-banner">
      <span class="share-text">
        只读分享 · {{ shareInfo.name }} —— 物理逐帧确定性，重放与首跑逐位一致
      </span>
      <button class="toolbar-btn share-btn" @click="replayShare" title="从零重建世界并重放">
        重放
      </button>
      <button class="toolbar-btn share-btn" @click="copyShareLink">复制链接</button>
    </div>

    <div class="simulation-container">
      <!-- 主视图区域 - 占据最大空间 -->
      <div class="main-content">
        <!-- 仿真控制工具栏：放在主视图区域顶部 -->
        <div class="simulation-toolbar">
          <div class="toolbar-group">
            <button
              class="toolbar-btn"
              @click="togglePlayPause"
              :title="isPlaying ? '暂停仿真' : '开始仿真'"
            >
              <i class="fas" :class="isPlaying ? 'fa-pause' : 'fa-play'"></i>
            </button>
            <button class="toolbar-btn" @click="stepSimulation" title="单步仿真">
              <i class="fas fa-step-forward"></i>
            </button>
            <button class="toolbar-btn" @click="resetSimulation" title="重置仿真">
              <i class="fas fa-redo"></i>
            </button>
            <button
              class="toolbar-btn"
              @click="deleteSelectedObject"
              :disabled="!selectedObject"
              title="删除选中物体"
            >
              <i class="fas fa-trash"></i>
            </button>
          </div>

          <div class="toolbar-group">
            <div class="speed-control">
              <label>仿真速度:</label>
              <input
                type="range"
                min="0.1"
                max="5"
                step="0.1"
                v-model.number="simulationSpeed"
                @change="setSimulationSpeed"
              />
              <span>{{ simulationSpeed }}x</span>
              <InfoTip
                label="关于仿真速度"
                text="速度调到 5× 会不稳吗？不会：物理步长恒为 1/60 秒，倍率只改每秒推进步数；单帧最多补 5 步，多余的积压会被丢弃。"
              />
            </div>
          </div>

          <div class="toolbar-group">
            <div class="speed-control">
              <label for="lab-world-size">场地:</label>
              <select
                id="lab-world-size"
                :value="worldSize"
                title="切换仿真场地大小（与场景编辑器同一档位）"
                @change="handleWorldSizeChange"
              >
                <option v-for="size in SCENE_WORLD_SIZES" :key="size" :value="size">
                  {{ size }} × {{ size }}
                </option>
              </select>
            </div>
          </div>

          <div class="toolbar-group">
            <button
              class="toolbar-btn character-roam-btn"
              :class="{ active: characterActive }"
              @click="toggleCharacterRoam"
              :title="
                characterActive
                  ? '退出角色漫游 (Esc)'
                  : '角色漫游：WASD 移动 / Shift 奔跑 / 空格跳跃'
              "
            >
              <i class="fas fa-robot"></i>
              <span class="btn-text">角色漫游</span>
            </button>
          </div>

          <!-- 点击施力：默认关闭，关闭时点击视口只做选中（原行为） -->
          <div class="toolbar-group impulse-group">
            <label class="impulse-toggle" title="开启后点击动态刚体，沿相机水平朝向施加冲量">
              <input type="checkbox" v-model="impulseEnabled" />
              <span>点击施力</span>
            </label>
            <div class="speed-control">
              <label for="lab-impulse-strength">力度:</label>
              <select
                id="lab-impulse-strength"
                v-model="impulseStrength"
                :disabled="!impulseEnabled"
                title="轻 1 / 中 3 / 重 6 N·s"
              >
                <option value="light">轻 1 N·s</option>
                <option value="medium">中 3 N·s</option>
                <option value="heavy">重 6 N·s</option>
              </select>
            </div>
            <span class="impulse-count" title="本次页面内累计施加冲量的次数">
              已施加 {{ impulseCount }} 次
            </span>
            <InfoTip
              label="关于点击施力"
              text="开启后点击动态刚体，会沿相机当前的水平朝向施加冲量，垂直方向另有 0.5 的上抬；静态与运动学物体不受力。关闭开关即恢复原来的点击选中行为。"
            />
          </div>

          <div class="toolbar-group">
            <div class="preset-selector">
              <select
                v-model="selectedPreset"
                @change="loadPreset(selectedPreset)"
                title="选择预设场景"
              >
                <option value="">选择预设...</option>
                <option v-for="preset in presets" :key="preset.id" :value="preset.id">
                  {{ preset.name }}
                </option>
              </select>
              <span class="preset-desc">{{ presetDescription }}</span>
              <InfoTip
                label="关于预设场景"
                text="「钟摆」预设没有实现摆的约束——它和其它预设一样只是自由落体。"
              />
            </div>
            <div class="preset-selector">
              <select v-model="selectedSceneId" title="选择场景编辑器里保存过的场景">
                <option value="">选择已保存场景...</option>
                <option v-for="scene in savedScenes" :key="scene.id" :value="scene.id">
                  {{ scene.name }}（{{ scene.objectCount }} 个物体）
                </option>
              </select>
            </div>
            <button
              class="toolbar-btn"
              @click="loadSceneFromEditor"
              title="从场景编辑器加载场景"
              :disabled="savedScenes.length === 0"
            >
              <i class="fas fa-folder-open"></i>
            </button>
            <button class="toolbar-btn" @click="saveExperiment" title="保存实验配置">
              <i class="fas fa-save"></i>
            </button>

          </div>
        </div>

        <!-- 3D视口：核心内容区域 -->
        <div ref="viewportRef" class="viewport-container">
          <!-- 视口 HUD：物体数量与 FPS 只在这里显示（底部状态条不再重复这两项）。
               FPS 项与底部状态条共用 status-item 的「label+value」结构，<30 时标红 -->
          <div class="viewport-info">
            <span>物体数量: {{ objectCount }}</span>
            <span class="status-item">
              <span class="label">FPS:</span>
              <span class="value" :class="{ low: fps < 30 }">{{ fps }}</span>
            </span>
          </div>

          <!-- 角色漫游 HUD：操作提示与当前动作 -->
          <div v-if="characterActive" class="character-hud">
            <span class="character-hud-title">角色漫游</span>
            <span class="character-hud-keys">WASD 移动 · Shift 奔跑 · 空格跳跃 · Esc 退出</span>
            <span class="character-hud-state">动作：{{ characterActionLabel }}</span>
          </div>
        </div>

        <!-- 仿真状态信息面板：只放 HUD 没有的项 -->
        <div class="simulation-status-panel">
          <div class="status-item">
            <span class="label">仿真状态:</span>
            <span class="value" :class="{ running: isPlaying }">
              {{ isPlaying ? '运行中' : '已暂停' }}
            </span>
          </div>
          <div class="status-item">
            <span class="label">仿真时间:</span>
            <span class="value">{{ simulationTime.toFixed(2) }}s</span>
          </div>
        </div>
      </div>

      <!-- 实验参数面板：固定宽度侧边栏（选中物体信息置顶，两个重面板收进 tab 组） -->
      <div class="experiment-panel">
        <!-- 栏目头：原生 h3 换成统一的 PanelHeader -->
        <div class="lab-side-head">
          <PanelHeader title="实验参数" />
        </div>

        <!-- 实验说明卡：当前预设的实验目的、观察点与作业题（有 experiment 元数据的预设才显示） -->
        <section v-if="selectedExperiment" class="side-section experiment-card">
          <PanelHeader title="实验说明" />
          <p class="experiment-purpose">{{ selectedExperiment.purpose }}</p>
          <ul class="experiment-observations">
            <li v-for="(item, i) in selectedExperiment.observations" :key="i">{{ item }}</li>
          </ul>
          <ul v-if="selectedExperiment.assignments?.length" class="experiment-assignments">
            <li v-for="(item, i) in selectedExperiment.assignments" :key="i">{{ item }}</li>
          </ul>
        </section>

        <!-- 场景环境：折叠时用一行摘要显示当前时段/天气，展开后可切换 -->
        <section class="side-section lab-env-section">
          <button
            type="button"
            class="lab-env-head"
            :aria-expanded="labEnvExpanded"
            title="切换仿真场景的时段与天气"
            @click="labEnvExpanded = !labEnvExpanded"
          >
            <span class="lab-env-title">场景环境</span>
            <span class="lab-env-summary">{{ labEnvSummary }}</span>
            <span class="lab-env-chevron" aria-hidden="true">
              {{ labEnvExpanded ? '▾' : '▸' }}
            </span>
          </button>

          <div v-show="labEnvExpanded" class="lab-env-body">
            <div class="lab-env-group-label">时段</div>
            <div class="lab-env-row">
              <button
                v-for="item in SCENE_TIME_PRESETS"
                :key="item.id"
                type="button"
                class="lab-env-btn lab-env-time"
                :class="{ active: labEnvironmentView.timeOfDay === item.id }"
                :title="item.description"
                @click="applyLabTime(item.id)"
              >
                {{ item.name }}
              </button>
            </div>

            <div class="lab-env-group-label">天气</div>
            <div class="lab-env-row">
              <button
                v-for="item in SCENE_WEATHER_PRESETS"
                :key="item.id"
                type="button"
                class="lab-env-btn lab-env-weather"
                :class="{ active: labEnvironmentView.weather === item.id }"
                :title="item.description"
                @click="applyLabWeather(item.id)"
              >
                {{ item.name }}
              </button>
            </div>

            <p class="lab-env-hint">
              与场景编辑器同一套时段/天气；切换后天空、太阳、雾与地面立即生效。
            </p>

            <label class="lab-env-grid" title="显示/隐藏地面网格">
              <input v-model="gridVisible" type="checkbox" />
              显示网格
            </label>
          </div>
        </section>

        <!-- 选中物体信息：上移到右栏第一位 -->
        <section class="side-section">
          <PanelHeader title="选中物体信息" />
          <EmptyState
            v-if="!selectedObject"
            icon="fa-solid fa-arrow-pointer"
            title="未选中物体"
            description="点击视口中的物体查看它的状态"
          />
          <div v-else class="selected-object-info">
            <div class="object-property">
              <span>名称:</span>
              <span>{{ selectedObject.name || '未命名' }}</span>
            </div>
            <div class="object-property">
              <span>位置:</span>
              <span
                >({{ selectedObject.position?.x?.toFixed(2) }},
                {{ selectedObject.position?.y?.toFixed(2) }},
                {{ selectedObject.position?.z?.toFixed(2) }})</span
              >
            </div>
            <div class="object-property">
              <span>旋转:</span>
              <span
                >({{ selectedObject.rotation?.x?.toFixed(2) }},
                {{ selectedObject.rotation?.y?.toFixed(2) }},
                {{ selectedObject.rotation?.z?.toFixed(2) }})</span
              >
            </div>

            <!-- 逐物体物理：编辑器不再提供这些入口，刚体参数统一在实验室编辑 -->
            <div class="object-physics">
              <div class="object-physics-title">逐物体物理</div>
              <div class="parameter-item">
                <label for="lab-obj-type">刚体:</label>
                <select
                  id="lab-obj-type"
                  :value="selectedPhysicsType"
                  @change="onSelectedPhysicsTypeChange"
                >
                  <option value="dynamic">动态</option>
                  <option value="static">静态</option>
                  <option value="kinematic">运动学</option>
                </select>
              </div>
              <div class="parameter-item">
                <label for="lab-obj-mass">质量:</label>
                <input
                  id="lab-obj-mass"
                  type="number"
                  min="0.01"
                  step="0.1"
                  :value="selectedPhysicsMass"
                  @change="onSelectedMassChange"
                />
              </div>
              <div class="parameter-item">
                <label for="lab-obj-friction">摩擦:</label>
                <input
                  id="lab-obj-friction"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  :value="selectedPhysicsFriction"
                  @change="onSelectedFrictionChange"
                />
                <span class="object-physics-value">
                  {{ selectedPhysicsFriction.toFixed(2) }}
                </span>
              </div>
              <div class="parameter-item">
                <label for="lab-obj-restitution">弹性:</label>
                <input
                  id="lab-obj-restitution"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  :value="selectedPhysicsRestitution"
                  @change="onSelectedRestitutionChange"
                />
                <span class="object-physics-value">
                  {{ selectedPhysicsRestitution.toFixed(2) }}
                </span>
              </div>
              <p class="object-physics-hint">
                只作用于当前选中物体；下方「环境设置」里的摩擦/弹性是全局批量覆盖。
              </p>
            </div>
          </div>
        </section>

        <!-- 环境参数设置 -->
        <section class="side-section">
          <PanelHeader title="环境设置">
            <!-- 「全局批量生效」从 InfoTip 升级为内联警示标签：小字 --accent-2，悬停看完整语义 -->
            <span
              class="param-global-warning"
              title="摩擦力与弹性系数是全局批量生效的：改动会同时作用于场景里的每一个物体，并盖掉逐物体设的值；只想调某一个，点选物体后在「选中物体信息 → 逐物体物理」里改。"
            >
              全局批量生效
            </span>
          </PanelHeader>
          <div class="parameter-item">
            <label for="lab-gravity">重力:</label>
            <input
              id="lab-gravity"
              type="range"
              min="-30"
              max="0"
              step="0.1"
              v-model.number="gravity"
              @change="updateGravity"
            />
            <input
              type="number"
              v-model="gravity"
              step="0.1"
              aria-label="重力数值"
              @change="updateGravity"
            />
          </div>
          <div class="parameter-item">
            <label for="lab-friction">摩擦力:</label>
            <input
              id="lab-friction"
              type="range"
              min="0"
              max="1"
              step="0.05"
              v-model.number="friction"
              @change="updateFriction"
            />
            <input
              type="number"
              v-model="friction"
              step="0.01"
              min="0"
              max="1"
              aria-label="摩擦力数值"
              @change="updateFriction"
            />
          </div>
          <div class="parameter-item">
            <label for="lab-restitution">弹性系数:</label>
            <input
              id="lab-restitution"
              type="range"
              min="0"
              max="1"
              step="0.05"
              v-model.number="restitution"
              @change="updateRestitution"
            />
            <input
              type="number"
              v-model="restitution"
              step="0.01"
              min="0"
              max="1"
              aria-label="弹性系数数值"
              @change="updateRestitution"
            />
          </div>
        </section>

        <!-- 数据记录设置 -->
        <section class="side-section">
          <PanelHeader title="数据记录" />
          <div class="parameter-item">
            <label> <input type="checkbox" v-model="recordData" /> 记录仿真数据 </label>
          </div>
          <div class="parameter-item" v-if="recordData">
            <label>采样间隔:</label>
            <input type="number" v-model="samplingInterval" min="0.01" step="0.01" />s
          </div>
          <div class="parameter-item" v-if="recordedData.length > 0">
            <label>已记录:</label>
            <span>{{ recordedData.length }} 帧</span>
          </div>
          <div class="parameter-item" v-if="recordedData.length > 0">
            <button class="export-btn" @click="exportData">导出数据</button>
          </div>
          <div class="parameter-item">
            <button class="record-btn" title="记录本次运行" @click="recordCurrentRun">
              记录本次运行
            </button>
          </div>
        </section>

        <!-- 重面板收进 tab 组：本地 ref 三选一，v-show 保挂载（后端探测的轮询与状态不丢） -->
        <section class="side-section">
          <div class="side-tabs" role="tablist" aria-label="后端面板">
            <button
              type="button"
              class="side-tab"
              :class="{ active: backendTab === 'batch' }"
              role="tab"
              :aria-selected="backendTab === 'batch'"
              @click="backendTab = 'batch'"
            >
              批量仿真
            </button>
            <button
              type="button"
              class="side-tab"
              :class="{ active: backendTab === 'render' }"
              role="tab"
              :aria-selected="backendTab === 'render'"
              @click="backendTab = 'render'"
            >
              服务端渲染
            </button>
            <button
              type="button"
              class="side-tab"
              :class="{ active: backendTab === 'history' }"
              role="tab"
              :aria-selected="backendTab === 'history'"
              @click="backendTab = 'history'"
            >
              运行记录
            </button>
          </div>
          <!-- 批量仿真面板：后端缺席时安静降级，不影响本页的实时仿真 -->
          <SimulationBatchPanel v-show="backendTab === 'batch'" />
          <!-- 服务端渲染面板：后端缺席时同样安静降级 -->
          <RenderPanel v-show="backendTab === 'render'" />
          <!-- 运行记录面板：本地 localStorage，不依赖后端 -->
          <ExperimentHistoryPanel v-show="backendTab === 'history'" @replay="replayRun" />
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, computed, onUnmounted, watch } from 'vue'
import * as THREE from 'three'
import { Vector3, Object3D, Scene } from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import InfoTip from '@/components/common/InfoTip.vue'
import PanelHeader from '@/components/common/PanelHeader.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import SimulationBatchPanel from '@/components/simulations/SimulationBatchPanel.vue'
import RenderPanel from '@/components/simulations/RenderPanel.vue'
import ExperimentHistoryPanel from '@/components/simulations/ExperimentHistoryPanel.vue'
import { usePhysics } from '@/composables/usePhysics'
import { useCharacterController } from '@/composables/useCharacterController'
import { simulationConfig } from '@/config/simulation'
import { RENDER_POWER_PREFERENCE } from '@/config/rendering'
import { labFraming } from '@/config/sceneFraming'
import { enhanceViewport, type ViewportEnhancement } from '@/utils/viewportEnhancement'
import { createGroundMaterial, type GroundMaterialSet } from '@/utils/groundMaterial'


import { loadGlbModel, loadGlbModelWithAnimations } from '@/utils/glbLoader'

import { SCENE_WORLD_SIZES, normalizeWorldSize, type SceneWorldSize } from '@/config/sceneEditor'
import { applyCinematicRenderer, createGrid } from '@/config/scenePresentation'
import { createFixedStepAccumulator } from '@/utils/fixedStepAccumulator'
import { afterNextPaint } from '@/utils/afterNextPaint'
import { WEDGE_VERTICES, createWedgeGeometry } from '@/utils/primitiveFactory'
import type { SceneEnvironmentLightRig } from '@/utils/sceneEnvironmentApply'
import { applyEnvironmentToViewport } from '@/utils/sceneEnvironmentRuntime'
import {
  DEFAULT_SCENE_ENVIRONMENT,
  SCENE_TIME_PRESETS,
  SCENE_WEATHER_PRESETS,
  getTimeWeatherValues,
  resolveEnvironment,
} from '@/utils/sceneEnvironment'
import { normalizeSceneDocument } from '@/utils/sceneDocument'
import {
  applyClickImpulse,
  computeClickImpulse,
  getImpulseMagnitude,
  type ImpulseStrength,
} from '@/utils/objectImpulse'
import type { SceneDocument, SceneDocumentObject, SceneEnvironment, SceneIndexEntry } from '@/types'

// 引入状态管理
import { useSceneEditorStore } from '@/stores/sceneEditorStore'
import { useSimulationStore } from '@/stores/simulationStore'
import { useModelStore } from '@/stores/modelStore'
import { useExperimentRunStore, type ExperimentRun } from '@/stores/experimentRunStore'
import { useRoute } from 'vue-router'
import { reportError } from '@/services/api/telemetry'
import { getScene } from '@/services/api/scenes'

// 接收路由参数
const props = defineProps<{
  presetId?: string
  sceneId?: string
}>()

const route = useRoute()

const sceneEditorStore = useSceneEditorStore()
const simulationStore = useSimulationStore()
const modelStore = useModelStore()
const experimentRunStore = useExperimentRunStore()

// Three.js 核心对象
let scene: THREE.Scene
let camera: THREE.PerspectiveCamera
let renderer: THREE.WebGLRenderer
let animationId: number | null = null
/** 暂停时是否需要重画：相机交互、resize、场景修改都会置位 */
let needsRender = true
/** 环境反射 + SMAA + 质量档位的统一入口 */
let enhancement: ViewportEnhancement | null = null
let orbitControls: OrbitControls | null = null
let raycaster: THREE.Raycaster
let mouse: THREE.Vector2

// DOM 引用
const viewportRef = ref<HTMLDivElement | null>(null)

// 状态
const isPlaying = ref(false)
const simulationSpeed = ref(1.0)
const simulationTime = ref(0)
const gravity = ref(-9.8)
const friction = ref(0.1)
const restitution = ref(0.5)
const recordData = ref(false)
const samplingInterval = ref(0.1)
const message = ref('')
const messageTimeout = ref<number | null>(null)
const selectedObject = ref<Object3D | null>(null)
const fps = ref(0)

/** 选中物体的逐物体物理参数（只在实验室可编辑） */
const selectedPhysicsType = ref<'dynamic' | 'static' | 'kinematic'>('dynamic')
const selectedPhysicsMass = ref(1)
const selectedPhysicsFriction = ref(0.5)
const selectedPhysicsRestitution = ref(0.2)

/**
 * 实验室场地边长。
 *
 * 与场景编辑器共用 20 / 40 / 60 三档：从编辑器送来的场景会按文档里的
 * worldSize 切换；普通进入实验室时保持 20（既有演示的默认口径）。
 */
const worldSize = ref<SceneWorldSize>(20)
let gridHelper: THREE.Object3D | null = null

/** 默认演示里的角色动画（robot.glb 的 idle/walk...） */
const characterMixers: THREE.AnimationMixer[] = []

/** 环境灯光引用：与编辑器共用同一套应用逻辑 */
const labLights: SceneEnvironmentLightRig = {
  ambient: null,
  hemisphere: null,
  sun: null,
  fill: null,
  rim: null,
}

/** 当前生效的环境（默认值、编辑器文档带来的环境，或实验室里改的时段/天气） */
const labEnvironment = ref<SceneEnvironment>({ ...DEFAULT_SCENE_ENVIRONMENT })
/** 环境区默认折叠：右栏已经很长，先把「当前时段/天气」用一行摘要露出来 */
const labEnvExpanded = ref(false)

/** 给模板与摘要用的补齐值 */
const labEnvironmentView = computed(() => resolveEnvironment(labEnvironment.value))

/**
 * 「点击施力」：默认关闭，关闭时点击视口只做选中（原行为）。
 *
 * 开启后点击动态刚体，沿相机水平朝前方向施加冲量；力度三档对应
 * 水平冲量 1 / 3 / 6 N·s（垂直另加 0.5 上抬，见 utils/objectImpulse）。
 */
const impulseEnabled = ref(false)
const impulseStrength = ref<ImpulseStrength>('medium')
const impulseCount = ref(0)

/**
 * 物理初始化的 loading / 失败态。
 * Rapier 是运行时加载的 WASM：离线或 CDN 抖动会让初始化失败——
 * 之前这段没有加载态也没有 try/catch，失败时页面只会静默黑屏。
 */
const initLoading = ref(true)
const initError = ref('')
/** 初始化阶段文案：卡住时用户能看到「卡在哪一步」 */
const initStage = ref('初始化 3D 视图…')

/** 右栏重面板 tab：「批量仿真 | 服务端渲染 | 运行记录」三选一；v-show 保挂载，后端探测与轮询状态不丢 */
const backendTab = ref<'batch' | 'render' | 'history'>('batch')

/**
 * FPS 统计窗口。
 *
 * 用固定帧数的窗口求平均：单帧耗时的倒数在快帧时会飙到 1000+，界面上的 FPS
 * 完全不可信。窗口没攒满之前不更新显示值。
 */
const FPS_WINDOW_FRAMES = 30
let fpsWindowStart = 0
let fpsWindowFrames = 0

/**
 * 选中高亮走物体自己材质的 emissive 通道。
 *
 * ⚠️ 材质不能共享：共用一份材质时改 emissive，会让所有同材质物体一起变黄
 * （约定见 useSceneEditor.ts）。也不为每次选中新建材质——那份材质没人释放，
 * 反复点选会一直漏显存。
 */
const HIGHLIGHT_COLOR = 0xffff00

/**
 * 面板的摩擦力/弹性系数是否已经覆盖了物体自身的设置。
 *
 * 只有用户真的动过这两个输入框、或恢复了已保存的配置时才覆盖——面板的默认值
 * 不该一进页面就把预设里逐个物体的参数抹掉。覆盖一旦生效，物理世界重建后
 * 必须重新下发，否则加载预设时会被物体的默认值盖回去。
 */
let frictionOverride: number | null = null
let restitutionOverride: number | null = null

// 数据记录
const recordedData = ref<
  Array<{
    time: number
    objects: Array<{ name: string; position: { x: number; y: number; z: number } }>
  }>
>([])
const lastSampleTime = ref(0)
const selectedPreset = ref('')
/** 网格开关（默认关闭，需要时再开） */
const gridVisible = ref(false)

// 物理世界
const {
  world,
  initPhysics,
  stepPhysics,
  updatePhysicsParameters,
  removeRigidBody,
  ready,
  getRapierModule,
} = usePhysics()

/**
 * 角色漫游控制器：WASD/Shift/空格 控制一个第三人称角色，射线接地 + 胶囊足迹，
 * 与物理步进解耦（暂停仿真也能走动）。详见 useCharacterController。
 */
const characterController = useCharacterController({
  getScene: () => scene,
  getCamera: () => camera,
  getDomElement: () => viewportRef.value,
  getWorldSize: () => worldSize.value,
})
const characterActive = characterController.active
const characterAction = characterController.action
const CHARACTER_ACTION_LABEL: Record<string, string> = {
  idle: '待机',
  walk: '行走',
  run: '奔跑',
  jump: '跳跃',
  fall: '下落',
}
const characterActionLabel = computed(() => CHARACTER_ACTION_LABEL[characterAction.value] ?? '待机')

const toggleCharacterRoam = async (): Promise<void> => {
  await characterController.toggle()
  needsRender = true
}

// 进入角色漫游时让出轨道控制器，退出时归还
watch(characterActive, (on) => {
  if (orbitControls) orbitControls.enabled = !on
  needsRender = true
})

/**
 * 固定步长累加器：与场景编辑器共用同一套步长定义。
 *
 * 之前的写法是「每渲染帧推进一步 0.016 秒」——仿真速度因此绑定在显示刷新率上
 * （60Hz 屏 1×，30Hz 屏 0.5×）。现在真实时间先进累加器，再按固定步长切成物理步，
 * 仿真速度与刷新率无关。
 */
const fixedTimeStep = simulationConfig.physics.fixedTimeStep
const physicsAccumulator = createFixedStepAccumulator(
  fixedTimeStep,
  simulationConfig.physics.maxSubSteps,
  simulationConfig.physics.maxFrameDelta,
)
let lastPhysicsTimestamp = 0

// 计算属性
/**
 * 场景里的物体数量。
 *
 * ⚠️ `scene` 是普通变量（不是响应式），computed 一旦算完就不会再算——
 * 所以这里显式依赖一个版本号：场景里的物体增删之后把版本号 +1，
 * 统计才会跟着更新（以前这个数字恒为 0）。
 */
const sceneRevision = ref(0)

const objectCount = computed(() => {
  void sceneRevision.value
  let count = 0
  scene?.traverse((child) => {
    if (child.userData?.isPhysicsObject) {
      count++
    }
  })
  return count
})

// 预设来源：simulationStore 是**唯一**的预设目录（@/data/simulationPresets）。
// 以前这里内联了另一套 id 不同的预设，深链接与预设目录因此永远对不上。
const presets = computed(() => simulationStore.simulationPresets)

/**
 * 预设下拉旁的一句话描述：直接取预设目录里的 description 字段；
 * 未选择预设时说明当前跑的是演示场景。
 */
const presetDescription = computed(() => {
  const preset = presets.value.find((entry) => entry.id === selectedPreset.value)
  if (!preset) return '未选择预设，当前是演示场景'
  return preset.description
})

// 实验说明卡：选中预设的实验目的、观察点与作业题（预设目录的 experiment 元数据）
const selectedExperiment = computed(() => {
  const preset = presets.value.find((entry) => entry.id === selectedPreset.value)
  return preset?.experiment ?? null
})

// 场景编辑器里保存过的场景（供「从编辑器加载」使用）
const savedScenes = ref<SceneIndexEntry[]>([])
const selectedSceneId = ref('')

// 刷新「已保存场景」列表
const refreshSavedScenes = () => {
  savedScenes.value = sceneEditorStore.listScenes()
  if (!savedScenes.value.some((scene) => scene.id === selectedSceneId.value)) {
    selectedSceneId.value = savedScenes.value[0]?.id ?? ''
  }
}

// 初始化 Three.js
const initThree = () => {
  if (!viewportRef.value) {
    throw new Error('3D 视口尚未挂载')
  }

  // 创建场景
  scene = new Scene()
  scene.background = new THREE.Color(0x1a1a1a)

  // 创建相机
  // ⚠️ 位置、视野角、目标点都从 labFraming 取——相机 lookAt 的点和
  // 轨道控制器 target 的点**必须是同一个**，两者都取自同一份配置就不会再对不上。
  camera = new THREE.PerspectiveCamera(
    labFraming.fov,
    viewportRef.value.clientWidth / viewportRef.value.clientHeight,
    0.1,
    1000,
  )
  camera.position.set(labFraming.position.x, labFraming.position.y, labFraming.position.z)
  camera.lookAt(labFraming.target.x, labFraming.target.y, labFraming.target.z)

  // 创建渲染器
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    // 双显卡笔记本上不让浏览器默认挑核显（见 src/config/rendering.ts）
    powerPreference: RENDER_POWER_PREFERENCE,
  })
  renderer.setSize(viewportRef.value.clientWidth, viewportRef.value.clientHeight, false)
  // 高 DPI 上限 2：4K/Retina 上按 3x 渲染会让填充率翻倍，仿真帧率直接掉档；
  // 2x 已经是肉眼难辨的清晰度，和编辑器/模型预览保持同一口径。
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  // 与编辑器/渲染页同一套色彩管线：ACES + sRGB + 柔和阴影
  applyCinematicRenderer(renderer)
  renderer.shadowMap.enabled = true
  viewportRef.value.appendChild(renderer.domElement)

  // 初始化 Raycaster 和鼠标向量
  raycaster = new THREE.Raycaster()
  mouse = new THREE.Vector2()

  // 添加轨道控制器
  orbitControls = new OrbitControls(camera, renderer.domElement)
  orbitControls.enableDamping = true
  orbitControls.dampingFactor = 0.05
  // 轨道控制器的目标点：与相机的 lookAt 取**同一个** labFraming.target。
  // ⚠️ 之前这里写的是 (0, 2, 0)，而相机 lookAt 的是 (0, 0, 0)：
  // 控制器第一次 update 就会把相机改瞄到 2 米高的原点上方，
  // 于是地面和物体整体被压到画面下半，上半屏空着——就是「场景偏下」的那一下。
  orbitControls.target.set(labFraming.target.x, labFraming.target.y, labFraming.target.z)

  // 添加光源：与编辑器同一套三点布光 + 半球光，环境才能原样承接
  labLights.ambient = new THREE.AmbientLight(0xffffff, 0.16)
  scene.add(labLights.ambient)

  labLights.hemisphere = new THREE.HemisphereLight(0xa9c8ff, 0x1d232b, 0.55)
  scene.add(labLights.hemisphere)

  labLights.sun = new THREE.DirectionalLight(0xfff1dc, 2.0)
  labLights.sun.castShadow = true
  labLights.sun.shadow.mapSize.width = 2048
  labLights.sun.shadow.mapSize.height = 2048
  labLights.sun.shadow.bias = -0.0004
  labLights.sun.shadow.normalBias = 0.02
  labLights.sun.position.set(12, 24, 12)
  scene.add(labLights.sun)
  scene.add(labLights.sun.target)

  labLights.fill = new THREE.DirectionalLight(0x8fb4ff, 0.65)
  labLights.fill.position.set(-16, 12, -14)
  scene.add(labLights.fill)

  labLights.rim = new THREE.DirectionalLight(0x9fc6ff, 0.7)
  labLights.rim.position.set(-6, 20, -26)
  scene.add(labLights.rim)

  // 网格与编辑器同一份口径：主/次网格线颜色一致，场地尺寸跟着 worldSize 走
  gridHelper = createGrid(worldSize.value)
  scene.add(gridHelper)

  // 默认环境先落一次；物理地面建好后会再应用一次（地面颜色也归环境管）
  labEnvironment.value = { ...DEFAULT_SCENE_ENVIRONMENT }
  applyLabEnvironment(labEnvironment.value)
}

/** 把环境落到实验室场景（与编辑器共用同一份实现） */
const applyLabEnvironment = (raw: SceneEnvironment | null | undefined) => {
  if (!scene) return
  applyEnvironmentToViewport(scene, labLights, raw, {
    worldSize: worldSize.value,
    ground: scene.getObjectByName('Ground'),
    enhancement,
  })
  // 暂停时渲染循环会跳过重画；环境切换必须显式请求一帧，否则界面仍是旧天气
  needsRender = true
}

/** 物理地面与编辑器同尺寸：地面边长 = worldSize */
let labGroundMaterialSet: GroundMaterialSet = createGroundMaterial(worldSize.value)
let labGroundMaterialSize = worldSize.value
const labGroundOptions = () => {
  if (labGroundMaterialSize !== worldSize.value) {
    labGroundMaterialSet.textures.forEach((texture) => texture.dispose())
    labGroundMaterialSet.material.dispose()
    labGroundMaterialSet = createGroundMaterial(worldSize.value)
    labGroundMaterialSize = worldSize.value
  }
  return {
    ground: {
      halfExtents: { x: worldSize.value / 2, y: 0.5, z: worldSize.value / 2 },
      color: 0x2c3e50,
      opacity: 0.8,
      material: labGroundMaterialSet.material,
    },
  }
}

/** 重建网格：场地切换时网格必须与地面同尺寸 */
const rebuildLabGrid = (size = worldSize.value) => {
  if (!scene) return
  if (gridHelper) {
    scene.remove(gridHelper)
    const mesh = gridHelper as THREE.Mesh
    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    materials.forEach((material) => material?.dispose())
    gridHelper = null
  }
  gridHelper = createGrid(size)
  scene.add(gridHelper)
  // 网格对象已重建：同步给视口增强层，否则开关仍作用在旧对象上
  enhancement?.setGrid(gridHelper)
}

/** 按场地边长取景：20 用既有 labFraming，40/60 等比后退 */
const fitCameraToWorld = (size: number) => {
  if (!camera || !orbitControls) return
  const scale = size / 20
  camera.position.set(
    labFraming.position.x,
    labFraming.position.y * scale,
    labFraming.position.z * scale,
  )
  camera.fov = labFraming.fov
  camera.updateProjectionMatrix()
  orbitControls.target.set(labFraming.target.x, labFraming.target.y, labFraming.target.z)
  orbitControls.update()
}

/** 应用场景文档里的镜头；没有镜头时返回 false，由调用方按场地取景 */
const applyDocumentCamera = (cameraSpec: SceneDocument['camera']): boolean => {
  if (!cameraSpec || !camera || !orbitControls) return false
  camera.position.set(cameraSpec.position.x, cameraSpec.position.y, cameraSpec.position.z)
  camera.fov = cameraSpec.fov ?? labFraming.fov
  camera.updateProjectionMatrix()
  orbitControls.target.set(cameraSpec.target.x, cameraSpec.target.y, cameraSpec.target.z)
  orbitControls.update()
  return true
}

/** 切换场地：重建网格 + 物理地面 + 环境地面色，并按新场地取景 */
const setLabWorldSize = async (size: SceneWorldSize, options: { refit?: boolean } = {}) => {
  worldSize.value = size
  rebuildLabGrid(size)
  if (scene) {
    await initPhysics(scene, labGroundOptions())
    alignBodiesToMeshes()
    applyPhysicsParameters()
    applyLabEnvironment(labEnvironment.value)
  }
  if (options.refit !== false) fitCameraToWorld(size)
}

const handleWorldSizeChange = async (event: Event) => {
  const size = normalizeWorldSize(Number((event.target as HTMLSelectElement).value))
  if (size === worldSize.value) return
  displayMessage(`正在切换场地到 ${size} × ${size}…`)
  await setLabWorldSize(size)
  displayMessage(`场地已切换为 ${size} × ${size}`)
}

/** 交接成功后自动开跑：用户点「送到实验室」就是来看仿真的，不该再点一次播放 */
const startPlayback = () => {
  isPlaying.value = true
  lastPhysicsTimestamp = 0
  physicsAccumulator.reset()
  simulationTime.value = 0
}

/** 环境摘要：折叠时也能一眼看到当前时段/天气 */
const labEnvSummary = computed(() => {
  const time =
    SCENE_TIME_PRESETS.find((item) => item.id === labEnvironmentView.value.timeOfDay)?.name ?? ''
  const weather =
    SCENE_WEATHER_PRESETS.find((item) => item.id === labEnvironmentView.value.weather)?.name ?? ''
  return `${time} · ${weather}`
})

/**
 * 实验室侧的环境切换。
 *
 * 编辑器送来什么就承接什么；到实验室后也可以直接换时段/天气，
 * 天空、太阳、雾、地面与阴影立即重算，不需要回编辑器。
 */
const setLabTimeWeather = (
  timeOfDay: (typeof SCENE_TIME_PRESETS)[number]['id'],
  weather: (typeof SCENE_WEATHER_PRESETS)[number]['id'],
) => {
  labEnvironment.value = getTimeWeatherValues(timeOfDay, weather)
  applyLabEnvironment(labEnvironment.value)
  const timeName = SCENE_TIME_PRESETS.find((item) => item.id === timeOfDay)?.name ?? ''
  const weatherName = SCENE_WEATHER_PRESETS.find((item) => item.id === weather)?.name ?? ''
  displayMessage(`环境已切换：${timeName}/${weatherName}`)
}

const applyLabTime = (timeOfDay: (typeof SCENE_TIME_PRESETS)[number]['id']) => {
  setLabTimeWeather(timeOfDay, labEnvironmentView.value.weather)
}

const applyLabWeather = (weather: (typeof SCENE_WEATHER_PRESETS)[number]['id']) => {
  setLabTimeWeather(labEnvironmentView.value.timeOfDay, weather)
}

// 渲染循环
const render = () => {
  if (!renderer || !scene || !camera) return
  // 角色动画：默认演示里的机器人播放 idle；暂停仿真时也保持待机动画
  characterMixers.forEach((mixer) => mixer.update(1 / 60))

  // 页面在后台时暂停推进：既省 GPU，也避免回来时一次性补太多物理步
  if (document.hidden) {
    lastPhysicsTimestamp = 0
    animationId = requestAnimationFrame(render)
    return
  }

  // 更新轨道控制器；update() 返回「这一帧视角是否真的变了」。
  // 角色漫游模式下由 useCharacterController 接管相机，轨道控制器让位。
  const controlsChanged =
    !characterActive.value && orbitControls ? orbitControls.update() : false

  // 计算 FPS：固定帧数窗口的平均值（单帧耗时的倒数在快帧时会飙到 1000+）
  const now = performance.now()
  if (fpsWindowStart === 0) {
    fpsWindowStart = now
  } else {
    fpsWindowFrames++
    if (fpsWindowFrames >= FPS_WINDOW_FRAMES) {
      const elapsed = now - fpsWindowStart
      if (elapsed > 0) {
        fps.value = Math.round((1000 * fpsWindowFrames) / elapsed)
      }
      fpsWindowStart = now
      fpsWindowFrames = 0
    }
  }

  // 物理更新：固定步长 + 累加器（仿真速度与显示刷新率无关）
  const frameDelta = lastPhysicsTimestamp === 0 ? 0 : (now - lastPhysicsTimestamp) / 1000
  lastPhysicsTimestamp = now

  if (isPlaying.value && world.value) {
    physicsAccumulator.advance(frameDelta, simulationSpeed.value, () => {
      stepPhysics(fixedTimeStep)
      simulationTime.value += fixedTimeStep
    })

    // 数据记录
    if (recordData.value) {
      const currentTime = simulationTime.value
      if (currentTime - lastSampleTime.value >= samplingInterval.value) {
        const frameData = {
          time: currentTime,
          objects: [] as Array<{ name: string; position: { x: number; y: number; z: number } }>,
        }

        scene.traverse((child) => {
          if (child.userData?.isPhysicsObject) {
            frameData.objects.push({
              name: child.name || '未命名',
              position: { x: child.position.x, y: child.position.y, z: child.position.z },
            })
          }
        })

        recordedData.value.push(frameData)
        lastSampleTime.value = currentTime
      }
    }
  } else {
    // 没在跑物理：清掉积压，恢复时不会突然跳一大段
    physicsAccumulator.reset()
  }

  // 角色漫游：独立于仿真步进推进角色位移与跟随相机（暂停仿真也能走动）
  if (characterActive.value) {
    characterController.update(frameDelta)
  }

  // 渲染场景：播放中、视角刚变过、或场景被改过才重画；
  // 暂停且没有交互时不每帧空转渲染（省电，也不和后台任务抢 GPU）
  if (isPlaying.value || controlsChanged || needsRender || characterActive.value) {
    if (enhancement) enhancement.render()
    else renderer.render(scene, camera)
    needsRender = false
  }

  // 继续循环
  animationId = requestAnimationFrame(render)
}

// 创建物理物体
const createPhysicsObject = (objData: {
  type: string
  name: string
  position: { x: number; y: number; z: number }
  rotation?: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  physics: { type: string; mass: number; friction: number; restitution: number }
  color?: number
}) => {
  let geometry: THREE.BufferGeometry
  let material: THREE.Material

  switch (objData.type) {
    case 'box':
      geometry = new THREE.BoxGeometry(1, 1, 1)
      material = new THREE.MeshStandardMaterial({ color: objData.color || 0x3498db })
      break
    case 'sphere':
      geometry = new THREE.SphereGeometry(0.5, 32, 32)
      material = new THREE.MeshStandardMaterial({ color: objData.color || 0xe74c3c })
      break
    case 'cylinder':
      geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 32)
      material = new THREE.MeshStandardMaterial({ color: objData.color || 0x95a5a6 })
      break
    case 'ramp':
      // 楔形视觉：与编辑器/渲染页同一份 WEDGE 数据；共享顶点要逐面着色
      geometry = createWedgeGeometry()
      material = new THREE.MeshStandardMaterial({
        color: objData.color || 0x8d6e63,
        flatShading: true,
      })
      break
    default:
      geometry = new THREE.BoxGeometry(1, 1, 1)
      material = new THREE.MeshStandardMaterial({ color: 0x95a5a6 })
  }

  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = objData.name
  // 阴影管线既然开着，物体就要真的投影；地面在 usePhysics 里接收阴影
  mesh.castShadow = true
  mesh.position.set(objData.position.x, objData.position.y, objData.position.z)
  if (objData.rotation) {
    mesh.rotation.set(objData.rotation.x, objData.rotation.y, objData.rotation.z)
  }
  mesh.scale.set(objData.scale.x, objData.scale.y, objData.scale.z)
  const shape = objData.type === 'ramp' ? 'convex' : objData.type
  mesh.userData = {
    isPhysicsObject: true,
    physics: {
      ...objData.physics,
      shape,
      ...(objData.type === 'ramp' ? { convexPoints: WEDGE_VERTICES } : {}),
    },
  }

  scene.add(mesh)
  sceneRevision.value += 1
  needsRender = true
  return mesh
}

/**
 * 把刚体的位置与旋转对齐到 mesh。
 *
 * usePhysics 建刚体时：动态体会带上 mesh 的位置，但**固定体一律建在原点**，
 * 旋转则把欧拉角当成四元数写进去（w 恒为 1）——结果是静态物体的碰撞体
 * 停在原点、斜坡之类的旋转体朝向也是错的。
 *
 * 这里在 initPhysics 之后把刚体对齐回 mesh：位置取 mesh 的位置，
 * 旋转取 mesh 的四元数。只在「刚体重建」之后做一次，不会与物理同步打架。
 */
const alignBodiesToMeshes = () => {
  scene.traverse((child) => {
    const physics = child.userData?.physics
    const body = physics?.body
    if (!body) return

    const isStatic = physics.type === 'static' || physics.mass === 0
    if (isStatic) {
      body.setTranslation({ x: child.position.x, y: child.position.y, z: child.position.z }, true)
    }

    const q = child.quaternion
    body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true)
  })
}

/**
 * 切换选中高亮。
 *
 * 走物体自己材质的 emissive 通道，不换材质——换材质就得新建一份永不释放的
 * 材质，共享材质又会让同材质物体一起变黄。
 */
const setHighlight = (object: Object3D | null, highlighted: boolean) => {
  if (!object) return
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    const materials = Array.isArray(child.material) ? child.material : [child.material]
    materials.forEach((material) => {
      const emissive = (material as THREE.MeshStandardMaterial).emissive
      if (!emissive) return
      emissive.set(highlighted ? HIGHLIGHT_COLOR : 0x000000)
    })
  })
}

/**
 * 释放物体持有的 GPU 资源（几何体与材质）。
 *
 * 物体是逐个 new 出几何体与材质的，只从场景里摘掉不释放，反复加载预设/场景
 * 会把显存吃光。模型是单独 load 出来的实例，材质同样是各自独立的，释放安全。
 */
const disposeObjectResources = (object: Object3D) => {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return
    child.geometry?.dispose()
    const material = child.material
    if (Array.isArray(material)) {
      material.forEach((item) => item.dispose())
    } else {
      material?.dispose()
    }
  })
}

/** 清掉场景里现有的物理物体 */
const clearPhysicsObjects = () => {
  const objectsToRemove: Object3D[] = []
  scene.traverse((child) => {
    if (child.userData?.isPhysicsObject) {
      objectsToRemove.push(child)
    }
  })
  objectsToRemove.forEach((obj) => {
    scene.remove(obj)
    disposeObjectResources(obj)
  })
  sceneRevision.value += 1
}

/**
 * 对点击到的物体施加一次冲量。
 *
 * 方向取相机世界朝向的水平分量（纯函数负责归一化与零向量兜底），
 * 静态 / 运动学物体由 applyClickImpulse 拒绝，这里只负责提示与计数。
 */
const applyImpulseToObject = (object: THREE.Object3D) => {
  if (!camera) return

  const forward = camera.getWorldDirection(new THREE.Vector3())
  const impulse = computeClickImpulse(forward, impulseStrength.value)

  if (!applyClickImpulse(object, impulse)) {
    displayMessage('静态 / 运动学物体不能施加冲量')
    return
  }

  impulseCount.value += 1
  displayMessage(
    `已施加 ${getImpulseMagnitude(impulseStrength.value)} N·s（第 ${impulseCount.value} 次）`,
  )
}

// 处理鼠标点击事件，选择物体
const handleMouseClick = (event: MouseEvent) => {
  if (!renderer || !camera || !scene) return

  // 射线依赖相机与物体的世界矩阵：首帧渲染之前它们还是单位阵，此时点击会
  // 投出错误射线 / 命中错误位置。先强制刷新一次，保证「点哪选哪」不依赖渲染时序。
  camera.updateMatrixWorld()
  scene.updateMatrixWorld()

  // 计算鼠标在归一化设备坐标中的位置
  const rect = renderer.domElement.getBoundingClientRect()
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1

  // 更新 Raycaster
  raycaster.setFromCamera(mouse, camera)

  // 获取与射线相交的物体
  const intersects = raycaster.intersectObjects(scene.children, true)

  // 查找物理物体
  const physicsIntersects = intersects.filter(
    (intersect) =>
      intersect.object.userData?.isPhysicsObject ||
      (intersect.object.parent && intersect.object.parent.userData?.isPhysicsObject),
  )

  // 清除之前的选中状态
  if (selectedObject.value) {
    setHighlight(selectedObject.value, false)
    selectedObject.value = null
  }

  // 选择新物体
  if (physicsIntersects.length > 0) {
    const intersect = physicsIntersects[0]

    // 找到实际的物理物体（可能是子网格）
    let physicsObject = intersect.object
    while (physicsObject.parent && !physicsObject.userData?.isPhysicsObject) {
      physicsObject = physicsObject.parent
    }

    if (physicsObject.userData?.isPhysicsObject) {
      selectedObject.value = physicsObject as THREE.Object3D

      // 高亮选中物体
      setHighlight(selectedObject.value, true)

      // 开启「点击施力」时，选中后顺带施加一次冲量（选中行为保持不变）
      if (impulseEnabled.value) {
        applyImpulseToObject(physicsObject as THREE.Object3D)
      }
    }
  }
}

// 方法
const togglePlayPause = () => {
  isPlaying.value = !isPlaying.value
}

const stepSimulation = () => {
  if (world.value) {
    stepPhysics(fixedTimeStep)
    simulationTime.value += fixedTimeStep
  }
}

const resetSimulation = async () => {
  isPlaying.value = false
  simulationTime.value = 0

  // 清除选中状态
  if (selectedObject.value) {
    setHighlight(selectedObject.value, false)
    selectedObject.value = null
  }

  // 移除所有物理物体
  clearPhysicsObjects()

  // 重新加载当前场景（loadPreset 内部会按场地重建物理世界）
  if (selectedPreset.value) {
    await loadPreset(selectedPreset.value)
  } else {
    createDemoScene()
    await initPhysics(scene, labGroundOptions())
    alignBodiesToMeshes()
    applyPhysicsParameters()
    applyLabEnvironment(labEnvironment.value)
  }
}

/** 把选中对象的物理参数回填到右栏表单 */
const syncSelectedPhysics = () => {
  const physics = selectedObject.value?.userData?.physics
  selectedPhysicsType.value = physics?.type ?? 'dynamic'
  selectedPhysicsMass.value = physics?.mass ?? 1
  selectedPhysicsFriction.value = physics?.friction ?? 0.5
  selectedPhysicsRestitution.value = physics?.restitution ?? 0.2
}

watch(selectedObject, syncSelectedPhysics, { immediate: true })
// 网格开关：只切网格显隐，不重写环境
watch(gridVisible, (value) => {
  enhancement?.setGridVisible(value)
  needsRender = true
})

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/**
 * 逐物体物理参数编辑。
 *
 * 编辑器已经不再提供这些入口；实验室是刚体的唯一权威：
 * 类型切换走 setBodyType 并清速度，质量/摩擦/弹性直接写碰撞体。
 */
const updateSelectedPhysics = (patch: {
  type?: 'dynamic' | 'static' | 'kinematic'
  mass?: number
  friction?: number
  restitution?: number
}) => {
  const object = selectedObject.value
  const physics = object?.userData?.physics
  const body = physics?.body
  const collider = physics?.collider
  if (!object || !physics || !body || !collider) {
    displayMessage('该物体没有可编辑的刚体')
    return
  }

  if (patch.type && patch.type !== physics.type) {
    const engine = getRapierModule()
    if (engine) {
      const target =
        patch.type === 'static'
          ? engine.RigidBodyType.Fixed
          : patch.type === 'kinematic'
            ? engine.RigidBodyType.KinematicPositionBased
            : engine.RigidBodyType.Dynamic
      if (body.bodyType() !== target) {
        body.setBodyType(target, true)
        body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      }
    }
    physics.type = patch.type
  }

  if (patch.mass !== undefined) {
    const mass = Math.max(0.01, patch.mass)
    collider.setMass(mass)
    physics.mass = mass
  }
  if (patch.friction !== undefined) {
    const friction = clamp01(patch.friction)
    collider.setFriction(friction)
    physics.friction = friction
  }
  if (patch.restitution !== undefined) {
    const restitution = clamp01(patch.restitution)
    collider.setRestitution(restitution)
    physics.restitution = restitution
  }

  syncSelectedPhysics()
  displayMessage('已更新选中物体的物理参数')
}

const onSelectedPhysicsTypeChange = (event: Event) => {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'static' || value === 'kinematic' || value === 'dynamic') {
    updateSelectedPhysics({ type: value })
  }
}

const onSelectedMassChange = (event: Event) => {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) updateSelectedPhysics({ mass: value })
}

const onSelectedFrictionChange = (event: Event) => {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) updateSelectedPhysics({ friction: value })
}

const onSelectedRestitutionChange = (event: Event) => {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value)) updateSelectedPhysics({ restitution: value })
}

// 删除选中物体
const deleteSelectedObject = () => {
  const object = selectedObject.value
  if (!object) return

  // 取消高亮
  setHighlight(object, false)

  // 先摘掉刚体：只把网格从场景里移除的话，刚体还在物理世界里参与碰撞，
  // 会变成看不见却挡路的障碍
  removeRigidBody(object)

  // 移除物体
  scene.remove(object)
  disposeObjectResources(object)
  selectedObject.value = null

  // 物体数量是 computed 缓存的，改动场景后必须让版本号 +1 才会重新统计
  sceneRevision.value += 1
  displayMessage('物体已删除')
}

const setSimulationSpeed = () => {
  displayMessage(`仿真速度已设置为 ${simulationSpeed.value}x`)
}

/**
 * 把界面上的物理参数同步给物理世界。
 *
 * ⚠️ initPhysics 会用物理引擎的默认重力重建世界，所以每次重建之后都要再调
 * 一次，否则用户改过的重力会被默认值覆盖回去。
 *
 * 重力是全局量，始终以面板为准；摩擦力/弹性系数只在被覆盖过时才整体下发，
 * 免得把预设里逐个物体的参数抹平。
 */
const applyPhysicsParameters = () => {
  const params: { gravity?: Vector3; friction?: number; restitution?: number } = {
    gravity: new Vector3(0, gravity.value, 0),
  }
  if (frictionOverride !== null) params.friction = frictionOverride
  if (restitutionOverride !== null) params.restitution = restitutionOverride
  updatePhysicsParameters(params)
}

const updateGravity = () => {
  applyPhysicsParameters()
  displayMessage(`重力已设置为 ${gravity.value}`)
}

const updateFriction = () => {
  frictionOverride = friction.value
  applyPhysicsParameters()
  displayMessage(`摩擦力已设置为 ${friction.value}`)
}

const updateRestitution = () => {
  restitutionOverride = restitution.value
  applyPhysicsParameters()
  displayMessage(`弹性系数已设置为 ${restitution.value}`)
}

const loadPreset = async (presetId: string) => {
  // 预设的唯一来源是 store（目录来自 @/data/simulationPresets）
  const preset = simulationStore.loadPreset(presetId)
  if (!preset) {
    displayMessage(`未找到预设场景: ${presetId}`)
    return
  }

  // 预设按 20×20 编排：切回 20 场地，避免从 40/60 的交接场景进来时预设缩成一小块
  worldSize.value = 20
  rebuildLabGrid(20)
  fitCameraToWorld(20)

  // 移除现有物体
  clearPhysicsObjects()

  // 创建新物体
  preset.scene.objects.forEach((objData) => {
    createPhysicsObject({
      type: objData.type,
      name: objData.name,
      position: objData.position,
      rotation: objData.rotation,
      scale: objData.scale,
      physics: objData.physics,
      color: objData.color,
    })
  })

  // 初始化物理：地面尺寸跟着场地走
  await initPhysics(scene, labGroundOptions())
  alignBodiesToMeshes()
  applyPhysicsParameters()
  applyLabEnvironment(labEnvironment.value)

  simulationTime.value = 0
  selectedPreset.value = presetId
  displayMessage(`已加载预设: ${preset.name}`)
}

/**
 * 把场景文档里的模型物体放进实验室场景。
 *
 * 场景文档带凸包顶点时用凸包碰撞；旧文档没有凸包才退回包围盒。
 */
const addModelToLab = async (objData: SceneDocumentObject): Promise<boolean> => {
  if (!objData.modelId) return false

  let model: THREE.Object3D | null = null
  try {
    model = await modelStore.loadModelById(objData.modelId)
  } catch (error) {
    // 单个模型加载失败不能拖垮整场：记下名字，继续加载其余物体
    console.warn(`[SimulationLab] 模型加载失败：${objData.name || objData.modelId}`, error)
    reportError(error, '/simulation-lab')
    return false
  }
  if (!model) return false

  model.position.set(objData.position.x, objData.position.y, objData.position.z)
  model.rotation.set(objData.rotation.x, objData.rotation.y, objData.rotation.z)
  model.scale.set(objData.scale.x, objData.scale.y, objData.scale.z)
  model.visible = objData.visible !== false

  const box = new THREE.Box3().setFromObject(model)
  const size = box.getSize(new THREE.Vector3())
  const convexPoints = objData.physics?.convexPoints
  const useConvex = Array.isArray(convexPoints) && convexPoints.length >= 12
  const meshVertices = objData.physics?.meshVertices
  const meshIndices = objData.physics?.meshIndices
  const hasMesh =
    Array.isArray(meshVertices) &&
    Array.isArray(meshIndices) &&
    meshVertices.length >= 9 &&
    meshIndices.length >= 3
  model.userData = {
    isPhysicsObject: true,
    physics: {
      type: objData.physics?.type ?? 'dynamic',
      // mesh 只对静态模型生效；动态会由 usePhysics 退回凸包
      shape: hasMesh ? 'mesh' : useConvex ? 'convex' : 'box',
      ...(hasMesh ? { meshVertices, meshIndices } : {}),
      ...(useConvex ? { convexPoints } : {}),
      ...(!hasMesh && !useConvex
        ? { halfExtents: { x: size.x * 0.5, y: size.y * 0.5, z: size.z * 0.5 } }
        : {}),
      mass: objData.physics?.mass ?? 1,
      friction: objData.physics?.friction ?? 0.5,
      restitution: objData.physics?.restitution ?? 0.2,
    },
  }

  scene.add(model)
  // 模型是异步加载完才进场景的：不在这里推进版本号，HUD 的物体数量会停在旧值
  sceneRevision.value += 1
  return true
}

interface SceneApplyResult {
  loaded: number
  skipped: string[]
}

/**
 * 把一份场景文档落到实验室：清场 → 逐个建物体 → 初始化物理。
 *
 * 「从编辑器加载」与「只读分享回放」共用这一条路径——
 * 两边必须是同一套加载语义，否则分享出去的演示就不是同一回事。
 *
 * 模型按并行加载：模型文件都在服务端/磁盘上，串行等待会把 N 个模型的
 * 延迟叠成 N 倍，交接场景很容易撞上初始化超时。失败的模型跳过并回报，
 * 不让一个坏模型把整场仿真清空。
 */
const applySceneDocument = async (doc: SceneDocument): Promise<SceneApplyResult> => {
  // 场地先跟文档对齐：40/60 的场景不能落在 20×20 的地面上（边界外的物体会直接掉下去）
  const docWorldSize = normalizeWorldSize(doc.worldSize ?? worldSize.value)
  worldSize.value = docWorldSize
  rebuildLabGrid(docWorldSize)

  // 移除现有物体
  clearPhysicsObjects()

  // 先把模型加载全部发起，再同步建基本体：模型网络/磁盘延迟不再串行累加
  const modelObjects = doc.objects.filter((item) => item.type === 'model')
  const modelResultsPromise = Promise.all(
    modelObjects.map(async (objData) => ({
      objData,
      loaded: await addModelToLab(objData),
    })),
  )

  for (const objData of doc.objects) {
    if (objData.type === 'model') continue

    // 场景编辑器用 cube / sphere / ramp 命名基本体，实验室用 box / sphere / ramp。
    // ramp 不再降级：视觉是楔形，碰撞是与编辑器/渲染页一致的凸包。
    createPhysicsObject({
      type: objData.type === 'sphere' ? 'sphere' : objData.type === 'ramp' ? 'ramp' : 'box',
      name: objData.name,
      position: objData.position,
      rotation: objData.rotation,
      scale: objData.scale,
      physics: {
        type: objData.physics?.type ?? 'dynamic',
        mass: objData.physics?.mass ?? 1,
        // 逐物体摩擦/弹性必须原样承接：以前这里写死 0.5 / 0.2，
        // 编辑器里调好的参数到了实验室全被抹掉。
        friction: objData.physics?.friction ?? 0.5,
        restitution: objData.physics?.restitution ?? 0.2,
      },
    })
  }

  const modelResults = await modelResultsPromise
  const skipped = modelResults
    .filter((item) => !item.loaded)
    .map((item) => item.objData.name || item.objData.modelId || '未命名模型')

  // 初始化物理：地面尺寸跟着文档里的场地走
  await initPhysics(scene, labGroundOptions())
  alignBodiesToMeshes()
  applyPhysicsParameters()

  // 环境与镜头一并承接：这是「送到实验室」与直接进实验室的区别
  labEnvironment.value = doc.environment ?? { ...DEFAULT_SCENE_ENVIRONMENT }
  applyLabEnvironment(labEnvironment.value)
  if (!applyDocumentCamera(doc.camera)) fitCameraToWorld(docWorldSize)

  simulationTime.value = 0
  // 交接/加载场景后直接开跑：用户是来看仿真的，不应该再点一次播放
  startPlayback()

  return { loaded: doc.objects.length - skipped.length, skipped }
}

/**
 * 从场景编辑器加载已保存的场景。
 *
 * 以前这个按钮只会硬编码两个演示物体，跟编辑器毫无关系；
 * 现在它读的是场景编辑器真正存下来的场景文档（localStorage）。
 */
const loadSceneFromEditor = async (): Promise<boolean> => {
  const sceneId = selectedSceneId.value
  if (!sceneId) {
    displayMessage('请先在工具栏里选择一个已保存的场景')
    return false
  }

  const doc = sceneEditorStore.getSceneDocument(sceneId)
  if (!doc) {
    displayMessage(`未找到场景: ${sceneId}`)
    refreshSavedScenes()
    return false
  }

  try {
    const applied = await applySceneDocument(doc)
    displayMessage(
      `已从场景编辑器加载: ${doc.name}` +
        (applied.skipped.length
          ? `（${applied.loaded} 个物体，跳过：${applied.skipped.join('、')}）`
          : ''),
    )
    return true
  } catch (error) {
    console.warn('[SimulationLab] 加载场景失败', error)
    reportError(error, '/simulation-lab')
    displayMessage('加载场景失败')
    return false
  }
}

// ===================== 场景编辑器 → 实验室交接 =====================
// 编辑器「送到实验室」把场景文档写进 sessionStorage 后跳到 ?from=editor；
// 实验室在物理世界初始化完成后消费它——一次有效，读完即删。
const LAB_HANDOFF_KEY = 'lab-handoff-scene'

/** 最近一次从编辑器接收的场景文档：记录运行时作为来源，复现时直接重建 */
let handoffDocument: SceneDocument | null = null

/**
 * 消费编辑器交接场景。
 *
 * 返回是否真的接收成功：初始化流程据此决定「自动开跑」还是保留演示场景。
 */
const consumeHandoffScene = async (): Promise<boolean> => {
  const handoffRequested = route.query?.from === 'editor'

  let raw: string | null = null
  try {
    raw = sessionStorage.getItem(LAB_HANDOFF_KEY)
  } catch (error) {
    // 隐私模式等场景下 sessionStorage 可能直接抛错
    console.warn('[SimulationLab] 读取编辑器交接场景失败', error)
    if (handoffRequested) displayMessage('读取编辑器交接场景失败：浏览器会话存储不可用')
    return false
  }

  if (!raw) {
    // 只有明确带着 ?from=editor 进来时才提示；普通进入实验室不该被打扰
    if (handoffRequested) {
      displayMessage('没有找到编辑器交接的场景，请回到场景编辑器重新点「送到实验室」')
    }
    return false
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    console.warn('[SimulationLab] 编辑器交接场景解析失败', error)
    displayMessage('编辑器交接场景解析失败：不是合法的 JSON')
    return false
  }

  const envelope = (parsed ?? null) as { document?: unknown } | null
  if (!envelope || !envelope.document) {
    displayMessage('编辑器交接场景缺少 document 字段，无法加载')
    return false
  }

  const result = normalizeSceneDocument(envelope.document)
  if (!result.ok) {
    displayMessage(`编辑器交接场景校验失败：${result.error}`)
    return false
  }

  let applied: SceneApplyResult
  try {
    applied = await applySceneDocument(result.document)
  } catch (error) {
    console.warn('[SimulationLab] 加载编辑器交回的场景失败', error)
    reportError(error, '/simulation-lab')
    displayMessage('加载编辑器交回的场景失败')
    return false
  }

  handoffDocument = result.document
  // 加载成功才删 key：失败时保留现场，用户回编辑器重送一次即可
  try {
    sessionStorage.removeItem(LAB_HANDOFF_KEY)
  } catch (error) {
    console.warn('[SimulationLab] 清理编辑器交接 key 失败', error)
  }
  // 把承接结果说清楚：物体数、场地与环境——用户能立刻确认「送过来的就是这份」
  const environment = resolveEnvironment(result.document.environment)
  const timeName =
    SCENE_TIME_PRESETS.find((item) => item.id === environment.timeOfDay)?.name ??
    environment.timeOfDay
  const weatherName =
    SCENE_WEATHER_PRESETS.find((item) => item.id === environment.weather)?.name ??
    environment.weather
  displayMessage(
    `已接收编辑器场景：${result.document.name}（${applied.loaded} 个物体` +
      (applied.skipped.length
        ? `，跳过 ${applied.skipped.length} 个：${applied.skipped.join('、')}`
        : '') +
      `） · 场地 ${worldSize.value} × ${worldSize.value} · ${timeName}/${weatherName}`,
  )
  return true
}

// ===================== 运行记录与复现 =====================

/** 当前运行的来源：预设优先，其次场景编辑器里选中的场景，最后是编辑器交接的场景 */
const resolveRunSource = (): ExperimentRun['source'] => {
  const preset = presets.value.find((entry) => entry.id === selectedPreset.value)
  if (preset) return { kind: 'preset', id: preset.id, name: preset.name }

  if (selectedSceneId.value) {
    const sceneEntry = savedScenes.value.find((entry) => entry.id === selectedSceneId.value)
    return {
      kind: 'scene',
      id: selectedSceneId.value,
      name: sceneEntry?.name ?? selectedSceneId.value,
    }
  }

  if (handoffDocument) {
    return { kind: 'handoff', id: handoffDocument.id, name: handoffDocument.name }
  }

  // 没有明确来源时记成演示场景：复现会如实提示「没有可复现的来源」
  return { kind: 'scene', id: '', name: '演示场景' }
}

/** 记录当前运行：参数、物体数、仿真时长与已记录帧数都取当前界面的值 */
const recordCurrentRun = (): void => {
  if (!scene) {
    displayMessage('仿真世界还没初始化完成，暂时不能记录')
    return
  }

  const source = resolveRunSource()
  const run = experimentRunStore.recordRun({
    name: source.name || '未命名运行',
    source,
    config: {
      gravity: gravity.value,
      friction: friction.value,
      restitution: restitution.value,
      simulationSpeed: simulationSpeed.value,
    },
    objectCount: objectCount.value,
    simulationTime: simulationTime.value,
    recordedFrames: recordedData.value.length,
    ...(source.kind === 'handoff' && handoffDocument ? { document: handoffDocument } : {}),
  })

  if (!run) {
    // store 里已经写好了可读原因，面板顶部会展示；这里只补一句即时提示
    displayMessage('运行记录保存失败：浏览器本地存储不可用')
    return
  }

  displayMessage(`已记录本次运行：${run.name}`)
}

/**
 * 回填一条记录里的实验参数。
 *
 * 物理世界重建后参数会被默认值盖回去：摩擦与弹性必须同时建立全局覆盖
 * （frictionOverride / restitutionOverride），否则下一次 initPhysics 又会抹平。
 */
const applyRunConfig = (config: ExperimentRun['config']): void => {
  gravity.value = config.gravity
  friction.value = config.friction
  restitution.value = config.restitution
  simulationSpeed.value = config.simulationSpeed
  frictionOverride = config.friction
  restitutionOverride = config.restitution
  applyPhysicsParameters()
}

/** 复现一条运行记录：先重建来源场景，再回填配置 */
const replayRun = async (run: ExperimentRun): Promise<void> => {
  if (run.source.kind === 'preset') {
    const preset = presets.value.find((entry) => entry.id === run.source.id)
    if (!preset) {
      displayMessage(`预设已不存在，无法复现：${run.source.name}`)
      return
    }
    await loadPreset(preset.id)
  } else if (run.source.kind === 'scene') {
    if (!run.source.id) {
      displayMessage('这条记录没有可复现的场景来源')
      return
    }
    if (!sceneEditorStore.getSceneDocument(run.source.id)) {
      displayMessage(`场景已不存在，无法复现：${run.source.name}`)
      refreshSavedScenes()
      return
    }
    selectedSceneId.value = run.source.id
    // 场景与预设是互斥来源：不清掉预设的话，记录会被误判成预设运行
    selectedPreset.value = ''
    const ok = await loadSceneFromEditor()
    if (!ok) return
  } else {
    if (!run.document) {
      displayMessage('这条记录没有保存场景文档，无法复现')
      return
    }
    try {
      await applySceneDocument(run.document)
    } catch (error) {
      console.warn('[SimulationLab] 复现记录失败', error)
      reportError(error, '/simulation-lab')
      displayMessage('复现失败：场景重建出错')
      return
    }
    selectedPreset.value = ''
    handoffDocument = run.document
  }

  applyRunConfig(run.config)
  displayMessage(`已复现运行：${run.name}`)
}

// ===================== 只读分享回放 =====================
// 链接即演示：/simulation-lab/share/<sceneId> 从后端拉场景（跨设备可达），
// 物理逐帧确定性——重放 = 从零重建世界再跑一遍，结果与首跑逐位一致。
const shareInfo = ref<{ id: string; name: string } | null>(null)
let shareDocument: SceneDocument | null = null

const loadShareScene = async (sceneId: string): Promise<void> => {
  try {
    const detail = await getScene(sceneId)
    shareDocument = detail.document
    shareInfo.value = { id: detail.id, name: detail.name }
    await applySceneDocument(detail.document)
    displayMessage(`已加载分享场景（只读）: ${detail.name}`)
  } catch (error) {
    console.warn('[SimulationLab] 分享场景加载失败', error)
    reportError(error, '/simulation-lab/share')
    displayMessage('分享场景加载失败——确认后端在线且场景存在')
  }
}

/** 确定性重放：从零重建世界再跑一遍。帧=物理步，结果与首跑逐位一致。 */
const replayShare = async (): Promise<void> => {
  if (!shareDocument) return
  try {
    await applySceneDocument(shareDocument)
    displayMessage('已重放：同样的场景与初始条件，轨迹逐位一致')
  } catch (error) {
    console.warn('[SimulationLab] 重放失败', error)
    reportError(error, '/simulation-lab/share')
    displayMessage('重放失败')
  }
}

const copyShareLink = async (): Promise<void> => {
  if (!shareInfo.value) return
  const url = `${window.location.origin}/simulation-lab/share/${encodeURIComponent(shareInfo.value.id)}`
  try {
    await navigator.clipboard.writeText(url)
    displayMessage('分享链接已复制到剪贴板')
  } catch {
    displayMessage(`复制失败，手动复制：${url}`)
  }
}

/** 默认演示场景（进入实验室时的初始内容） */
const createDemoScene = () => {
  // 默认演示改成「堆叠与碰撞」：一组不同形状、不同弹性的物体从同一高度落下，
  // 一眼能看出重力、弹性与碰撞的差别，而不是两个孤立的物体悬在空中。
  // 演示立方体仍在 (0,3,0)，与既有交互测试的坐标基准保持一致。
  const demoObjects = [
    {
      type: 'box' as const,
      name: '演示立方体',
      position: { x: 0, y: 3, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      physics: { type: 'dynamic' as const, mass: 1, friction: 0.3, restitution: 0.5 },
      color: 0x3498db,
    },
    {
      type: 'sphere' as const,
      name: '演示球体',
      position: { x: 2, y: 4.4, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      physics: { type: 'dynamic' as const, mass: 1, friction: 0.3, restitution: 0.7 },
      color: 0xe74c3c,
    },
    {
      type: 'cylinder' as const,
      name: '演示圆柱',
      position: { x: -1.2, y: 5.6, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      physics: { type: 'dynamic' as const, mass: 1, friction: 0.3, restitution: 0.4 },
      color: 0x95a5a6,
    },
  ]

  demoObjects.forEach((objData) => {
    createPhysicsObject(objData)
  })

  // 资产可用时把基础几何体换成更有细节的 GLB 模型；
  // 保留物体名称、位置与物理属性，加载失败就保留基础几何体
  void replaceDemoWithGlb()

}

/** 默认演示的 GLB 替换：只换外观，不改物体名称/位置/物理属性 */
const replaceDemoWithGlb = async (): Promise<void> => {
  if (!scene) return
  characterMixers.forEach((mixer) => mixer.stopAllAction())
  characterMixers.length = 0
  const replacements = [
    { url: '/assets/models/characters/robot.glb', name: '演示立方体' },
    { url: '/assets/models/characters/drone.glb', name: '演示球体' },
    { url: '/assets/models/characters/mech.glb', name: '演示圆柱' },
  ]
  for (const item of replacements) {
    try {
      const loaded = item.url.includes('robot')
        ? await loadGlbModelWithAnimations(item.url)
        : null
      const model = loaded?.scene ?? (await loadGlbModel(item.url))
      if (labDisposed) return
      const target = scene.getObjectByName(item.name)
      if (!target) continue
      model.position.copy(target.position)
      model.name = item.name
      model.userData = { ...target.userData }
      model.traverse((child) => {
        if (child instanceof THREE.Mesh) child.castShadow = true
      })
      scene.remove(target)
      scene.add(model)
      if (loaded && loaded.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(model)
        const clip = loaded.animations.find((item) => item.name === 'idle') ?? loaded.animations[0]
        mixer.clipAction(clip).play()
        characterMixers.push(mixer)
      }
      needsRender = true
    } catch {
      // 资产不可用就保留基础几何体，不阻断演示
    }
  }
}

/** 实验配置在 localStorage 里的键名 */
const EXPERIMENT_CONFIG_KEY = 'experimentConfig'

interface ExperimentConfig {
  gravity: number
  friction: number
  restitution: number
  simulationSpeed: number
  recordData: boolean
  samplingInterval: number
}

const saveExperiment = () => {
  const experimentConfig: ExperimentConfig = {
    gravity: gravity.value,
    friction: friction.value,
    restitution: restitution.value,
    simulationSpeed: simulationSpeed.value,
    recordData: recordData.value,
    samplingInterval: samplingInterval.value,
  }
  localStorage.setItem(EXPERIMENT_CONFIG_KEY, JSON.stringify(experimentConfig))
  displayMessage('实验配置已保存')
}

/**
 * 回填上次保存的实验配置。
 *
 * 读回路径必须存在：保存接口把配置写进 localStorage 之后没人读，
 * 「保存实验配置」就只是个安慰剂。数据损坏（坏 JSON / 字段类型不对）时
 * 保持默认值，不让页面崩。
 */
const restoreExperimentConfig = () => {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(EXPERIMENT_CONFIG_KEY)
  } catch (error) {
    // 隐私模式等场景下 localStorage 可能直接抛错
    console.warn('[SimulationLab] 读取实验配置失败，已忽略', error)
    return
  }
  if (!raw) return

  let parsed: Partial<ExperimentConfig>
  try {
    parsed = JSON.parse(raw) as Partial<ExperimentConfig>
  } catch (error) {
    console.warn('[SimulationLab] 实验配置解析失败，已忽略', error)
    return
  }
  if (!parsed || typeof parsed !== 'object') return

  const numberOr = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback

  gravity.value = numberOr(parsed.gravity, gravity.value)
  simulationSpeed.value = numberOr(parsed.simulationSpeed, simulationSpeed.value)
  recordData.value = typeof parsed.recordData === 'boolean' ? parsed.recordData : recordData.value
  samplingInterval.value = numberOr(parsed.samplingInterval, samplingInterval.value)

  // 恢复出来的摩擦力/弹性系数成为全局覆盖：物理世界重建后要重新下发
  if (typeof parsed.friction === 'number' && Number.isFinite(parsed.friction)) {
    friction.value = parsed.friction
    frictionOverride = parsed.friction
  }
  if (typeof parsed.restitution === 'number' && Number.isFinite(parsed.restitution)) {
    restitution.value = parsed.restitution
    restitutionOverride = parsed.restitution
  }
}

const exportData = () => {
  try {
    const dataStr = JSON.stringify(recordedData.value, null, 2)
    const blob = new Blob([dataStr], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `simulation-data-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(url)
    displayMessage('数据已导出')
  } catch (error) {
    console.warn('[SimulationLab] 导出数据失败', error)
    reportError(error, '/simulation-lab')
    displayMessage('导出数据失败')
  }
}

const displayMessage = (msg: string) => {
  message.value = msg
  if (messageTimeout.value) {
    clearTimeout(messageTimeout.value)
  }
  messageTimeout.value = window.setTimeout(() => {
    message.value = ''
  }, 3000)
}

/**
 * 物理初始化段：等 Rapier 就绪 → 建物理世界 → 放演示场景 → 重建并对齐刚体 → 下发参数。
 * 中途任何一步失败都算初始化失败，整段可重跑（error-overlay 的重试按钮从这里重新执行）。
 */
const initializePhysicsWorld = async () => {
  if (!scene) throw new Error('3D 场景尚未初始化')

  // 等待物理引擎初始化
  await ready()

  // 初始化物理：地面尺寸与场地一致
  await initPhysics(scene, labGroundOptions())

  // 加载默认场景
  createDemoScene()
  await initPhysics(scene, labGroundOptions())
  alignBodiesToMeshes()
  applyPhysicsParameters()

  // 地面已就绪：把环境（含地面色）与取景落一次
  applyLabEnvironment(labEnvironment.value)
  fitCameraToWorld(worldSize.value)
}

/** 初始化成功后的收尾（渲染循环与路由监听只注册一次；重试成功时也走这里） */
const startLabRuntime = () => {
  // 场景编辑器里保存过的场景（「从编辑器加载」用）
  refreshSavedScenes()

  // 启动渲染循环
  render()

  // 监听路由参数变化：预设 / 已保存场景
  watch(
    () => props.presetId || route.params.presetId,
    (newPresetId) => {
      if (newPresetId) {
        loadPreset(newPresetId as string)
      }
    },
    { immediate: true },
  )

  watch(
    () => props.sceneId,
    (newSceneId) => {
      if (!newSceneId) return
      // 分享路由（/simulation-lab/share/<id>）从后端拉场景；
      // 普通 ?scene=<id> 深链接继续走本地（编辑器 localStorage）
      if (route.path.startsWith('/simulation-lab/share/')) {
        void loadShareScene(newSceneId as string)
        return
      }
      selectedSceneId.value = newSceneId as string
      loadSceneFromEditor()
    },
    { immediate: true },
  )
}

/** 初始化超时：任何一步挂起都不允许页面永远转圈 */
const INIT_TIMEOUT_MS = 15000
let initTimedOut = false
let initTimer: number | null = null
/** 组件是否已卸载：初始化是异步的，离开页面后不能再启动渲染/改状态 */
let labDisposed = false
/** 配置回填与运行时注册都只做一次：重试不能覆盖用户当前参数、也不能叠第二个渲染循环 */
let configRestored = false
let labRuntimeStarted = false
/** 初始化阶段轨迹：出错时能说清卡在哪一步，也写进 window.__LAB_INIT_DIAG__ */
const initHistory = ref<{ stage: string; at: number }[]>([])

const publishInitDiagnostics = () => {
  if (typeof window === 'undefined') return
  ;(window as { __LAB_INIT_DIAG__?: unknown }).__LAB_INIT_DIAG__ = {
    stage: initStage.value,
    loading: initLoading.value,
    error: initError.value,
    // 显式展开：直接放 ref 里的对象会被 Vue 代理，控制台/序列化可能拿不到字段
    history: initHistory.value.map((item) => ({ stage: item.stage, at: item.at })),
    userAgent: navigator.userAgent,
    updatedAt: new Date().toISOString(),
  }
}

const setInitStage = (stage: string) => {
  initStage.value = stage
  initHistory.value.push({ stage, at: Date.now() })
  if (initHistory.value.length > 24) initHistory.value.shift()
  publishInitDiagnostics()
}

const clearInitTimer = () => {
  if (initTimer !== null) {
    window.clearTimeout(initTimer)
    initTimer = null
  }
}

const failInit = (error: unknown, options: { timeout?: boolean } = {}) => {
  const detail =
    error instanceof Error && error.message ? error.message : typeof error === 'string' ? error : ''
  console.warn('[SimulationLab] 初始化失败', error)
  reportError(error, '/simulation-lab')
  initError.value = options.timeout
    ? `${detail}。请检查浏览器硬件加速、网络与后端是否可用，然后点「重试」。`
    : detail
      ? `初始化失败（卡在「${initStage.value}」）：${detail}`
      : '初始化失败，请检查浏览器硬件加速或网络后重试'
  publishInitDiagnostics()
}

/** 开始一轮初始化：加载态与超时保护先于任何初始化动作生效 */
const beginInit = () => {
  initLoading.value = true
  initError.value = ''
  initTimedOut = false
  initHistory.value = []
  setInitStage('初始化 3D 视图…')
  clearInitTimer()
  initTimer = window.setTimeout(() => {
    if (!initLoading.value) return
    initTimedOut = true
    failInit(new Error(`初始化超时（${INIT_TIMEOUT_MS / 1000} 秒）：${initStage.value}没有完成`), {
      timeout: true,
    })
    initLoading.value = false
    publishInitDiagnostics()
  }, INIT_TIMEOUT_MS)
}

/** 无论成功、失败还是提前返回，都必须走到这里：加载态不允许永久停留 */
const finishInit = () => {
  clearInitTimer()
  if (labDisposed) return
  if (!initTimedOut) initLoading.value = false
  publishInitDiagnostics()
}

/** 初始化步骤：3D 视图 → 物理引擎 → 接收交接场景 → 启动渲染 */
const runInitSteps = async () => {
  // 每一段都是同步重活，段与段之间让浏览器画完一帧。
  // 不让的话，从挂载到首帧主线程一次都不空，加载遮罩要到全部就绪才第一次上屏——
  // 分阶段文案一帧也显示不出来，用户看到的只是上一页冻住。
  //
  // 这是有意的取舍：首次进入时 GPU 要先给这一帧做光栅化，3D 初始化排在它后面，
  // 就绪会晚一些（实测约两百毫秒）；换来加载态可见、最长任务减半。
  // 同一会话里再次进入没有这个代价。
  await afterNextPaint()
  if (initTimedOut || labDisposed) return

  if (!scene || !renderer) {
    setInitStage('创建 3D 视图…')
    try {
      initThree()
      // 统一接入环境反射（PMREM/RoomEnvironment）与 SMAA；质量档位默认 medium
      enhancement = await enhanceViewport(renderer, scene, camera, {
        quality: 'medium',
        preset: 'neutral',
        worldSize: worldSize.value,
        ground: (scene.getObjectByName('Ground') as THREE.Mesh | undefined) ?? null,
        grid: gridHelper,
        gridVisible: gridVisible.value,
        // 灯光由右侧「场景环境」面板统一控制，预设不再插第二套灯
        applyLights: false,
        sky: true,
      })
      // enhancement 就绪后把当前环境（含天空/雨雪）补落一次
      applyLabEnvironment(labEnvironment.value)
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).replace(/[。.]$/, '')
      throw new Error(
        `3D 视图初始化失败：${reason}。请开启浏览器硬件加速（或更新显卡驱动）后点「重试」。`,
      )
    }
  }
  if (initTimedOut) return

  if (!configRestored) {
    // 回填上次保存的实验配置（物理参数等物理世界建好后再同步）
    restoreExperimentConfig()
    configRestored = true
  }

  setInitStage('加载物理引擎…')
  await afterNextPaint()
  if (initTimedOut || labDisposed) return
  await initializePhysicsWorld()
  if (initTimedOut || labDisposed) return

  setInitStage('接收编辑器场景…')
  const handoffApplied = await consumeHandoffScene()
  if (initTimedOut || labDisposed) return

  setInitStage('启动渲染…')
  if (!labRuntimeStarted) {
    startLabRuntime()
    labRuntimeStarted = true
  }
  // applySceneDocument 内部已经 startPlayback；这里只兜底「没有交接但带着
  // ?from=editor 进来」的情况——保持演示场景，让用户自己点播放。
  if (handoffApplied) startPlayback()
  setInitStage('就绪')
}

const runInitSequence = async () => {
  beginInit()
  try {
    await runInitSteps()
  } catch (error) {
    if (!labDisposed) failInit(error)
  } finally {
    finishInit()
  }
}

/** 重试入口：error-overlay 的重试按钮，重跑整段初始化 */
const retryInit = async () => {
  // 上下文已丢失时，原来的 canvas/renderer 不能复用；直接重载最稳
  if (renderer?.getContext?.()?.isContextLost?.()) {
    window.location.reload()
    return
  }
  await runInitSequence()
}

/** WebGL 上下文丢失：显卡驱动重置或资源不足时，画面会静默变黑，必须给出明确错误 */
const handleContextLost = (event: Event) => {
  event.preventDefault()
  failInit(new Error('3D 上下文丢失（显卡驱动重置或资源不足）'))
  initLoading.value = false
}

// 生命周期
onMounted(async () => {
  // 加载态与超时保护在任何初始化动作之前生效：
  // 即使 initThree / 配置回填 / 事件绑定抛出，也不会永远停在加载态。
  await runInitSequence()

  if (renderer) {
    renderer.domElement.addEventListener('click', handleMouseClick)
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost)
  }
})

onUnmounted(() => {
  // 初始化可能还在 await：标记卸载并停掉看门狗，异步续跑不会再动已卸载的组件
  labDisposed = true
  clearInitTimer()

  // 移除鼠标点击事件监听
  if (renderer) {
    renderer.domElement.removeEventListener('click', handleMouseClick)
    renderer.domElement.removeEventListener('webglcontextlost', handleContextLost)
  }

  // 停止渲染循环
  if (animationId) {
    cancelAnimationFrame(animationId)
  }

  // 移除窗口缩放监听：不解绑的话，页面来回切换会越挂越多份
  window.removeEventListener('resize', handleResize)

  // 摘掉容器观察器（与 onMounted 成对清理）
  viewportResizeObserver?.disconnect()
  viewportResizeObserver = null


  // 停止并释放角色漫游控制器
  characterController.dispose()
  // 停止并释放角色动画
  characterMixers.forEach((mixer) => mixer.stopAllAction())
  characterMixers.length = 0
  // 释放场景里的几何体与材质
  if (scene) {
    clearPhysicsObjects()
  }

  // 释放网格
  if (gridHelper) {
    const mesh = gridHelper as THREE.Mesh
    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    materials.forEach((material) => material?.dispose())
    gridHelper = null
  }

  // 释放环境反射与后处理资源
  enhancement?.dispose()
  enhancement = null

  // 释放地面 PBR 纹理
  labGroundMaterialSet.textures.forEach((texture) => texture.dispose())
  labGroundMaterialSet.material.dispose()

  // 清理渲染器：dispose() 不会归还 WebGL 上下文，必须显式 forceContextLoss，
  // 否则实验室 → 编辑器来回切会不断累积上下文。
  if (renderer) {
    renderer.dispose()
    renderer.forceContextLoss?.()
  }
})

// 处理窗口大小变化
const handleResize = () => {
  if (!viewportRef.value || !camera || !renderer) return
  const width = viewportRef.value.clientWidth
  const height = viewportRef.value.clientHeight
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  renderer.setSize(width, height, false)
  enhancement?.setSize(width, height)
  // 本页渲染循环仅在仿真运行时跑：resize 清空 drawing buffer 后，
  // 静态状态必须立即补一帧渲染，否则画布黑屏直到下次仿真启动。
  sceneEditorStore.renderState.needsUpdate = true
  needsRender = true
}

// resize 监听注册在 setup 顶层（不是 onMounted 里），卸载时在 onUnmounted 里成对摘除
window.addEventListener('resize', handleResize)

// 容器级尺寸变化同样要重排：导航轨 hover 展开只改容器宽度、不触发 window resize，
// 只听 window 会让画布停在旧尺寸（表现为「画布没占满区域」）。
// ResizeObserver 观察视口容器本身；jsdom 无此 API，守卫跳过。
// ⚠️ 回调防抖：侧边栏 hover 展开是 CSS 过渡，宽度每帧都在变——每帧
// setSize 反复重置 drawing buffer（清空画布）→ 肉眼可见闪烁。防抖到
// 过渡结束后一次性精确对齐；过渡期间 canvas 由 CSS 平滑拉伸显示。
// 且本页渲染循环仅在仿真运行时跑：setSize 清空 buffer 后必须补一帧渲染
// （handleResize 尾部 renderState.needsUpdate = true），否则静态页黑屏。
let viewportResizeObserver: ResizeObserver | null = null
let viewportResizeDebounce: number | null = null
onMounted(() => {
  if (!viewportRef.value || typeof ResizeObserver === 'undefined') return
  viewportResizeObserver = new ResizeObserver(() => {
    if (viewportResizeDebounce !== null) window.clearTimeout(viewportResizeDebounce)
    viewportResizeDebounce = window.setTimeout(() => {
      viewportResizeDebounce = null
      handleResize()
    }, 220)
  })
  viewportResizeObserver.observe(viewportRef.value)
})
</script>

<style scoped>
.simulation-lab {
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}

.message-toast {
  position: fixed;
  /* 本页是 full-bleed 工作台、没有顶栏：80px 的魔数会悬在半空，贴住上缘 */
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  background-color: var(--bg-panel-raised);
  color: var(--text-1);
  border: 1px solid var(--border-strong);
  padding: 12px 24px;
  border-radius: 4px;
  box-shadow: var(--shadow-pop);
  z-index: 1000;
  animation: slideDown 0.3s ease-out;
}

@keyframes slideDown {
  from {
    opacity: 0;
    transform: translateX(-50%) translateY(-20px);
  }
  to {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
}

/* ---------- 初始化加载 / 失败 overlay（类名与样式对齐 SceneEditor 的标准） ---------- */
.loading-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  z-index: 1000;
  color: var(--text-1);
}

.loading-spinner {
  width: 50px;
  height: 50px;
  border: 5px solid var(--border-strong);
  border-radius: 50%;
  border-top-color: var(--text-1);
  animation: spin 1s ease-in-out infinite;
}

.error-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  z-index: 1000;
  color: var(--text-1);
}

.error-message {
  color: var(--danger);
  font-size: 18px;
  margin-bottom: 20px;
}

.retry-btn {
  padding: 10px 20px;
  background: var(--accent-strong);
  color: var(--accent-on);
  border: none;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.2s;
}

.retry-btn:hover {
  background: var(--accent-strong-hover);
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.simulation-container {
  display: flex;
  flex: 1;
  overflow: hidden;
  gap: 1px;
  background-color: var(--border-subtle);
}

.main-content {
  flex: 1;
  display: flex;
  flex-direction: column;
  position: relative;
  min-width: 0;
}

.simulation-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  row-gap: 8px;
  padding: 10px 15px;
  background-color: var(--bg-panel-raised);
  color: var(--text-1);
  border-bottom: 1px solid var(--border-subtle);
  gap: 15px;
}

.toolbar-group {
  display: flex;
  flex-shrink: 0;
  gap: 5px;
  align-items: center;
}

.toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: none;
  border-radius: 4px;
  background-color: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.2s;
}

.toolbar-btn:hover {
  background-color: var(--bg-hover);
}

.toolbar-btn:disabled {
  background-color: transparent;
  color: var(--text-3);
  cursor: not-allowed;
}

/* 角色漫游激活态：按钮高亮，提示当前处于漫游模式 */
.toolbar-btn.active {
  background-color: color-mix(in srgb, var(--accent) 22%, transparent);
  color: var(--accent);
}

/* 带文字的工具栏按钮改为自适应宽度 */
.toolbar-btn.character-roam-btn {
  width: auto;
  padding: 0 10px;
  gap: 6px;
}

.toolbar-btn .btn-text {
  font-size: 13px;
}

.speed-control {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 14px;
  white-space: nowrap;
}

.speed-control input {
  width: 80px;
  flex-shrink: 0;
  accent-color: var(--accent);
}

.speed-control select {
  padding: 5px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background-color: var(--bg-inset);
  color: var(--text-1);
  font-size: 13px;
  color-scheme: dark;
}

/* 点击施力：开关 + 力度 + 计数，与速度控件同一行高，不抢主工具栏的视觉权重 */
.impulse-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-2);
  font-size: 14px;
  cursor: pointer;
  user-select: none;
}

.impulse-toggle input {
  accent-color: var(--accent);
  cursor: pointer;
}

.impulse-group select {
  padding: 6px 8px;
  border: none;
  border-radius: 4px;
  background-color: var(--bg-inset);
  color: var(--text-1);
  color-scheme: dark;
  font-size: 13px;
  cursor: pointer;
  outline: none;
}

.impulse-group select:disabled {
  color: var(--text-3);
  cursor: not-allowed;
}

.impulse-count {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}

.preset-selector {
  display: flex;
  align-items: center;
  min-width: 0;
}

.preset-selector select {
  max-width: 200px;
  min-width: 0;
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background-color: var(--bg-inset);
  color: var(--text-1);
  color-scheme: dark;
  font-size: 13px;
  cursor: pointer;
  outline: none;
}

.preset-selector select:hover {
  background-color: var(--bg-hover);
}

.preset-selector select option {
  background-color: var(--bg-panel-raised);
  color: var(--text-1);
}

.viewport-container {
  flex: 1;
  background-color: var(--bg-canvas);
  position: relative;
  min-height: 0;
  overflow: hidden;
}

.viewport-info {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  align-items: center;
  gap: 14px;
  /* HUD 数字走等宽体系；中文落到栈尾 sans 回退 */
  font-family: var(--font-mono);
  background: rgba(0, 0, 0, 0.7);
  color: var(--text-2);
  padding: 5px 10px;
  border-radius: 4px;
  font-size: 12px;
  z-index: 100;
}

/* HUD 里的 FPS 与底部状态条共用 status-item 的「label+value」结构，这里压成横排单行 */
.viewport-info .status-item {
  flex-direction: row;
  align-items: baseline;
  gap: 4px;
}

/* 角色漫游 HUD：放在视口顶部居中的操作提示条 */
.character-hud {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 6px 14px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: var(--text-2);
  font-size: 12px;
  white-space: nowrap;
  z-index: 100;
  pointer-events: none;
}

.character-hud-title {
  font-weight: 600;
  color: var(--accent);
}

.character-hud-state {
  color: var(--text-1);
}

.simulation-status-panel {
  display: flex;
  padding: 10px;
  background-color: var(--bg-panel);
  border-top: 1px solid var(--border-subtle);
  gap: 20px;
}

.status-item {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.status-item .label {
  font-size: 12px;
  color: var(--text-3);
}

.status-item .value {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 14px;
  font-weight: bold;
  color: var(--text-1);
}

.status-item .value.running {
  color: var(--success);
}

.status-item .value.low {
  color: var(--danger);
}

.experiment-panel {
  width: 320px;
  flex-shrink: 0;
  background-color: var(--bg-panel);
  border-left: 1px solid var(--border-subtle);
  overflow-y: auto;
  padding: 20px;
}

/* 栏目头：PanelHeader 统一标题，底部分隔线收住右栏边界 */
.lab-side-head {
  padding-bottom: 12px;
  margin-bottom: 20px;
  border-bottom: 1px solid var(--border-subtle);
}

.lab-side-head :deep(.panel-title) {
  font-size: 18px;
}

/* 右栏内容区块：统一的纵向节奏（标题走 PanelHeader） */
.side-section {
  margin-bottom: 25px;
}

/* 场景环境：折叠时一行摘要，展开后是时段/天气两组小按钮 */
.lab-env-section {
  padding-bottom: 14px;
  border-bottom: 1px solid var(--border-subtle);
}

.lab-env-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 0;
  background: none;
  border: none;
  color: var(--text-1);
  cursor: pointer;
}

.lab-env-title {
  font-size: 13px;
  font-weight: 600;
}

.lab-env-summary {
  margin-left: auto;
  color: var(--accent-2);
  font-size: 12px;
  white-space: nowrap;
}

.lab-env-chevron {
  color: var(--text-3);
  font-size: 12px;
}

.lab-env-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
}

.lab-env-group-label {
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.2;
}

.lab-env-row {
  display: flex;
  gap: 4px;
}

.lab-env-btn {
  flex: 1 1 0;
  padding: 4px 2px;
  background: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}

.lab-env-btn.active {
  background: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.4);
  color: var(--accent);
}

.lab-env-btn:hover:not(.active) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-1);
}

.lab-env-hint {
  margin: 2px 0 0;
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.5;
}

.lab-env-grid {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
}

/* 「全局批量生效」警示标签：小字 --accent-2，挂在环境设置标题旁（从 InfoTip 升级而来） */
.param-global-warning {
  font-size: var(--text-xs);
  color: var(--accent-2);
  white-space: nowrap;
  cursor: help;
}

/* 预设下拉旁的一句话描述 */
.preset-desc {
  font-size: var(--text-xs);
  color: var(--text-3);
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.4;
}

/* 紧凑宽度（约浏览器 110% 缩放）：工具条允许换行，先收掉长描述，避免标签竖排 */
@media (max-width: 1500px) {
  .simulation-toolbar {
    gap: 10px;
    padding: 8px 12px;
  }

  .speed-control input {
    width: 64px;
  }

  .preset-desc {
    display: none;
  }

  .experiment-panel {
    width: clamp(280px, 24vw, 320px);
    padding: 16px;
  }
}

@media (max-width: 1360px) {
  .simulation-toolbar {
    gap: 8px;
  }

  .impulse-count {
    font-size: 11px;
  }
}

.parameter-item {
  display: flex;
  align-items: center;
  margin-bottom: 10px;
  gap: 8px;
}

.parameter-item label {
  min-width: 80px;
  font-size: 13px;
  color: var(--text-2);
}

/* 物理参数滑条：与 number 双控件绑定同一个 ref，滑条管手感、number 管精确值 */
.parameter-item input[type='range'] {
  flex: 1 1 auto;
  min-width: 0;
  accent-color: var(--accent-strong);
}

.parameter-item input[type='number'] {
  width: 60px;
  padding: 4px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 3px;
  background-color: var(--bg-inset);
  color: var(--text-1);
  color-scheme: dark;
  font-family: var(--font-mono);
}

.parameter-item input[type='checkbox'] {
  margin-right: 5px;
  accent-color: var(--accent);
}

.export-btn {
  background-color: var(--accent-strong);
  color: var(--accent-on);
  border: none;
  padding: 6px 12px;
  border-radius: 3px;
  cursor: pointer;
  font-size: 13px;
  transition: background-color 0.2s;
}

.export-btn:hover {
  background-color: var(--accent-strong-hover);
}

/* 「记录本次运行」：与导出按钮同一套观感，但走中性描边，不和导出抢主次 */
.record-btn {
  background-color: transparent;
  color: var(--accent);
  border: 1px solid rgba(var(--accent-rgb), 0.4);
  padding: 6px 12px;
  border-radius: 3px;
  cursor: pointer;
  font-size: 13px;
  transition:
    background-color 0.2s,
    border-color 0.2s;
}

.record-btn:hover {
  background-color: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.6);
}

.record-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

/* 「批量仿真 | 服务端渲染」tab 条：样式对齐 SceneEditor 的 side-tab，两个工作台观感同源 */
.side-tabs {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.side-tab {
  flex: 1 1 0;
  padding: 7px 12px;
  background-color: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 13px;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
}

.side-tab.active {
  background-color: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.4);
  color: var(--accent);
  font-weight: 600;
}

.side-tab:hover:not(.active) {
  background-color: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-1);
}

/* 选中物体信息卡片：未选中时同区块上方渲染 EmptyState 空态 */
.selected-object-info {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background-color: var(--bg-inset);
  border-radius: var(--radius-sm);
}

.object-property {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

/* 逐物体物理：选中物体信息区的下半段，与只读信息用分隔线隔开 */
.object-physics {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}

.object-physics-title {
  margin-bottom: 8px;
  color: var(--text-2);
  font-size: 12px;
}

.object-physics .parameter-item {
  margin-bottom: 8px;
}

.object-physics .parameter-item label {
  min-width: 56px;
  font-size: 12px;
}

.object-physics select {
  flex: 1 1 auto;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
  background-color: var(--bg-inset);
  color: var(--text-1);
  font-size: 12px;
  color-scheme: dark;
}

.object-physics .parameter-item input[type='number'] {
  width: 72px;
}

.object-physics-value {
  flex: 0 0 34px;
  text-align: right;
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 12px;
}

.object-physics-hint {
  margin: 4px 0 0;
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.5;
}

.object-property span:first-child {
  color: var(--text-3);
}

.object-property span:last-child {
  color: var(--text-1);
  font-weight: 500;
}

@media (max-width: 768px) {
  .simulation-container {
    flex-direction: column;
  }

  .experiment-panel {
    width: 100%;
    height: 300px;
    border-left: none;
  }

  .simulation-toolbar {
    flex-wrap: wrap;
    gap: 10px;
  }
}
/* 实验说明卡：实验目的、观察点与作业题（预设 experiment 元数据） */
.experiment-card {
  background: var(--bg-panel-raised);
}

.experiment-purpose {
  margin: 0 0 8px;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-1);
}

.experiment-observations {
  margin: 0;
  padding-left: 16px;
  display: grid;
  gap: 4px;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--text-2);
}

.experiment-assignments {
  margin: 8px 0 0;
  padding-left: 16px;
  display: grid;
  gap: 4px;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--text-3);
}

/* 只读分享条：链接即演示 */
.share-banner {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  background: var(--bg-panel-raised);
  border: 1px solid var(--border-1, rgba(255, 255, 255, 0.12));
  border-radius: 8px;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35);
}

.share-text {
  font-size: 0.78rem;
  color: var(--text-2);
}

.share-btn {
  font-size: 0.75rem;
}
</style>
