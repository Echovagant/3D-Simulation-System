/**
 * 场景环境与灯光的口径：默认值、三套预设、以及外部输入的收敛。
 *
 * 默认值直接取自 `config/scenePresentation.ts`：编辑器视口、渲染页与
 * 保存下来的场景共用同一个「中性」观感，不会出现「编辑器里这样、导出变那样」。
 * 文档里的 environment 是不可信输入，颜色、强度、雾距都要校验与 clamp。
 */
import type { SceneEnvironment, SceneEnvironmentPreset } from '@/types'
import { SCENE_PRESENTATION } from '@/config/scenePresentation'
import { DEFAULT_SCENE_WORLD_SIZE } from '@/config/sceneEditor'

/** 解析后的环境：所有字段都有值，界面与渲染层直接用 */
export interface ResolvedSceneEnvironment {
  preset: SceneEnvironmentPreset
  background: string
  fogEnabled: boolean
  fogColor: string
  fogNear: number
  fogFar: number
  ambientIntensity: number
  sunIntensity: number
  sunColor: string
  fillIntensity: number
  rimIntensity: number
}

const toHex = (value: number): string => `#${value.toString(16).padStart(6, '0')}`

/**
 * 默认环境：对齐现有观感（低饱和冷灰背景 + 暖主光 + 冷补光）。
 * 雾距按默认场地边长换算，与 `applySceneAtmosphere` 的 0.9 / 2.6 倍口径一致。
 */
export const DEFAULT_SCENE_ENVIRONMENT: ResolvedSceneEnvironment = {
  preset: 'neutral',
  background: toHex(SCENE_PRESENTATION.background),
  fogEnabled: true,
  fogColor: toHex(SCENE_PRESENTATION.background),
  fogNear: DEFAULT_SCENE_WORLD_SIZE * SCENE_PRESENTATION.fogNearFactor,
  fogFar: DEFAULT_SCENE_WORLD_SIZE * SCENE_PRESENTATION.fogFarFactor,
  ambientIntensity: SCENE_PRESENTATION.ambientIntensity,
  sunIntensity: SCENE_PRESENTATION.keyIntensity,
  sunColor: toHex(SCENE_PRESENTATION.keyLight),
  fillIntensity: SCENE_PRESENTATION.fillIntensity,
  rimIntensity: SCENE_PRESENTATION.rimIntensity,
}

/** 预设目录（面板按钮的顺序与文案） */
export const SCENE_ENVIRONMENT_PRESETS: ReadonlyArray<{
  id: SceneEnvironmentPreset
  name: string
  description: string
}> = [
  { id: 'neutral', name: '中性', description: '默认冷灰背景与暖主光，建筑/产品展示的稳妥底色' },
  { id: 'studio', name: '工作室', description: '亮背景、无雾、主光偏白，产品棚拍式的干净照明' },
  { id: 'night', name: '夜景', description: '深蓝背景 + 冷主光 + 强轮廓光，夜景与氛围镜头' },
]

const PRESET_VALUES: Record<SceneEnvironmentPreset, SceneEnvironment> = {
  neutral: {},
  studio: {
    background: '#1c222b',
    fogEnabled: false,
    fogColor: '#1c222b',
    ambientIntensity: 0.34,
    sunIntensity: 2.6,
    sunColor: '#ffffff',
    fillIntensity: 1,
    rimIntensity: 0.5,
  },
  night: {
    background: '#070a10',
    fogEnabled: true,
    fogColor: '#070a10',
    fogNear: DEFAULT_SCENE_WORLD_SIZE * 0.6,
    fogFar: DEFAULT_SCENE_WORLD_SIZE * 2.25,
    ambientIntensity: 0.08,
    sunIntensity: 0.9,
    sunColor: '#b9d0ff',
    fillIntensity: 0.35,
    rimIntensity: 1.1,
  },
}

const PRESET_IDS = SCENE_ENVIRONMENT_PRESETS.map((preset) => preset.id)

const isPresetId = (value: unknown): value is SceneEnvironmentPreset =>
  typeof value === 'string' && (PRESET_IDS as string[]).includes(value)

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** 颜色：只接受 `#rrggbb`，统一成小写；其它一律丢弃 */
const readColor = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return HEX_COLOR.test(trimmed) ? trimmed.toLowerCase() : undefined
}

