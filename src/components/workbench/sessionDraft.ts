/**
 * 新建会话表单 ⇄ 请求体。
 *
 * 表单里是给普通人填的字段（物体、位置、尺寸、目标点），发出去的是后端认的
 * 场景文档 + 会话参数（JSON）。两边的互转规则只写在这里：纯函数，可单测。
 *
 * 字段口径以 backend/app/services/simulator.py 的 build_world 为准（实查）：
 * - cube / sphere / ramp / model 四种类型能参与仿真，可以在表单里编辑；
 *   灯光、相机等后端会跳过的物体原样带着，不参与仿真；
 * - 尺寸就是 scale（米）；质量不填就不写进文档，后端按体积与默认密度算
 *   （力上限 = 30 × 质量）；
 * - 物体的摩擦 / 弹性不填就不写，沿用全局参数或引擎默认值。
 *
 * 表单没露出来的字段（旋转、颜色、模型的碰撞数据、文档的镜头与环境……）
 * 放在 extra 里原样保留，创建时带回文档——从别处导入的场景不会被这里改坏。
 */
import type { GymAgentSpec, GymSessionCreateInput } from '@/services/api/gymWorkbench'

/** 能在表单里编辑几何的类型 */
export type DraftType = 'cube' | 'sphere' | 'ramp' | 'model'

/**
 * 物体在任务里的角色：
 * agent   受控智能体，有力上限、有自己的目标点
 * dynamic 会被撞动的动态物体，不受控
 * static  固定不动的障碍
 * keep    导入时就是运动学刚体，物理描述原样带回
 */
export type DraftRole = 'agent' | 'dynamic' | 'static' | 'keep'

export interface Vec3Text {
  x: string
  y: string
  z: string
}

export interface SessionObjectDraft {
  /** 列表渲染用的 key，不进文档 */
  key: string
  uuid: string
  name: string
  type: DraftType
  role: DraftRole
  position: Vec3Text
  scale: Vec3Text
  /** 质量（kg）；空 = 不写进文档 */
  mass: string
  /** 摩擦 / 弹性（0~1）；空 = 不写进文档 */
  friction: string
  restitution: string
  /** 目标点；只有智能体用 */
  target: { x: string; z: string }
  extra: Record<string, unknown>
  physicsExtra: Record<string, unknown>
}

/** 全局物理参数；空 = 不写这个键，用后端默认值 */
export interface SessionParamsDraft {
  gravityY: string
  friction: string
  restitution: string
  dt: string
  initialVelocityY: string
}

/** 不参与仿真的物体（灯光、相机等），创建时原样带回文档 */
export interface InactiveObject {
  key: string
  label: string
  raw: Record<string, unknown>
}

export interface SessionDraft {
  /** 场景名称 */
  name: string
  /** 回合上限 */
  maxSteps: string
  objects: SessionObjectDraft[]
  inactive: InactiveObject[]
  params: SessionParamsDraft
  /** 文档里除了 name / objects 之外的字段（id、镜头、环境……） */
  extra: Record<string, unknown>
}

export const DRAFT_TYPE_LABELS: Record<DraftType, string> = {
  cube: '立方体',
  sphere: '球体',
  ramp: '斜坡',
  model: '模型',
}

export const DRAFT_ROLE_LABELS: Record<DraftRole, string> = {
  agent: '智能体',
  dynamic: '动态物体',
  static: '障碍物',
  keep: '运动学（原样）',
}

const SIMULATABLE_TYPES: readonly string[] = ['cube', 'sphere', 'ramp', 'model']
/** 由 scale 推出来的几何字段：基础体导入时丢掉，尺寸只认 scale */
const DERIVED_GEOMETRY_KEYS: readonly string[] = ['halfExtents', 'radius', 'height']
const OBJECT_TOP_LEVEL_KEYS: readonly string[] = ['uuid', 'type', 'name', 'position', 'scale', 'physics']
/** 后端 GymSessionCreateRequest.max_steps 的取值范围 */
export const MAX_STEPS_RANGE = { min: 1, max: 10000 } as const
/** 力上限（牛）= 这个数 × 质量，与后端 simulator.MAX_ACCELERATION 同一口径 */
export const FORCE_PER_KG = 30

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isDraftType = (value: unknown): value is DraftType =>
  typeof value === 'string' && SIMULATABLE_TYPES.includes(value)

