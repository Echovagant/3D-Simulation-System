import { describe, expect, it } from 'vitest'
import {
  buildSessionRequest,
  createObjectDraft,
  createSoloDraft,
  createTeamDraft,
  draftFromScene,
  importSessionJson,
  type SessionDraft,
} from './sessionDraft'

/**
 * 新建会话表单 ⇄ 请求体的互转。
 * 重点看两件事：发出去的 JSON 是不是后端认的形状；表单没露出来的内容有没有丢。
 */

const buildOk = (draft: SessionDraft) => {
  const result = buildSessionRequest(draft)
  if (!result.ok) throw new Error(result.error)
  return result.input
}

const sceneObjects = (draft: SessionDraft) =>
  buildOk(draft).scene.objects as Array<Record<string, unknown>>

describe('默认演示与示例', () => {
  it('默认演示：一个立方体智能体，走单智能体口径（agentUuid + target）', () => {
    const input = buildOk(createSoloDraft())

    expect(input.agentUuid).toBe('agent-1')
    expect(input.target).toEqual({ x: 3, z: 0 })
    expect(input.agents).toBeUndefined()
    expect(input.params).toBeUndefined()
    expect(input.maxSteps).toBe(300)

    const [agent] = sceneObjects(createSoloDraft())
    expect(agent).toEqual({
      uuid: 'agent-1',
      type: 'cube',
      name: '智能体',
      position: { x: 0, y: 1, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      physics: { type: 'dynamic', mass: 1, friction: 0.5, restitution: 0.2 },
    })
  })

  it('双智能体示例：agents 两条，目标相反', () => {
    const input = buildOk(createTeamDraft())

    expect(input.agentUuid).toBeUndefined()
    expect(input.target).toBeUndefined()
    expect(input.agents).toEqual([
      { uuid: 'agent-1', target: { x: 4, z: 0 } },
      { uuid: 'agent-2', target: { x: -4, z: 0 } },
    ])
  })
})

describe('校验：有问题就说明是哪个物体、哪里不对，不发请求', () => {
  it('没有智能体 / 没有物体', () => {
    const draft = createSoloDraft()
    draft.objects[0].role = 'dynamic'
    expect(buildSessionRequest(draft)).toMatchObject({
      ok: false,
      error: '至少要把一个物体设为「智能体」（它受控，并有自己的目标点）',
    })

    draft.objects = []
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '场景里还没有物体——先添加一个智能体' })
  })

  it('位置、尺寸、质量、摩擦、目标点', () => {
    const draft = createSoloDraft()
    const agent = draft.objects[0]
    agent.name = '小车'

    agent.position.x = 'abc'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '「小车」的位置要填数字' })
    agent.position.x = '0'

    agent.scale.y = '0'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '「小车」的尺寸要大于 0' })
    agent.scale.y = '1'

    agent.mass = '-1'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '「小车」的质量要大于 0' })
    agent.mass = ''

    agent.friction = '1.5'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '「小车」的摩擦要在 0 到 1 之间' })
    agent.friction = ''

    agent.target.z = ''
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '「小车」的目标点要填数字' })
    agent.target.z = '0'

    expect(buildSessionRequest(draft).ok).toBe(true)
  })

  it('回合上限：空、非整数、超出后端范围都不行', () => {
    const draft = createSoloDraft()
    for (const bad of ['', '2.5', '0', '10001']) {
      draft.maxSteps = bad
      expect(buildSessionRequest(draft)).toMatchObject({
        ok: false,
        error: '回合上限要是 1 到 10000 的整数',
      })
    }
    draft.maxSteps = '10000'
    expect(buildSessionRequest(draft).ok).toBe(true)
  })

  it('全局物理参数：留空的键不写，填了的才写，非法值报错', () => {
    const draft = createSoloDraft()
    draft.params.gravityY = '-5'
    draft.params.dt = '0.02'
    const input = buildOk(draft)
    expect(input.params).toEqual({ gravityY: -5, dt: 0.02 })

    draft.params.friction = '3'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '全局摩擦要在 0 到 1 之间' })
    draft.params.friction = ''

    draft.params.dt = '0'
    expect(buildSessionRequest(draft)).toMatchObject({ ok: false, error: '时间步长要大于 0' })
  })
})

