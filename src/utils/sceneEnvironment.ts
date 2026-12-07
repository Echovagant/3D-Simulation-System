/**
 * 场景环境与灯光的口径：默认值、旧预设、时段 × 天气，以及外部输入的收敛。
 *
 * 默认值直接取自 `config/scenePresentation.ts`：编辑器视口、渲染页与
 * 保存下来的场景共用同一个「中性」观感，不会出现「编辑器里这样、导出变那样」。
 * 文档里的 environment 是不可信输入，颜色、强度、雾距都要校验与 clamp。
 *
 * 新模型以「时段 × 天气」为主入口：
 * - 时段决定太阳高度/方位、色温与天空底色；
 * - 天气决定直射光占比、环境光补偿、雾、地面粗糙度与阴影浓度。
 * 旧的 neutral / studio / night 预设仍然保留，用于读取改造前的场景文档。
 */
import type {
  SceneEnvironment,
  SceneEnvironmentPreset,
  SceneTimeOfDay,
  SceneWeather,
} from '@/types'
import { SCENE_PRESENTATION } from '@/config/scenePresentation'
import { DEFAULT_SCENE_WORLD_SIZE } from '@/config/sceneEditor'

/** 解析后的环境：所有字段都有值，界面与渲染层直接用 */
export interface ResolvedSceneEnvironment {
  preset: SceneEnvironmentPreset
  timeOfDay: SceneTimeOfDay
  weather: SceneWeather
  background: string
  skyTop: string
  skyBottom: string
  fogEnabled: boolean
  fogColor: string
  fogNear: number
  fogFar: number
  ambientIntensity: number
  sunIntensity: number
  sunColor: string
  sunAzimuth: number
  sunElevation: number
  fillIntensity: number
  rimIntensity: number
  hemisphereIntensity: number
  shadowIntensity: number
  groundColor: string
  groundRoughness: number
}

const toHex = (value: number): string => `#${value.toString(16).padStart(6, '0')}`

/**
 * 默认环境：对齐现有观感（低饱和冷灰背景 + 暖主光 + 冷补光）。
 * 雾距按默认场地边长换算，与 `applySceneAtmosphere` 的 0.9 / 2.6 倍口径一致。
 */
export const DEFAULT_SCENE_ENVIRONMENT: ResolvedSceneEnvironment = {
  preset: 'neutral',
  timeOfDay: 'noon',
  weather: 'clear',
  background: toHex(SCENE_PRESENTATION.background),
  skyTop: '#1d2836',
  skyBottom: '#0a0e13',
  fogEnabled: true,
  fogColor: toHex(SCENE_PRESENTATION.background),
  fogNear: DEFAULT_SCENE_WORLD_SIZE * SCENE_PRESENTATION.fogNearFactor,
  fogFar: DEFAULT_SCENE_WORLD_SIZE * SCENE_PRESENTATION.fogFarFactor,
  ambientIntensity: SCENE_PRESENTATION.ambientIntensity,
  sunIntensity: SCENE_PRESENTATION.keyIntensity,
  sunColor: toHex(SCENE_PRESENTATION.keyLight),
  sunAzimuth: 135,
  sunElevation: 55,
  fillIntensity: SCENE_PRESENTATION.fillIntensity,
  rimIntensity: SCENE_PRESENTATION.rimIntensity,
  hemisphereIntensity: SCENE_PRESENTATION.hemiIntensity,
  shadowIntensity: 1,
  groundColor: toHex(SCENE_PRESENTATION.groundColor),
  groundRoughness: SCENE_PRESENTATION.groundRoughness,
}

/** 旧的预设目录：仅用于读取改造前的文档与测试 */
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
    preset: 'night',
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

/** 时段目录（面板按钮的顺序与文案） */
export const SCENE_TIME_PRESETS: ReadonlyArray<{
  id: SceneTimeOfDay
  name: string
  description: string
}> = [
  { id: 'dawn', name: '清晨', description: '低角度暖光、长阴影，天空从深蓝过渡到暖橙' },
  { id: 'noon', name: '正午', description: '高角度白光、短阴影，最接近中性棚拍' },
  { id: 'dusk', name: '黄昏', description: '低角度橙红光、长阴影，天空偏紫' },
  { id: 'night', name: '夜晚', description: '冷色月光、弱直射光、强轮廓光' },
]

