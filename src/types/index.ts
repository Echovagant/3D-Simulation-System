// 导入 THREE.js 类型
import { Object3D } from 'three'
import type { AiEnvironmentSettings } from '@/stores/aiStore'

type Vector3 = { x: number; y: number; z: number }

/**
 * 场景物体的材质参数。
 *
 * 只描述 MeshStandardMaterial 的金属度 / 粗糙度：颜色仍在 `color` 字段里，
 * 贴图随模型文件自带，透明与发光不在本版本的场景格式内。
 */
export interface SceneMaterialSettings {
  metalness: number
  roughness: number
}

// 物理描述（SceneObject.physics 用，模块内类型）
interface PhysicsData {
  type: 'static' | 'dynamic' | 'kinematic'
  shape: 'box' | 'sphere' | 'cylinder' | 'capsule' | 'mesh'
  mass: number
  density?: number
  friction?: number
  restitution?: number
  linearDamping?: number
  angularDamping?: number
  collisionLayer?: number
  halfExtents?: { x: number; y: number; z: number }
  /** 模型凸包顶点（基准坐标，扁平 xyz）；用于跨层一致的非盒状碰撞 */
  convexPoints?: number[]
  /** 模型三角网格顶点（基准坐标，扁平 xyz）；静态模型用它做精确碰撞 */
  meshVertices?: number[]
  /** 模型三角网格索引（每三个一组）；与 meshVertices 成对出现 */
  meshIndices?: number[]
  radius?: number
  height?: number
  // 自定义物理系统属性
  velocity?: Vector3
  acceleration?: Vector3
  isFalling?: boolean
}

/** 程序化摆放的基础体规格（LLM 场景生成、精选场景等路径共用） */
export interface ScenePrimitiveSpec {
  name: string
  type: 'cube' | 'sphere' | 'ramp'
  position: { x: number; y: number; z: number }
  rotation?: { x: number; y: number; z: number }
  scale?: { x: number; y: number; z: number }
  /** 十六进制颜色；不传则从编辑器调色板轮换 */
  color?: number
  /** 刚体类型：默认 dynamic；static 用于搭建固定地形/道具 */
  bodyType?: 'dynamic' | 'static' | 'kinematic'
}

// 场景对象类型
export interface SceneObject {
  uuid: string
  name: string
  type: 'model' | 'light' | 'camera' | 'primitive' | string
  modelId?: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  visible: boolean
  /** 基础体颜色（十六进制）；模型不写这一项 */
  color?: number
  /** 材质参数（金属度 / 粗糙度）；不写表示沿用默认材质 */
  material?: SceneMaterialSettings
  threeObject?: Object3D
  physics?: PhysicsData
  /**
   * 逻辑分组 id。
   *
   * 分组只影响「选择与批量变换」，不改 Three 层级，也不合并刚体：
   * 组内成员各自保留自己的刚体，物理同步逻辑无需为分组让步。
   */
  groupId?: string
}

// ─────────────────────────────────────────────────────────────
// 场景文档（计划 018）
//
// 这是本产品**唯一**的场景格式：保存、加载、导出、预设、深链接全部用它。
// 不要再新增第二套场景格式。
// ─────────────────────────────────────────────────────────────

/**
 * 场景文档里的单个物体。
 *
 * `type` 必须是**可重建的类型**：目前 'cube' / 'sphere' / 'ramp' / 'model'
 * 能被 loadScene 真正还原。新增可重建类型时，loadScene 的分支必须同步更新，
 * 否则会出现「存得进、读不出」。
 */