describe('角色的物理口径', () => {
  it('新加的障碍物是静态刚体（不填质量就不写）；动态物体不带目标点', () => {
    const draft = createTeamDraft()
    const obstacle = createObjectDraft('cube', new Set(draft.objects.map((item) => item.uuid)))
    obstacle.role = 'static'
    obstacle.position = { x: '0', y: '0.5', z: '2' }
    const dynamic = createObjectDraft('sphere', new Set([...draft.objects.map((item) => item.uuid), obstacle.uuid]))
    draft.objects.push(obstacle, dynamic)

    const objects = sceneObjects(draft)
    expect(objects[2].physics).toEqual({ type: 'static' })
    expect(objects[3].physics).toEqual({ type: 'dynamic' })
    // 新加的物体不受控：agents 仍然只有示例里的两个
    expect(buildOk(draft).agents).toHaveLength(2)
  })

  it('质量留空：文档里不写 mass，由后端按体积与默认密度算', () => {
    const draft = createSoloDraft()
    draft.objects[0].mass = ''
    expect(sceneObjects(draft)[0].physics).toEqual({ type: 'dynamic', friction: 0.5, restitution: 0.2 })
  })
})

// ───────────────────────── 导入 ─────────────────────────

/** 实时演练交过来的场地：两个静态障碍 + 一个动态智能体 + 一盏灯 */
const handoffScene = {
  id: 'ai-arena-handoff',
  name: 'AI 实验室 · 实时演练场地',
  createdAt: '2026-11-23T10:00:00.000Z',
  version: 1,
  worldSize: 12,
  objects: [
    {
      uuid: 'arena-obstacle-0',
      type: 'cube',
      name: '障碍物 1',
      position: { x: -2, y: 0.7, z: 0 },
      rotation: { x: 0, y: 0.6, z: 0 },
      scale: { x: 1.4, y: 1.4, z: 1.4 },
      visible: true,
      physics: { type: 'static', shape: 'box', mass: 1 },
    },
    {
      uuid: 'arena-agent-a1',
      type: 'cube',
      name: '导航机器人',
      position: { x: 5, y: 0.4, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 0.8, y: 0.8, z: 0.8 },
      visible: true,
      physics: { type: 'dynamic', shape: 'box', mass: 2 },
    },
    { uuid: 'arena-light', type: 'light', name: '主灯', position: { x: 0, y: 6, z: 0 } },
  ],
}

