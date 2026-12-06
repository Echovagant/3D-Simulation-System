// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorkbenchSessionPanel from './WorkbenchSessionPanel.vue'

/**
 * 会话面板的入口：
 * - 表单填物体 / 目标点 / 回合上限，发出去的是场景文档 + 会话参数（JSON）；
 * - 「填入双智能体示例」一键换好两个智能体；
 * - 粘贴 JSON 可以导入到表单，不是场景文档就报错、不动表单；
 * - 从实时演练交接过来时预填，但不自动创建会话。
 */

/** 路由只用到 query.from；用可变对象让每个用例自己决定来源 */
const routeMock = vi.hoisted(() => ({
  query: {} as Record<string, string>,
  params: {} as Record<string, string>,
}))

vi.mock('vue-router', () => ({
  useRoute: () => routeMock,
}))

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const createdBody = {
  sessionId: 'sess-team',
  observation: {
    agent: { uuid: 'agent-1', position: { x: -1, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
    agents: [
      {
        uuid: 'agent-1',
        position: { x: -1, y: 1, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        target: { x: 4, z: 0 },
        distance: 5,
        done: false,
      },
      {
        uuid: 'agent-2',
        position: { x: 1, y: 1, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        target: { x: -4, z: 0 },
        distance: 5,
        done: false,
      },
    ],
    objects: [],
    target: { x: 4, z: 0 },
    step: 0,
    maxSteps: 300,
    distance: 5,
  },
  reward: 0,
  terminated: false,
  truncated: false,
  effectiveParams: {
    gravityY: -9.81,
    friction: null,
    restitution: null,
    dt: 1 / 60,
    steps: 240,
    trace: false,
    initialVelocityY: 0,
  },
  droppedParamKeys: [],
  defaultedParamKeys: [],
  forceLimit: 30,
  forceLimits: { 'agent-1': 30, 'agent-2': 30 },
}

const installFetch = (): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname
    if (path === '/api/gym/sessions' && init?.method === 'POST') {
      return jsonResponse(createdBody, 201)
    }
    if (path === '/api/gym/sessions') return jsonResponse([])
    return jsonResponse({ error: { code: 'http_error', message: path, detail: null } }, 500)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const findButton = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper.findAll('button').find((button) => button.text().includes(label))

const readValue = (wrapper: ReturnType<typeof mount>, selector: string): string =>
  (wrapper.find(selector).element as HTMLInputElement | HTMLTextAreaElement).value

/** 「查看将发送的 JSON」里展示的请求体 */
const readRequest = (wrapper: ReturnType<typeof mount>) =>
  JSON.parse(wrapper.find('.wb-json-preview').text()) as {
    scene: { objects: unknown[] }
    agentUuid?: string
    target?: { x: number; z: number }
    agents?: Array<{ uuid: string; target: { x: number; z: number } }>
  }

const postCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')

describe('WorkbenchSessionPanel 表单', () => {
  beforeEach(() => {
    sessionStorage.clear()
    routeMock.query = {}
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('默认是一个立方体智能体的演示：不用写 JSON 就能直接创建', async () => {
    const fetchMock = installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    const request = readRequest(wrapper)
    expect(request.agentUuid).toBe('agent-1')
    expect(request.target).toEqual({ x: 3, z: 0 })
    expect(request.scene.objects).toHaveLength(1)

    await findButton(wrapper, '创建会话')!.trigger('click')
    await flushPromises()
    expect(postCalls(fetchMock)).toHaveLength(1)

    wrapper.unmount()
  })

  it('填入双智能体示例：两个智能体、目标相反，agents 进请求体', async () => {
    const fetchMock = installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    await findButton(wrapper, '填入双智能体示例')!.trigger('click')
    const request = readRequest(wrapper)
    expect(request.scene.objects).toHaveLength(2)
    expect(request.agentUuid).toBeUndefined()
    expect(request.agents).toEqual([
      { uuid: 'agent-1', target: { x: 4, z: 0 } },
      { uuid: 'agent-2', target: { x: -4, z: 0 } },
    ])

    await findButton(wrapper, '创建会话')!.trigger('click')
    await flushPromises()
    const body = JSON.parse(String(postCalls(fetchMock)[0]?.[1]?.body)) as {
      agents: unknown[]
      scene: { objects: unknown[] }
    }
    expect(body.scene.objects).toHaveLength(2)
    expect(body.agents).toHaveLength(2)

    wrapper.unmount()
  })

  it('添加一个物体：默认是不受控的动态物体，原来的智能体不变', async () => {
    installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    await findButton(wrapper, '+ 球体')!.trigger('click')
    const request = readRequest(wrapper)
    expect(request.scene.objects).toHaveLength(2)
    expect(request.agentUuid).toBe('agent-1')

    wrapper.unmount()
  })

  it('目标点没填：说明是哪个物体、哪里不对，不发创建请求', async () => {
    const fetchMock = installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    expect(wrapper.find('.wb-json-preview').exists()).toBe(true)
    await wrapper.find('#wb-target-x-obj-agent-1').setValue('')
    await findButton(wrapper, '创建会话')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('「智能体」的目标点要填数字')
    expect(wrapper.find('.wb-json-preview').exists()).toBe(false)
    expect(postCalls(fetchMock)).toHaveLength(0)

    wrapper.unmount()
  })

  it('全局物理参数留空就不发这个键', async () => {
    installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)
    expect(readRequest(wrapper)).not.toHaveProperty('params')
    wrapper.unmount()
  })
})

// ───────────────────────── 粘贴 JSON 导入 ─────────────────────────

const pastedScene = {
  name: '粘贴进来的场地',
  objects: [
    {
      uuid: 'wall',
      type: 'cube',
      name: '墙',
      position: { x: 0, y: 0.5, z: 3 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 4, y: 1, z: 0.4 },
      physics: { type: 'static', shape: 'box', mass: 1 },
    },
    { uuid: 'ball', type: 'sphere', name: '球', position: { x: 0, y: 1, z: 0 }, scale: { x: 0.6, y: 0.6, z: 0.6 } },
    { uuid: 'lamp', type: 'light', name: '灯', position: { x: 0, y: 5, z: 0 } },
  ],
}

describe('WorkbenchSessionPanel 粘贴 JSON 导入', () => {
  beforeEach(() => {
    sessionStorage.clear()
    routeMock.query = {}
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('场景文档导入到表单：第一个能动的物体当智能体，灯光原样带着', async () => {
    installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    await findButton(wrapper, '从 JSON 导入')!.trigger('click')
    await wrapper.find('textarea[aria-label="要导入的场景 JSON"]').setValue(JSON.stringify(pastedScene))
    await findButton(wrapper, '导入到表单')!.trigger('click')

    expect(wrapper.findAll('.wb-object')).toHaveLength(2)
    expect(wrapper.text()).toContain('另有 1 个不参与仿真的物体')
    expect(readValue(wrapper, '#wb-scene-name')).toBe('粘贴进来的场地')

    const request = readRequest(wrapper)
    expect(request.agentUuid).toBe('ball')
    expect(request.target).toEqual({ x: 5, z: 0 })
    expect(request.scene.objects).toHaveLength(3)
    // 表单没露出来的旋转原样带回
    expect((request.scene.objects[0] as { rotation: unknown }).rotation).toEqual({ x: 0, y: 0, z: 0 })

    wrapper.unmount()
  })

  it('不是场景文档：给出说明，表单保持原样', async () => {
    installFetch()
    setActivePinia(createPinia())
    const wrapper = mount(WorkbenchSessionPanel)

    await findButton(wrapper, '从 JSON 导入')!.trigger('click')
    await wrapper.find('textarea[aria-label="要导入的场景 JSON"]').setValue('{"name":"没有物体列表"}')
    await findButton(wrapper, '导入到表单')!.trigger('click')

    expect(wrapper.text()).toContain('这不是一份场景文档：里面要有 objects 列表')
    expect(readRequest(wrapper).agentUuid).toBe('agent-1')

    wrapper.unmount()
  })
})

// ───────────────────────── 实时演练交接 ─────────────────────────

const HANDOFF_KEY = 'ai-lab-handoff'

const staticObstacle = (index: number) => ({
  uuid: `arena-obstacle-${index}`,
  type: 'cube',
  name: `障碍物 ${index + 1}`,
  position: { x: index * 2 - 2, y: 0.7, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1.4, y: 1.4, z: 1.4 },
  visible: true,
  physics: { type: 'static', shape: 'box', mass: 1 },
})

const agentObject = {
  uuid: 'arena-agent-a1',
  type: 'cube',
  name: '导航机器人',
  position: { x: 5, y: 0.4, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 0.8, y: 0.8, z: 0.8 },
  visible: true,
  physics: { type: 'dynamic', shape: 'box', mass: 2 },
}

/** 与 useAI.exportArenaHandoff 同形的交接数据；withAgent=false 用于验证「无动态物体」警告 */
const createHandoffPayload = (withAgent = true) => ({
  scene: {
    id: 'ai-arena-handoff',
    name: 'AI 实验室 · 实时演练场地',
    createdAt: '2026-11-23T10:00:00.000Z',
    updatedAt: '2026-11-23T10:00:00.000Z',
    version: 1,
    objects: [staticObstacle(0), staticObstacle(1), ...(withAgent ? [agentObject] : [])],
  },
  target: { x: 4, z: -2 },
  maxSteps: 120,
  agents: withAgent ? [{ uuid: 'arena-agent-a1', target: { x: 4, z: -2 } }] : [],
  label: '实时演练 · 当前场地',
  source: 'ai-playground',
  at: 1_700_000_000_000,
})

describe('WorkbenchSessionPanel 实时演练交接', () => {
  beforeEach(() => {
    sessionStorage.clear()
    routeMock.query = {}
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('预填场景/目标/步数/agents，显示横幅并清除 key，不自动创建会话', async () => {
    const fetchMock = installFetch()
    setActivePinia(createPinia())
    routeMock.query = { from: 'playground' }
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(createHandoffPayload()))

    const wrapper = mount(WorkbenchSessionPanel)
    await flushPromises()

    expect(wrapper.findAll('.wb-object')).toHaveLength(3)
    // 导入的行按顺序编号：第 3 行（下标 2）是智能体，带着自己的目标点
    expect(readValue(wrapper, '#wb-target-x-obj-2')).toBe('4')
    expect(readValue(wrapper, '#wb-target-z-obj-2')).toBe('-2')
    expect(readValue(wrapper, '#wb-max-steps')).toBe('120')

    const request = readRequest(wrapper)
    expect(request.scene.objects).toHaveLength(3)
    expect(request.agentUuid).toBe('arena-agent-a1')
    expect(request.target).toEqual({ x: 4, z: -2 })

    expect(wrapper.text()).toContain('已从实时演练载入：2 个障碍 + 1 个智能体')
    expect(wrapper.text()).toContain('检查参数后点创建会话')
    expect(sessionStorage.getItem(HANDOFF_KEY)).toBeNull()
    expect(postCalls(fetchMock)).toHaveLength(0)

    wrapper.unmount()
  })

  it('场景里没有动态物体：仍预填并给出警告，创建时说明缺什么', async () => {
    const fetchMock = installFetch()
    setActivePinia(createPinia())
    routeMock.query = { from: 'playground' }
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(createHandoffPayload(false)))

    const wrapper = mount(WorkbenchSessionPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('已从实时演练载入：2 个障碍 + 0 个智能体')
    expect(wrapper.text()).toContain('场景里没有动态物体')
    expect(wrapper.findAll('.wb-object')).toHaveLength(2)
    expect(wrapper.find('#wb-target-x-obj-0').exists()).toBe(false)

    await findButton(wrapper, '创建会话')!.trigger('click')
    expect(wrapper.text()).toContain('至少要把一个物体设为「智能体」')
    expect(postCalls(fetchMock)).toHaveLength(0)

    wrapper.unmount()
  })

  it('带 from=playground 但没有交接数据：给出重送指引', async () => {
    installFetch()
    setActivePinia(createPinia())
    routeMock.query = { from: 'playground' }

    const wrapper = mount(WorkbenchSessionPanel)
    await flushPromises()

    expect(wrapper.text()).toContain('没有找到可用的实时演练交接数据')
    expect(wrapper.text()).not.toContain('已从实时演练载入')

    wrapper.unmount()
  })
})