export interface SceneDocumentObject {
  uuid: string
  type: string
  name: string
  modelId?: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  visible: boolean
  /** 基础体颜色（十六进制） */
  color?: number
  /** 材质参数（金属度 / 粗糙度）；旧文档没有这一项时按编辑器默认材质处理 */
  material?: SceneMaterialSettings
  /** 逻辑分组 id；旧文档没有这一项时视为未分组 */
  groupId?: string
  /** 静态物理描述（没有刚体的物体不写这一项） */
  physics?: {
    type: 'static' | 'dynamic' | 'kinematic'
    shape: 'box' | 'sphere' | 'cylinder' | 'capsule' | 'mesh'
    mass: number
    /** 摩擦系数，0~1；旧文档缺省 0.5 */
    friction?: number
    /** 弹性（恢复系数），0~1；旧文档缺省 0.2 */
    restitution?: number
    /**
     * 基准半长（缩放前）。模型导入时按包围盒写入；
     * 后端批量仿真没有模型文件，可以据此建同尺寸的盒状碰撞体。
     */
    halfExtents?: { x: number; y: number; z: number }
    /**
     * 模型凸包顶点（基准坐标，扁平 xyz，长度是 3 的倍数）。
     * 有它时实验室/渲染页/后端都用凸包碰撞，而不是盒状近似。
     */
    convexPoints?: number[]
    /**
     * 模型三角网格（基准坐标）。静态模型用它做网格级碰撞；
     * 动态/运动学仍用凸包——Rapier 的 trimesh 不适合动态体。
     */
    meshVertices?: number[]
    meshIndices?: number[]
  }
}

/**
 * 场景的初始镜头。
 *
 * 作品级场景的构图有一半在镜头上：同一个场景，俯角、视距、目标点不同，
 * 观感差一个档。文档带上镜头后，编辑器加载、后端场景打开、渲染页导出
 * 都会落在同一个机位，截图不再「每次都要手动转半天」。
 *
 * `target` 必须与轨道控制器的 target 是同一个点，否则第一次 update()
 * 会把画面整体压偏（仿真实验室踩过的坑，见 config/sceneFraming.ts）。
 */
export interface SceneCamera {
  position: Vector3
  target: Vector3
  /** 垂直视野角（度）。缺省用 50，允许 25~90 */
  fov?: number
}

/** 环境预设：中性 / 工作室 / 夜景 */
export type SceneEnvironmentPreset = 'neutral' | 'studio' | 'night'

/** 一天中的时段：决定太阳高度、色温与天空底色 */
export type SceneTimeOfDay = 'dawn' | 'noon' | 'dusk' | 'night'

/** 天气：决定直射光占比、雾、地面与阴影强度 */
export type SceneWeather = 'clear' | 'cloudy' | 'overcast' | 'rain' | 'fog' | 'snow'

/**
 * 场景的环境与灯光。
 *
 * 全部字段可选：旧文档没有这一项时用编辑器默认观感（见 utils/sceneEnvironment.ts）。
 * 只有用户真正调过的字段才需要写进文档，缺省不写。
 * 颜色一律是 `#rrggbb` 字符串，强度是无单位倍数。
 *
 * 新模型把「时段 × 天气」作为主入口；旧的 preset 字段仍然保留，
 * 用于读取改造前保存的场景文档。
 */
export interface SceneEnvironment {
  preset?: SceneEnvironmentPreset
  /** 时段（清晨 / 正午 / 黄昏 / 夜晚） */
  timeOfDay?: SceneTimeOfDay
  /** 天气（晴 / 多云 / 阴 / 雨 / 雾 / 雪） */
  weather?: SceneWeather
  /** 太阳方位角（度，0~360）：0 指向 +Z，顺时针增加 */
  sunAzimuth?: number
  /** 太阳高度角（度，-10~90）：决定影子长度 */
  sunElevation?: number
  /** 天空顶部颜色（`#rrggbb`），与 skyBottom 组成垂直渐变 */
  skyTop?: string
  /** 天空底部颜色（`#rrggbb`） */
  skyBottom?: string
  /** 背景色（`#rrggbb`）：无渐变时的兜底色 */
  background?: string
  fogEnabled?: boolean
  /** 雾色（`#rrggbb`） */
  fogColor?: string
  /** 雾起点（世界单位，米） */
  fogNear?: number
  /** 雾终点（世界单位，米） */
  fogFar?: number
  ambientIntensity?: number
  /** 主光（平行光）强度 */
  sunIntensity?: number
  /** 主光颜色（`#rrggbb`） */
  sunColor?: string
  /** 补光强度 */
  fillIntensity?: number
  /** 轮廓光强度 */
  rimIntensity?: number
  /** 半球光强度 */
  hemisphereIntensity?: number
  /** 阴影浓度（0~1）：阴天/雨天自动变淡 */
  shadowIntensity?: number
  /** 地面颜色（`#rrggbb`） */
  groundColor?: string
  /** 地面粗糙度（0~1）：雨天更光滑 */
  groundRoughness?: number
}