describe('导入场景文档', () => {
  it('不带智能体清单：第一个能动的物体当智能体，目标点用后端默认值', () => {
    const { draft, warnings } = draftFromScene({ scene: handoffScene })

    expect(warnings).toEqual([])
    expect(draft.name).toBe('AI 实验室 · 实时演练场地')
    expect(draft.objects.map((item) => [item.uuid, item.role])).toEqual([
      ['arena-obstacle-0', 'static'],
      ['arena-agent-a1', 'agent'],
    ])
    expect(draft.objects[1].target).toEqual({ x: '5', z: '0' })
    expect(draft.objects[1].mass).toBe('2')
    // 灯光后端不仿真：不进表单，但原样带着
    expect(draft.inactive.map((item) => item.label)).toEqual(['主灯（灯光）'])
    // 文档级的字段也留着
    expect(draft.extra).toEqual({
      id: 'ai-arena-handoff',
      createdAt: '2026-11-23T10:00:00.000Z',
      version: 1,
      worldSize: 12,
    })
  })

  it('创建时表单没露出来的字段原样带回；基础体由尺寸推出的碰撞字段不再写', () => {
    const { draft } = draftFromScene({ scene: handoffScene })
    const input = buildOk(draft)

    expect(input.scene).toMatchObject({ id: 'ai-arena-handoff', worldSize: 12, createdAt: '2026-11-23T10:00:00.000Z' })
    const objects = input.scene.objects as Array<Record<string, unknown>>
    expect(objects).toHaveLength(3)
    expect(objects[0]).toEqual({
      uuid: 'arena-obstacle-0',
      type: 'cube',
      name: '障碍物 1',
      position: { x: -2, y: 0.7, z: 0 },
      rotation: { x: 0, y: 0.6, z: 0 },
      scale: { x: 1.4, y: 1.4, z: 1.4 },
      visible: true,
      physics: { shape: 'box', type: 'static', mass: 1 },
    })
    expect(objects[2]).toEqual(handoffScene.objects[2])
    // 不带清单导入只有一个智能体：走单智能体口径
    expect(input.agentUuid).toBe('arena-agent-a1')
    expect(input.target).toEqual({ x: 5, z: 0 })
  })

  it('带智能体清单（实时演练交接）：按清单定角色与目标点，对不上的给警告', () => {
    const { draft, warnings } = draftFromScene({
      scene: handoffScene,
      target: { x: 4, z: -2 },
      maxSteps: 120,
      agents: [
        { uuid: 'arena-agent-a1', target: { x: 4, z: -2 } },
        { uuid: 'ghost-agent', target: { x: 1, z: 1 } },
        { uuid: 42, target: { x: 0, z: 0 } } as unknown as { uuid: string; target: { x: number; z: number } },
      ],
    })

    expect(draft.objects[1]).toMatchObject({ role: 'agent', target: { x: '4', z: '-2' } })
    expect(draft.maxSteps).toBe('120')
    expect(warnings).toEqual([
      '智能体清单里有一项缺 uuid 或目标点，已忽略',
      '智能体 ghost-agent 在场景里没有对应物体，已忽略',
    ])
  })

  it('运动学物体：物理描述原样带回，表单不改它', () => {
    const { draft } = draftFromScene({
      scene: {
        objects: [
          {
            uuid: 'platform',
            type: 'cube',
            position: { x: 0, y: 0, z: 0 },
            physics: { type: 'kinematic', shape: 'box', mass: 3, friction: 0.8 },
          },
          { uuid: 'agent-1', type: 'sphere', position: { x: 0, y: 1, z: 0 } },
        ],
      },
    })

    expect(draft.objects[0]).toMatchObject({ role: 'keep', mass: '', friction: '' })
    const objects = sceneObjects(draft)
    expect(objects[0].physics).toEqual({ type: 'kinematic', shape: 'box', mass: 3, friction: 0.8 })
    // 没写 physics 的物体按动态跑，这里它成了智能体
    expect(objects[1].physics).toEqual({ type: 'dynamic' })
    expect(buildOk(draft).agentUuid).toBe('agent-1')
  })

  it('模型保留碰撞数据；标识重复的自动改名；不是对象的条目跳过并提示', () => {
    const model = {
      uuid: 'crate',
      type: 'model',
      name: '木箱',
      position: { x: 1, y: 1, z: 1 },
      modelId: 'crate-01',
      size: 0.5,
      physics: { type: 'dynamic', shape: 'mesh', mass: 4, halfExtents: { x: 0.25, y: 0.25, z: 0.25 }, convexPoints: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
    }
    const { draft, warnings } = draftFromScene({
      scene: { name: 'x', objects: [model, { ...model, name: '第二个木箱' }, 'oops', null] },
    })

    expect(warnings).toEqual(['第 3 个物体不是对象，已跳过', '第 4 个物体不是对象，已跳过'])
    expect(draft.objects.map((item) => item.uuid)).toEqual(['crate', 'crate-2'])
    const objects = sceneObjects(draft)
    expect(objects[0]).toMatchObject({
      modelId: 'crate-01',
      size: 0.5,
      physics: { shape: 'mesh', mass: 4, halfExtents: { x: 0.25, y: 0.25, z: 0.25 }, convexPoints: model.physics.convexPoints, type: 'dynamic' },
    })
  })
})

describe('粘贴 JSON 导入与往返', () => {
  it('不是 JSON / 不是对象 / 没有 objects 列表', () => {
    expect(importSessionJson('{oops')).toEqual({ ok: false, error: '这段文本不是合法的 JSON' })
    expect(importSessionJson('[1, 2]')).toEqual({ ok: false, error: '要粘贴一个 JSON 对象（场景文档）' })
    expect(importSessionJson('{"name":"x"}')).toEqual({
      ok: false,
      error: '这不是一份场景文档：里面要有 objects 列表',
    })
  })

  it('导出的请求体可以再导回来：重建的请求体与原来一致', () => {
    for (const source of [createSoloDraft(), createTeamDraft()]) {
      const first = buildOk(source)
      const imported = importSessionJson(JSON.stringify(first))
      if (!imported.ok) throw new Error(imported.error)
      expect(imported.result.warnings).toEqual([])
      expect(buildOk(imported.result.draft)).toEqual(first)
    }
  })

  it('交接场景导入、创建、再导入：内容不丢', () => {
    const { draft } = draftFromScene({
      scene: handoffScene,
      target: { x: 4, z: -2 },
      maxSteps: 120,
      agents: [{ uuid: 'arena-agent-a1', target: { x: 4, z: -2 } }],
    })
    const first = buildOk(draft)
    const imported = importSessionJson(JSON.stringify(first))
    if (!imported.ok) throw new Error(imported.error)
    expect(buildOk(imported.result.draft)).toEqual(first)
  })
})