const toNumber = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

/** 数字转文本时去掉浮点噪声（0.30000000000000004 → 0.3） */
const numText = (value: number): string => String(Number(value.toPrecision(12)))

const optionalNumText = (value: unknown): string =>
  typeof value === 'number' && Number.isFinite(value) ? numText(value) : ''

const vec3Text = (raw: unknown, fallback: number): Vec3Text => {
  const source = isRecord(raw) ? raw : {}
  return {
    x: numText(toNumber(source.x, fallback)),
    y: numText(toNumber(source.y, fallback)),
    z: numText(toNumber(source.z, fallback)),
  }
}

/** 文本 → 数字：null = 留空，undefined = 不是数字 */
const parseOptional = (text: string): number | null | undefined => {
  const trimmed = text.trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

const parseRequired = (text: string): number | undefined => {
  const value = parseOptional(text)
  return value === null ? undefined : value
}

const uniqueUuid = (wanted: string, used: Set<string>): string => {
  const base = wanted || 'object'
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) candidate = `${base}-${suffix++}`
  used.add(candidate)
  return candidate
}

export const defaultParams = (): SessionParamsDraft => ({
  gravityY: '',
  friction: '',
  restitution: '',
  dt: '',
  initialVelocityY: '',
})

const makeObject = (
  fields: Partial<SessionObjectDraft> & Pick<SessionObjectDraft, 'key' | 'uuid' | 'type' | 'role'>,
): SessionObjectDraft => ({
  name: '',
  position: { x: '0', y: '1', z: '0' },
  scale: { x: '1', y: '1', z: '1' },
  mass: '',
  friction: '',
  restitution: '',
  target: { x: '0', z: '0' },
  extra: {},
  physicsExtra: {},
  ...fields,
})

/** 新建一个物体：标识自动编号，落点在地面上方 */
export const createObjectDraft = (type: DraftType, usedUuids: ReadonlySet<string>): SessionObjectDraft => {
  const uuid = uniqueUuid(type === 'cube' ? 'object' : type, new Set(usedUuids))
  return makeObject({
    key: `obj-${uuid}`,
    uuid,
    type,
    role: 'dynamic',
    name: '',
  })
}

/** 默认演示：一个 1 kg 的立方体智能体，目标在 +X 方向 3 米 */
export const createSoloDraft = (): SessionDraft => ({
  name: '工作台演示场景',
  maxSteps: '300',
  objects: [
    makeObject({
      key: 'obj-agent-1',
      uuid: 'agent-1',
      type: 'cube',
      role: 'agent',
      name: '智能体',
      mass: '1',
      friction: '0.5',
      restitution: '0.2',
      target: { x: '3', z: '0' },
    }),
  ],
  inactive: [],
  params: defaultParams(),
  extra: {},
})

/** 双智能体示例：两个 1 kg 立方体，一个朝 +X、一个朝 -X */
export const createTeamDraft = (): SessionDraft => ({
  name: '双智能体演示场景',
  maxSteps: '300',
  objects: [
    makeObject({
      key: 'obj-agent-1',
      uuid: 'agent-1',
      type: 'cube',
      role: 'agent',
      name: '甲',
      position: { x: '-1', y: '1', z: '0' },
      mass: '1',
      friction: '0.5',
      restitution: '0.2',
      target: { x: '4', z: '0' },
    }),
    makeObject({
      key: 'obj-agent-2',
      uuid: 'agent-2',
      type: 'cube',
      role: 'agent',
      name: '乙',
      position: { x: '1', y: '1', z: '0' },
      mass: '1',
      friction: '0.5',
      restitution: '0.2',
      target: { x: '-4', z: '0' },
    }),
  ],
  inactive: [],
  params: defaultParams(),
  extra: {},
})

export interface SessionImportInput {
  scene: unknown
  /** 受控物体清单（uuid 必须与场景一致）；不给时把第一个能动的物体当作智能体 */
  agents?: ReadonlyArray<{ uuid: string; target: { x: number; z: number } }>
  /** 不给 agents 时，智能体的目标点；缺省 (5, 0)，与后端默认一致 */
  target?: { x: number; z: number }
  maxSteps?: number
}