/** 数字：必须是有限数，再收敛到 [min, max] */
const readClamped = (value: unknown, min: number, max: number): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(max, Math.max(min, value))
}

/**
 * 把任意输入收敛成合法的部分环境。
 *
 * 只保留「写对了」的字段：颜色非法、强度非数字、预设不认识都直接丢弃，
 * 交给 `resolveEnvironment` 用默认值补齐，而不是让一个坏字段拖垮整份导入。
 */
export const normalizeSceneEnvironment = (raw: unknown): SceneEnvironment => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}

  const input = raw as Record<string, unknown>
  const environment: SceneEnvironment = {}

  if (isPresetId(input.preset)) environment.preset = input.preset

  const background = readColor(input.background)
  if (background) environment.background = background

  if (typeof input.fogEnabled === 'boolean') environment.fogEnabled = input.fogEnabled

  const fogColor = readColor(input.fogColor)
  if (fogColor) environment.fogColor = fogColor

  const fogNear = readClamped(input.fogNear, 0, 500)
  if (fogNear !== undefined) environment.fogNear = fogNear

  const fogFar = readClamped(input.fogFar, 0, 1000)
  if (fogFar !== undefined) environment.fogFar = fogFar

  const ambientIntensity = readClamped(input.ambientIntensity, 0, 4)
  if (ambientIntensity !== undefined) environment.ambientIntensity = ambientIntensity

  const sunIntensity = readClamped(input.sunIntensity, 0, 6)
  if (sunIntensity !== undefined) environment.sunIntensity = sunIntensity

  const sunColor = readColor(input.sunColor)
  if (sunColor) environment.sunColor = sunColor

  const fillIntensity = readClamped(input.fillIntensity, 0, 4)
  if (fillIntensity !== undefined) environment.fillIntensity = fillIntensity

  const rimIntensity = readClamped(input.rimIntensity, 0, 4)
  if (rimIntensity !== undefined) environment.rimIntensity = rimIntensity

  return environment
}

/** 把部分环境补齐成完整环境；雾距顺序不合法时把 far 推到 near 之后 */
export const resolveEnvironment = (partial?: SceneEnvironment | null): ResolvedSceneEnvironment => {
  const normalized = normalizeSceneEnvironment(partial ?? {})
  const resolved: ResolvedSceneEnvironment = { ...DEFAULT_SCENE_ENVIRONMENT, ...normalized }
  if (resolved.fogFar <= resolved.fogNear) resolved.fogFar = resolved.fogNear + 1
  return resolved
}

/** 取某个预设的完整环境值 */
export const getEnvironmentPresetValues = (
  preset: SceneEnvironmentPreset,
): ResolvedSceneEnvironment => resolveEnvironment({ ...PRESET_VALUES[preset], preset })

/** 是否等于默认观感（保存场景时据此决定要不要写 environment，缺省不写） */
export const isDefaultSceneEnvironment = (environment?: SceneEnvironment | null): boolean => {
  const resolved = resolveEnvironment(environment)
  const keys = Object.keys(DEFAULT_SCENE_ENVIRONMENT) as Array<
    keyof ResolvedSceneEnvironment
  >
  return keys.every((key) => resolved[key] === DEFAULT_SCENE_ENVIRONMENT[key])
}

/**
 * 只取与默认观感不同的字段（写文档用）。
 *
 * 写「差异」而不是整份补齐值：默认雾距是按默认场地换算的，整份写进文档
 * 会把雾距钉死；只写用户真改过的字段，加载时其余仍按默认规则走。
 */
export const diffSceneEnvironment = (
  environment?: SceneEnvironment | null,
): SceneEnvironment => {
  const resolved = resolveEnvironment(environment)
  const patch: SceneEnvironment = {}
  const keys = Object.keys(DEFAULT_SCENE_ENVIRONMENT) as Array<
    keyof ResolvedSceneEnvironment
  >
  for (const key of keys) {
    if (resolved[key] !== DEFAULT_SCENE_ENVIRONMENT[key]) {
      ;(patch as Record<string, unknown>)[key] = resolved[key]
    }
  }
  return patch
}