/** 天气目录 */
export const SCENE_WEATHER_PRESETS: ReadonlyArray<{
  id: SceneWeather
  name: string
  description: string
}> = [
  { id: 'clear', name: '晴', description: '直射光完整、阴影清晰' },
  { id: 'cloudy', name: '多云', description: '直射光减弱、阴影变淡' },
  { id: 'overcast', name: '阴', description: '几乎无直射光，环境光托底' },
  { id: 'rain', name: '雨', description: '灰暗天空、浓雾、地面更光滑' },
  { id: 'fog', name: '雾', description: '低能见度，远场提前退场' },
  { id: 'snow', name: '雪', description: '白色天空、积雪地面与慢速飘雪' },
]

const TIME_VALUES: Record<SceneTimeOfDay, ResolvedSceneEnvironment> = {
  dawn: {
    ...DEFAULT_SCENE_ENVIRONMENT,
    timeOfDay: 'dawn',
    sunAzimuth: 100,
    sunElevation: 12,
    sunColor: '#ffd2a1',
    sunIntensity: 1.6,
    ambientIntensity: 0.3,
    fillIntensity: 0.6,
    rimIntensity: 0.7,
    hemisphereIntensity: 0.5,
    skyTop: '#2a3a55',
    skyBottom: '#d9a066',
    fogColor: '#c9a07a',
    fogNear: 45,
    fogFar: 130,
    groundColor: '#3a3630',
    groundRoughness: 0.92,
    shadowIntensity: 1,
  },
  noon: {
    ...DEFAULT_SCENE_ENVIRONMENT,
    timeOfDay: 'noon',
    sunAzimuth: 135,
    sunElevation: 55,
    sunColor: '#fff1dc',
    sunIntensity: 2.0,
    ambientIntensity: 0.16,
    fillIntensity: 0.65,
    rimIntensity: 0.7,
    hemisphereIntensity: 0.55,
    skyTop: '#1d2836',
    skyBottom: '#0a0e13',
    groundColor: '#2b333d',
    groundRoughness: 0.94,
    shadowIntensity: 1,
  },
  dusk: {
    ...DEFAULT_SCENE_ENVIRONMENT,
    timeOfDay: 'dusk',
    sunAzimuth: 245,
    sunElevation: 8,
    sunColor: '#ff9a5a',
    sunIntensity: 1.5,
    ambientIntensity: 0.24,
    fillIntensity: 0.5,
    rimIntensity: 1.0,
    hemisphereIntensity: 0.5,
    skyTop: '#2a1e3f',
    skyBottom: '#e0703c',
    fogColor: '#b06a4e',
    fogNear: 40,
    fogFar: 120,
    groundColor: '#3a302c',
    groundRoughness: 0.92,
    shadowIntensity: 1,
  },
  night: {
    ...DEFAULT_SCENE_ENVIRONMENT,
    timeOfDay: 'night',
    sunAzimuth: 200,
    sunElevation: 35,
    sunColor: '#b9d0ff',
    sunIntensity: 0.55,
    ambientIntensity: 0.08,
    fillIntensity: 0.35,
    rimIntensity: 1.15,
    hemisphereIntensity: 0.4,
    skyTop: '#05070d',
    skyBottom: '#0b1220',
    fogColor: '#070a10',
    fogNear: 24,
    fogFar: 90,
    groundColor: '#20262e',
    groundRoughness: 0.96,
    shadowIntensity: 0.6,
  },
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** 颜色按比例压暗：坏天气在夜晚也要看起来像夜晚 */
const scaleHex = (hex: string, factor: number): string => {
  const value = Number.parseInt(hex.slice(1), 16)
  const r = clamp(Math.round(((value >> 16) & 0xff) * factor), 0, 255)
  const g = clamp(Math.round(((value >> 8) & 0xff) * factor), 0, 255)
  const b = clamp(Math.round((value & 0xff) * factor), 0, 255)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/** 不同时段的基础亮度：坏天气的灰色天空要按时段压暗 */
const TIME_BRIGHTNESS: Record<SceneTimeOfDay, number> = {
  dawn: 0.8,
  noon: 1,
  dusk: 0.65,
  night: 0.25,
}

/** 在时段基础上叠加天气修正 */
const applyWeather = (
  base: ResolvedSceneEnvironment,
  weather: SceneWeather,
): ResolvedSceneEnvironment => {
  if (weather === 'clear') return { ...base, weather }
  const brightness = TIME_BRIGHTNESS[base.timeOfDay]

  if (weather === 'cloudy') {
    return {
      ...base,
      weather,
      sunIntensity: base.sunIntensity * 0.7,
      ambientIntensity: base.ambientIntensity + 0.06,
      shadowIntensity: base.shadowIntensity * 0.7,
      hemisphereIntensity: base.hemisphereIntensity * 1.05,
      fogNear: base.fogNear * 0.95,
      fogFar: base.fogFar * 1.05,
    }
  }

  if (weather === 'overcast') {
    return {
      ...base,
      weather,
      sunIntensity: base.sunIntensity * 0.35,
      ambientIntensity: base.ambientIntensity + 0.16,
      fillIntensity: base.fillIntensity + 0.1,
      rimIntensity: base.rimIntensity * 0.6,
      hemisphereIntensity: base.hemisphereIntensity * 0.9,
      shadowIntensity: base.shadowIntensity * 0.25,
      skyTop: scaleHex('#39424d', brightness),
      skyBottom: scaleHex('#1a1f25', brightness),
      fogColor: scaleHex('#39424d', brightness),
      fogNear: base.fogNear * 0.85,
      fogFar: base.fogFar * 0.95,
    }
  }

  if (weather === 'rain') {
    return {
      ...base,
      weather,
      sunIntensity: base.sunIntensity * 0.25,
      ambientIntensity: base.ambientIntensity + 0.18,
      fillIntensity: base.fillIntensity + 0.12,
      rimIntensity: base.rimIntensity * 0.5,
      hemisphereIntensity: base.hemisphereIntensity * 0.95,
      shadowIntensity: base.shadowIntensity * 0.15,
      skyTop: scaleHex('#2a323b', brightness),
      skyBottom: scaleHex('#141920', brightness),
      fogColor: scaleHex('#2a323b', brightness),
      fogNear: 16,
      fogFar: 70,
      groundRoughness: 0.6,
    }
  }

  if (weather === 'snow') {
    return {
      ...base,
      weather,
      sunIntensity: base.sunIntensity * 0.3,
      ambientIntensity: base.ambientIntensity + 0.18,
      fillIntensity: base.fillIntensity + 0.12,
      rimIntensity: base.rimIntensity * 0.5,
      hemisphereIntensity: base.hemisphereIntensity * 0.95,
      shadowIntensity: base.shadowIntensity * 0.15,
      skyTop: scaleHex('#8a949c', brightness),
      skyBottom: scaleHex('#4a555e', brightness),
      fogColor: scaleHex('#8a949c', brightness),
      fogNear: 14,
      fogFar: 60,
      groundColor: '#8a949c',
      groundRoughness: 0.95,
    }
  }

  // fog
  return {
    ...base,
    weather,
    sunIntensity: base.sunIntensity * 0.45,
    ambientIntensity: base.ambientIntensity + 0.12,
    fillIntensity: base.fillIntensity + 0.1,
    rimIntensity: base.rimIntensity * 0.4,
    hemisphereIntensity: base.hemisphereIntensity * 1.1,
    shadowIntensity: base.shadowIntensity * 0.2,
    skyTop: scaleHex('#4a525a', brightness),
    skyBottom: scaleHex('#2a3036', brightness),
    fogColor: scaleHex('#4a525a', brightness),
    fogNear: 10,
    fogFar: 45,
  }
}

/** 取某个「时段 × 天气」的完整环境值 */
export const getTimeWeatherValues = (
  timeOfDay: SceneTimeOfDay,
  weather: SceneWeather,
): ResolvedSceneEnvironment => applyWeather(TIME_VALUES[timeOfDay], weather)

const PRESET_IDS = SCENE_ENVIRONMENT_PRESETS.map((preset) => preset.id)
const TIME_IDS = SCENE_TIME_PRESETS.map((item) => item.id)
const WEATHER_IDS = SCENE_WEATHER_PRESETS.map((item) => item.id)

const isPresetId = (value: unknown): value is SceneEnvironmentPreset =>
  typeof value === 'string' && (PRESET_IDS as string[]).includes(value)
const isTimeId = (value: unknown): value is SceneTimeOfDay =>
  typeof value === 'string' && (TIME_IDS as string[]).includes(value)
const isWeatherId = (value: unknown): value is SceneWeather =>
  typeof value === 'string' && (WEATHER_IDS as string[]).includes(value)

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
  if (isTimeId(input.timeOfDay)) environment.timeOfDay = input.timeOfDay
  if (isWeatherId(input.weather)) environment.weather = input.weather

  const background = readColor(input.background)
  if (background) environment.background = background

  const skyTop = readColor(input.skyTop)
  if (skyTop) environment.skyTop = skyTop

  const skyBottom = readColor(input.skyBottom)
  if (skyBottom) environment.skyBottom = skyBottom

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

  const sunAzimuth = readClamped(input.sunAzimuth, 0, 360)
  if (sunAzimuth !== undefined) environment.sunAzimuth = sunAzimuth

  const sunElevation = readClamped(input.sunElevation, -10, 90)
  if (sunElevation !== undefined) environment.sunElevation = sunElevation

  const fillIntensity = readClamped(input.fillIntensity, 0, 4)
  if (fillIntensity !== undefined) environment.fillIntensity = fillIntensity

  const rimIntensity = readClamped(input.rimIntensity, 0, 4)
  if (rimIntensity !== undefined) environment.rimIntensity = rimIntensity

  const hemisphereIntensity = readClamped(input.hemisphereIntensity, 0, 4)
  if (hemisphereIntensity !== undefined) {
    environment.hemisphereIntensity = hemisphereIntensity
  }

  const shadowIntensity = readClamped(input.shadowIntensity, 0, 1)
  if (shadowIntensity !== undefined) environment.shadowIntensity = shadowIntensity

  const groundColor = readColor(input.groundColor)
  if (groundColor) environment.groundColor = groundColor

  const groundRoughness = readClamped(input.groundRoughness, 0, 1)
  if (groundRoughness !== undefined) environment.groundRoughness = groundRoughness

  return environment
}

/**
 * 把部分环境补齐成完整环境；雾距顺序不合法时把 far 推到 near 之后。
 *
 * 只写 `timeOfDay` / `weather` / `preset` 的旧文档也能得到完整观感：
 * 先按「时段 × 天气」或旧预设取一份基准，再用显式字段覆盖。
 */
export const resolveEnvironment = (partial?: SceneEnvironment | null): ResolvedSceneEnvironment => {
  const normalized = normalizeSceneEnvironment(partial ?? {})

  let base = DEFAULT_SCENE_ENVIRONMENT
  if (normalized.timeOfDay || normalized.weather) {
    base = getTimeWeatherValues(normalized.timeOfDay ?? 'noon', normalized.weather ?? 'clear')
  } else if (normalized.preset) {
    base = getEnvironmentPresetValues(normalized.preset)
  }

  const resolved: ResolvedSceneEnvironment = { ...base, ...normalized }
  if (resolved.fogFar <= resolved.fogNear) resolved.fogFar = resolved.fogNear + 1
  return resolved
}

/** 取某个旧预设的完整环境值 */
export const getEnvironmentPresetValues = (
  preset: SceneEnvironmentPreset,
): ResolvedSceneEnvironment => {
  const values = { ...PRESET_VALUES[preset], preset }
  // 旧预设与时段/天气对齐，避免夜景文档仍按正午的太阳角度打光
  if (preset === 'night') {
    return resolveEnvironment({ ...getTimeWeatherValues('night', 'clear'), ...values })
  }
  if (preset === 'studio') {
    return resolveEnvironment({ ...getTimeWeatherValues('noon', 'overcast'), ...values })
  }
  return resolveEnvironment({ ...getTimeWeatherValues('noon', 'clear'), ...values })
}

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