export interface SessionImportResult {
  draft: SessionDraft
  /** 导入时被忽略或改写的地方，如实告诉用户 */
  warnings: string[]
}

const OTHER_TYPE_LABELS: Record<string, string> = {
  light: '灯光',
  camera: '相机',
  primitive: '图元',
}

const roleOf = (physicsType: unknown, isAgent: boolean): DraftRole => {
  if (isAgent) return 'agent'
  if (physicsType === 'static') return 'static'
  if (physicsType === 'kinematic') return 'keep'
  // 动态物体，或没写物理的物体（后端按动态跑）
  return 'dynamic'
}

/** 把一个能仿真的物体折成表单行 */
const importObject = (
  raw: Record<string, unknown>,
  uuid: string,
  type: DraftType,
  index: number,
  agentTarget: { x: number; z: number } | undefined,
): SessionObjectDraft => {
  const physics = isRecord(raw.physics) ? raw.physics : {}
  const role = roleOf(physics.type, agentTarget !== undefined)
  const physicsExtra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(physics)) {
    // 这几个键由表单的角色 / 质量 / 摩擦 / 弹性字段接管
    if (role !== 'keep' && ['type', 'mass', 'friction', 'restitution'].includes(key)) continue
    if (type !== 'model' && DERIVED_GEOMETRY_KEYS.includes(key)) continue
    physicsExtra[key] = value
  }
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!OBJECT_TOP_LEVEL_KEYS.includes(key)) extra[key] = value
  }

  return makeObject({
    key: `obj-${index}`,
    uuid,
    type,
    role,
    name: typeof raw.name === 'string' ? raw.name : '',
    position: vec3Text(raw.position, 0),
    scale: vec3Text(raw.scale, 1),
    mass: role === 'keep' ? '' : optionalNumText(physics.mass),
    friction: role === 'keep' ? '' : optionalNumText(physics.friction),
    restitution: role === 'keep' ? '' : optionalNumText(physics.restitution),
    target: agentTarget
      ? { x: numText(agentTarget.x), z: numText(agentTarget.z) }
      : { x: '0', z: '0' },
    extra,
    physicsExtra,
  })
}

/** 场景文档 → 表单。拿不准的内容不丢：改写不了的原样放进 inactive / extra */
export const draftFromScene = (input: SessionImportInput): SessionImportResult => {
  const scene = isRecord(input.scene) ? input.scene : {}
  const rawObjects = Array.isArray(scene.objects) ? scene.objects : []
  const warnings: string[] = []

  const agentTargets = new Map<string, { x: number; z: number }>()
  for (const item of input.agents ?? []) {
    if (
      typeof item?.uuid !== 'string' ||
      !item.target ||
      !Number.isFinite(item.target.x) ||
      !Number.isFinite(item.target.z)
    ) {
      warnings.push('智能体清单里有一项缺 uuid 或目标点，已忽略')
      continue
    }
    agentTargets.set(item.uuid, { x: item.target.x, z: item.target.z })
  }
  const fallbackTarget = input.target ?? { x: 5, z: 0 }

  const usedUuids = new Set<string>()
  const objects: SessionObjectDraft[] = []
  const inactive: InactiveObject[] = []
  let fallbackAgentAssigned = false

  rawObjects.forEach((raw, index) => {
    if (!isRecord(raw)) {
      warnings.push(`第 ${index + 1} 个物体不是对象，已跳过`)
      return
    }
    const uuid = uniqueUuid(typeof raw.uuid === 'string' ? raw.uuid.trim() : '', usedUuids)
    const type = typeof raw.type === 'string' ? raw.type : ''
    const displayName = typeof raw.name === 'string' && raw.name.trim() ? raw.name : uuid
    if (!isDraftType(type)) {
      inactive.push({
        key: `skip-${index}`,
        label: `${displayName}（${OTHER_TYPE_LABELS[type] ?? (type || '未知类型')}）`,
        raw,
      })
      return
    }
    const draft = importObject(raw, uuid, type, index, agentTargets.get(uuid))
    // 没给智能体清单：把第一个能动的物体当作智能体，与后端的缺省选法一致
    if (
      (input.agents?.length ?? 0) === 0 &&
      !fallbackAgentAssigned &&
      draft.role === 'dynamic'
    ) {
      draft.role = 'agent'
      draft.target = { x: numText(fallbackTarget.x), z: numText(fallbackTarget.z) }
      fallbackAgentAssigned = true
    }
    objects.push(draft)
  })

  for (const uuid of agentTargets.keys()) {
    if (!objects.some((object) => object.uuid === uuid)) {
      warnings.push(`智能体 ${uuid} 在场景里没有对应物体，已忽略`)
    }
  }

  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(scene)) {
    if (key !== 'objects' && key !== 'name') extra[key] = value
  }
  const maxSteps = toNumber(input.maxSteps, 300)

  return {
    draft: {
      name: typeof scene.name === 'string' ? scene.name : '',
      maxSteps: String(Math.min(MAX_STEPS_RANGE.max, Math.max(MAX_STEPS_RANGE.min, Math.round(maxSteps)))),
      objects,
      inactive,
      params: defaultParams(),
      extra,
    },
    warnings,
  }
}