/** 场景文档：可持久化、可分享的场景表示 */
export interface SceneDocument {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  version: 1
  gravity?: { x: number; y: number; z: number }
  /** 场地边长（米）。旧文档没有这一项时按编辑器默认场地处理 */
  worldSize?: number
  /** 初始镜头；旧文档没有这一项时保持编辑器当前机位 */
  camera?: SceneCamera
  /** 环境与灯光；旧文档没有这一项时用编辑器默认观感 */
  environment?: SceneEnvironment
  objects: SceneDocumentObject[]
}

/** 场景索引里的一条（localStorage 的 `scene-index`） */
export interface SceneIndexEntry {
  id: string
  name: string
  createdAt: string
  objectCount: number
}

// ─────────────────────────────────────────────────────────────
// 预设目录（计划 018）
//
// 目录里的预设用的是**纯数据**（不是 Object3D），字段直接对应
// 仿真实验室渲染时需要的东西：形状、位置、缩放、物理参数。
// ─────────────────────────────────────────────────────────────

interface PresetPhysicsConfig {
  type: 'static' | 'dynamic' | 'kinematic'
  mass: number
  friction: number
  restitution: number
}

export interface PresetSceneObject {
  id: string
  /** 几何形状：立方体 / 球体 / 圆柱体 */
  type: 'box' | 'sphere' | 'cylinder'
  name: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  physics: PresetPhysicsConfig
  /** 十六进制颜色，缺省时由渲染层给默认色 */
  color?: number
}

export interface PresetScene {
  name: string
  gravity: { x: number; y: number; z: number }
  objects: PresetSceneObject[]
}

/** 预设目录条目 */
export interface PresetCatalogEntry {
  id: string
  name: string
  description: string
  thumbnail: string
  scene: PresetScene
  /** 实验说明卡：实验目的、观察点与作业题（实验室右栏展示；缺省则不显示该卡） */
  experiment?: {
    purpose: string
    observations: string[]
    /** 作业题：实现边界也写成可动手的题目（如钟摆的摆线约束） */
    assignments?: string[]
  }
}

// 跨组件共享状态一律用 Pinia 的 useXxxStore()，其类型由 store 自动推导。
// 不要在此手写 store 的类型接口——手写签名必然与真实 store 漂移。

// AI 快照里的单个智能体状态
export interface AiAgentState {
  id: string
  position: [number, number, number]
  rotation: [number, number, number]
  velocity: [number, number, number]
  status: 'normal' | 'collided' | 'goal_reached' | 'failed'
  sensors: Record<string, SensorData>
}

// AI 快照里的传感器读数（模块内类型）
interface SensorData {
  type: 'vision' | 'proximity' | 'audio'
  data: unknown // 将 any 改为 unknown
  timestamp: number
}

/** 决策来源：规则式控制器，或外部大模型 */
export type AiDecisionSource = 'rule' | 'llm'

/** 决策那一刻的感知摘要——时间线上回答「它当时看到了什么」 */
export interface AiDecisionPerception {
  /** 感知半径（米，已乘难度系数） */
  awareness: number
  /** 最近障碍物距离（米）；视野内没有障碍物时是 999 */
  nearestObstacleDistance: number
  /** 视野内的障碍物数量 */
  obstaclesInRange: number
  /** 做决策时是否正与障碍物接触 */
  blocked: boolean
}

// AI 代理单步决策
export interface AiDecision {
  agentId: string
  action: 'move' | 'rotate' | 'interact' | 'wait'
  parameters: Record<string, unknown> // 将 any 改为 unknown
  confidence: number
  timestamp: number
  /** 决策发生时的仿真时间（秒）；旧数据没有这个字段 */
  simTime?: number
  /** 决策来源；旧数据没有这个字段，时间线按规则式展示 */
  source?: AiDecisionSource
  /** 决策时的感知摘要；旧数据没有这个字段 */
  perception?: AiDecisionPerception
  /** 智能体名字（决策时的快照）——智能体被删除后时间线仍能显示是谁做的决定 */
  agentName?: string
}

// AI 相关类型（模块内导出，无冲突）
export type { AiEnvironmentSettings }