/** 粘贴 JSON 导入：接受场景文档，也接受这里「将发送的 JSON」（里面包着一层 scene） */
export const importSessionJson = (
  text: string,
): { ok: true; result: SessionImportResult } | { ok: false; error: string } => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, error: '这段文本不是合法的 JSON' }
  }
  if (!isRecord(parsed)) return { ok: false, error: '要粘贴一个 JSON 对象（场景文档）' }

  const wrapsScene = isRecord(parsed.scene) && !Array.isArray(parsed.objects)
  const source: SessionImportInput = wrapsScene
    ? {
        scene: parsed.scene,
        agents: Array.isArray(parsed.agents) ? (parsed.agents as SessionImportInput['agents']) : undefined,
        target: isRecord(parsed.target) ? { x: toNumber(parsed.target.x, 0), z: toNumber(parsed.target.z, 0) } : undefined,
        maxSteps: toNumber(parsed.maxSteps, 300),
      }
    : { scene: parsed }

  if (!Array.isArray((source.scene as Record<string, unknown>).objects)) {
    return { ok: false, error: '这不是一份场景文档：里面要有 objects 列表' }
  }
  return { ok: true, result: draftFromScene(source) }
}

export type SessionBuildResult =
  | { ok: true; input: GymSessionCreateInput }
  | { ok: false; error: string }

const fail = (error: string): SessionBuildResult => ({ ok: false, error })

interface ParamRule {
  key: keyof SessionParamsDraft
  label: string
  /** 返回错误文案；合法时返回 null */
  check: (value: number) => string | null
}

const PARAM_RULES: ParamRule[] = [
  { key: 'gravityY', label: '重力', check: () => null },
  {
    key: 'friction',
    label: '全局摩擦',
    check: (value) => (value < 0 || value > 1 ? '全局摩擦要在 0 到 1 之间' : null),
  },
  {
    key: 'restitution',
    label: '全局弹性',
    check: (value) => (value < 0 || value > 1 ? '全局弹性要在 0 到 1 之间' : null),
  },
  {
    key: 'dt',
    label: '时间步长',
    check: (value) => (value <= 0 ? '时间步长要大于 0' : null),
  },
  { key: 'initialVelocityY', label: '初始竖直速度', check: () => null },
]

/** 全局参数：只写填了的键 */
const buildParams = (params: SessionParamsDraft): { params?: Record<string, unknown>; error?: string } => {
  const output: Record<string, unknown> = {}
  for (const rule of PARAM_RULES) {
    const value = parseOptional(params[rule.key])
    if (value === undefined) return { error: `${rule.label}要填数字（留空表示用默认值）` }
    if (value === null) continue
    const problem = rule.check(value)
    if (problem) return { error: problem }
    output[rule.key] = value
  }
  return Object.keys(output).length ? { params: output } : {}
}

const unitProblem = (value: number | null | undefined, label: string): string | null => {
  if (value === undefined) return `${label}要填数字（0 到 1，留空表示不单独设置）`
  if (value !== null && (value < 0 || value > 1)) return `${label}要在 0 到 1 之间`
  return null
}

/** 表单 → 请求体。有问题时返回第一处错误的说明，不发请求 */
export const buildSessionRequest = (draft: SessionDraft): SessionBuildResult => {
  const objects: Array<Record<string, unknown>> = []
  const agents: GymAgentSpec[] = []
  const usedUuids = new Set<string>()

  for (const [index, object] of draft.objects.entries()) {
    const label = `「${object.name.trim() || DRAFT_TYPE_LABELS[object.type]}」`
    const uuid = object.uuid.trim()
    if (!uuid) return fail(`第 ${index + 1} 个物体缺少标识`)
    if (usedUuids.has(uuid)) return fail(`${label}的标识与另一个物体重复`)
    usedUuids.add(uuid)

    const position = {
      x: parseRequired(object.position.x),
      y: parseRequired(object.position.y),
      z: parseRequired(object.position.z),
    }
    if (position.x === undefined || position.y === undefined || position.z === undefined) {
      return fail(`${label}的位置要填数字`)
    }
    const scale = {
      x: parseRequired(object.scale.x),
      y: parseRequired(object.scale.y),
      z: parseRequired(object.scale.z),
    }
    if (scale.x === undefined || scale.y === undefined || scale.z === undefined) {
      return fail(`${label}的尺寸要填数字`)
    }
    if (scale.x <= 0 || scale.y <= 0 || scale.z <= 0) return fail(`${label}的尺寸要大于 0`)

    const physics: Record<string, unknown> = { ...object.physicsExtra }
    if (object.role !== 'keep') {
      physics.type = object.role === 'static' ? 'static' : 'dynamic'
      // 导入时带着的质量照原样写回（后端对静态刚体不读它，但文档里本来就有）
      const mass = parseOptional(object.mass)
      if (mass === undefined) return fail(`${label}的质量要填数字（留空表示按体积算）`)
      if (mass !== null) {
        if (mass <= 0) return fail(`${label}的质量要大于 0`)
        physics.mass = mass
      }
      const friction = parseOptional(object.friction)
      const frictionProblem = unitProblem(friction, `${label}的摩擦`)
      if (frictionProblem) return fail(frictionProblem)
      if (friction !== null) physics.friction = friction
      const restitution = parseOptional(object.restitution)
      const restitutionProblem = unitProblem(restitution, `${label}的弹性`)
      if (restitutionProblem) return fail(restitutionProblem)
      if (restitution !== null) physics.restitution = restitution
    }

    const { rotation, ...restExtra } = object.extra
    objects.push({
      uuid,
      type: object.type,
      name: object.name.trim() || DRAFT_TYPE_LABELS[object.type],
      position,
      rotation: isRecord(rotation) ? rotation : { x: 0, y: 0, z: 0 },
      scale,
      ...restExtra,
      physics,
    })

    if (object.role === 'agent') {
      const targetX = parseRequired(object.target.x)
      const targetZ = parseRequired(object.target.z)
      if (targetX === undefined || targetZ === undefined) return fail(`${label}的目标点要填数字`)
      agents.push({ uuid, target: { x: targetX, z: targetZ } })
    }
  }

  if (draft.objects.length === 0) return fail('场景里还没有物体——先添加一个智能体')
  if (agents.length === 0) return fail('至少要把一个物体设为「智能体」（它受控，并有自己的目标点）')

  const maxSteps = Number(draft.maxSteps.trim())
  if (
    draft.maxSteps.trim() === '' ||
    !Number.isInteger(maxSteps) ||
    maxSteps < MAX_STEPS_RANGE.min ||
    maxSteps > MAX_STEPS_RANGE.max
  ) {
    return fail(`回合上限要是 ${MAX_STEPS_RANGE.min} 到 ${MAX_STEPS_RANGE.max} 的整数`)
  }

  const built = buildParams(draft.params)
  if (built.error) return fail(built.error)

  const scene = {
    name: draft.name.trim() || '未命名场景',
    ...draft.extra,
    objects: [...objects, ...draft.inactive.map((item) => item.raw)],
  }
  return {
    ok: true,
    input: {
      scene,
      ...(built.params ? { params: built.params } : {}),
      // 一个智能体走单智能体口径，多个走 agents 清单——与后端两种模式一一对应
      ...(agents.length === 1
        ? { agentUuid: agents[0].uuid, target: agents[0].target }
        : { agents }),
      maxSteps,
    },
  }
}
