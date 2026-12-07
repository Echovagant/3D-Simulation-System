import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGymWorkbenchStore, AUDIT_POLL_INTERVAL_MS } from './gymWorkbenchStore'
import { useLlmStore } from './llmStore'
import type { GymStepLogItem } from '@/services/api/gymWorkbench'
import type { KnowledgeItem } from '@/services/api/knowledge'

/**
 * Agent 工作台 store 的回归网。
 *
 * 盯四件事：创建会话、step 成功、step 422 修复指令透传、审计轮询与卸载清理。
 * fetch 全部用替身——store 层不碰网络。
 */

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const observation = {
  agent: { uuid: 'agent-1', position: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } },
  objects: [{ uuid: 'agent-1', position: { x: 0, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }],
  target: { x: 3, z: 0 },
  step: 0,
  maxSteps: 300,
  distance: 3,
}

const createdBody = {
  sessionId: 'sess-1',
  observation,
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
}

const stepOkBody = {
  observation: { ...observation, step: 1, distance: 2.9 },
  reward: 0.1,
  terminated: false,
  truncated: false,
  info: { step: 1, maxSteps: 300, distance: 2.9 },
}

/** 双智能体观测：两个受控物体各自的目标与完成状态 */
const teamObservation = {
  ...observation,
  agents: [
    {
      uuid: 'agent-1',
      position: { x: 0, y: 1, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      target: { x: 3, z: 0 },
      distance: 3,
      done: false,
    },
    {
      uuid: 'agent-2',
      position: { x: 1, y: 1, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      target: { x: -1, z: 0 },
      distance: 2,
      done: false,
    },
  ],
}

const teamCreatedBody = {
  ...createdBody,
  observation: teamObservation,
  forceLimits: { 'agent-1': 30, 'agent-2': 30 },
}

const repairEnvelope = {
  error: {
    code: 'gym_force_out_of_range',
    message: '力上限 = 30 × 质量 1.00kg = 30.00N，收到 999.00N，请减小',
    detail: null,
  },
}

const logItem = (overrides: Partial<GymStepLogItem> = {}): GymStepLogItem => ({
  id: 1,
  ts: '2026-11-23T10:00:00',
  ownerToken: 'owner',
  sessionId: 'sess-1',
  agentUuid: 'agent-1',
  roundIndex: 0,
  stepIndex: 0,
  forceX: 5,
  forceZ: 0,
  forceLimit: 30,
  applied: true,
  errorCode: null,
  distance: 2.9,
  reward: 0.1,
  terminated: false,
  truncated: false,
  latencyMs: 12,
  source: 'manual',
  sourceMeta: null,
  agentPosition: null,
  hasSnapshot: false,
  ...overrides,
})

/**
 * 审计日志的「假后端」：列表端点按游标回页，单行端点按行号回带快照的那一行。
 * 与真后端同一套规则——不给游标取最新的 limit 行，给了 afterId / beforeId 就按它截。
 * 用例里改 `logsNow` / `snapshotsNow` 就能造「又来了几步」「一行还没写完」。
 */
let logsNow: GymStepLogItem[] = []
let snapshotsNow: Record<number, unknown> = {}
/** 场地接口是否回 404（模拟「这个会话没有场地留档」的旧会话） */
let sceneFails = false

/** 真后端回的是序列化过的一份：这里也过一遍 JSON，免得用例里拿到的是同一个对象 */
const overTheWire = (body: unknown): Response => jsonResponse(JSON.parse(JSON.stringify(body)))

const serveLogs = (url: URL): Response => {
  const single = url.pathname.match(/^\/api\/gym\/sessions\/[^/]+\/logs\/(\d+)$/)
  if (single) {
    const id = Number(single[1])
    const row = logsNow.find((item) => item.id === id)
    return overTheWire({ ...(row ?? logItem({ id })), snapshot: snapshotsNow[id] ?? null })
  }
  const limit = Number(url.searchParams.get('limit') ?? 200)
  const afterId = url.searchParams.get('afterId')
  const beforeId = url.searchParams.get('beforeId')
  let rows = logsNow
  if (url.searchParams.has('round')) {
    rows = rows.filter((item) => item.roundIndex === Number(url.searchParams.get('round')))
  }
  // 总数是整个范围的行数，与游标无关
  const total = rows.length
  if (afterId !== null) rows = rows.filter((item) => item.id > Number(afterId))
  if (beforeId !== null) rows = rows.filter((item) => item.id < Number(beforeId))
  const items = afterId !== null ? rows.slice(0, limit) : rows.slice(-limit)
  const more = rows.length > items.length
  return overTheWire({
    items,
    total,
    hasOlder: afterId === null && more,
    hasNewer: afterId !== null && more,
  })
}

/** 一串写完的行：行号从 1 起，步号 0 起 */
const rowsOf = (count: number, overrides: Partial<GymStepLogItem> = {}): GymStepLogItem[] =>
  Array.from({ length: count }, (_, index) =>
    logItem({ id: index + 1, stepIndex: index, ...overrides }),
  )

/** 列表端点被请求过的 URL（去掉查询串以外的一切前缀） */
const listCalls = (fetchMock: ReturnType<typeof vi.fn>, sessionId = 'sess-1'): string[] =>
  fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter(
      (url) =>
        url.includes(`/api/gym/sessions/${sessionId}/logs?`) ||
        url.endsWith(`/api/gym/sessions/${sessionId}/logs`),
    )
    .map((url) => url.slice(url.indexOf('/api/')))

/**
 * 按路径+方法路由的 fetch 替身。step 的返回由 `stepMode` 控制，
 * 用例里改它就能切换 200 / 422 / 409，不用重装替身。
 * 会话注册表跟着建/删走——真实后端里建完的会话会出现在列表里。
 */
let stepMode: 'ok' | 'over' | 'done' = 'ok'
let sessionsNow: Array<{
  sessionId: string
  agentUuid: string
  step: number
  maxSteps: number
  terminated: boolean
  truncated: boolean
}> = []
/** 决策注入的资料注册表（默认空；用例里按需塞） */
let knowledgeNow: KnowledgeItem[] = []
/** 资料检索是否失败（验证「检索失败不拦决策」） */
let knowledgeFails = false
/** 程序性记忆注册表（默认空；用例里按需塞） */
let memoriesNow: Array<Record<string, unknown>> = []

const installFetch = (): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'
    if (path === '/api/gym/sessions' && method === 'POST') {
      sessionsNow = [
        { sessionId: 'sess-1', agentUuid: 'agent-1', step: 0, maxSteps: 300, terminated: false, truncated: false },
      ]
      const body = init?.body ? (JSON.parse(String(init.body)) as { agents?: unknown[] }) : {}
      if (Array.isArray(body.agents) && body.agents.length > 0) {
        return jsonResponse(teamCreatedBody, 201)
      }
      return jsonResponse(createdBody, 201)
    }
    if (path === '/api/gym/sessions' && method === 'GET') {
      return jsonResponse(sessionsNow)
    }
    if (path === '/api/gym/sessions/sess-1/step' && method === 'POST') {
      if (stepMode === 'over') return jsonResponse(repairEnvelope, 422)
      if (stepMode === 'done') {
        return jsonResponse(
          {
            error: { code: 'gym_episode_done', message: '本回合已结束（terminated/truncated），先 reset 再继续。', detail: null },
          },
          409,
        )
      }
      const body = init?.body ? (JSON.parse(String(init.body)) as { actions?: unknown[] }) : {}
      if (Array.isArray(body.actions)) {
        return jsonResponse({
          observation: { ...teamObservation, step: 1 },
          reward: 0.2,
          terminated: false,
          truncated: false,
          info: { step: 1, maxSteps: 300, distance: 2.9, agents: [] },
        })
      }
      return jsonResponse(stepOkBody)
    }
    if (path === '/api/gym/sessions/sess-1/reset' && method === 'POST') {
      const { ...rest } = createdBody
      delete (rest as { sessionId?: string }).sessionId
      return jsonResponse(rest)
    }
    if (/\/api\/gym\/sessions\/[^/]+\/scene$/.test(path) && method === 'GET') {
      if (sceneFails) {
        return jsonResponse(
          { error: { code: 'gym_session_not_found', message: '没有场地留档', detail: null } },
          404,
        )
      }
      return jsonResponse({
        scene: { id: 'scene-from-backend', objects: [{ uuid: 'agent-1', type: 'sphere' }] },
        agentUuid: 'agent-1',
        target: { x: 3, z: 0 },
        maxSteps: 300,
        agents: [],
      })
    }
    if (/\/api\/gym\/sessions\/[^/]+\/logs(\/\d+)?$/.test(path) && method === 'GET') {
      return serveLogs(url)
    }
    if (path === '/api/gym/sessions/sess-1' && method === 'DELETE') {
      sessionsNow = []
      return jsonResponse(null, 204)
    }
    if (path === '/api/memory' && method === 'GET') {
      return jsonResponse({ items: memoriesNow })
    }
    if (path === '/api/knowledge/entries' && method === 'GET') {
      if (knowledgeFails) {
        return jsonResponse(
          { error: { code: 'http_error', message: '资料库不可用', detail: null } },
          500,
        )
      }
      return jsonResponse({ items: knowledgeNow })
    }
    return jsonResponse({ error: { code: 'http_error', message: `意外路径 ${method} ${path}`, detail: null } }, 500)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** 数一数打到审计日志列表端点的请求数（单行取快照的不算） */
const countLogCalls = (fetchMock: ReturnType<typeof vi.fn>): number => listCalls(fetchMock).length

/** 数一数打到 step 端点的请求数 */
const countStepCalls = (fetchMock: ReturnType<typeof vi.fn>): number =>
  fetchMock.mock.calls.filter(
    ([input, init]) =>
      String(input).includes('/api/gym/sessions/sess-1/step') && init?.method === 'POST',
  ).length

/** LLM 出网口替身：正常返回一段模型正文 */
const stubInvokeOk = (content: string) =>
  vi.spyOn(useLlmStore(), 'invoke').mockResolvedValue({ ok: true, content, error: '' })

/** apiRequest 会把 headers 包成 Headers 实例再传给 fetch：按 Headers 读 */
const headerOf = (init: RequestInit | undefined, name: string): string | null =>
  new Headers(init?.headers).get(name)

describe('gymWorkbenchStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    stepMode = 'ok'
    sessionsNow = []
    knowledgeNow = []
    knowledgeFails = false
    memoriesNow = []
    logsNow = [logItem()]
    snapshotsNow = {}
    sceneFails = false
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('创建会话成功：当前会话、参数回显、观测都落位，审计轮询启动', async () => {
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()

    const ok = await store.createSession({
      scene: { name: 'demo', objects: [{ uuid: 'agent-1' }] },
      target: { x: 3, z: 0 },
    })

    expect(ok).toBe(true)
    expect(store.currentSessionId).toBe('sess-1')
    expect(store.currentParams?.forceLimit).toBe(30)
    expect(store.currentParams?.effectiveParams.gravityY).toBe(-9.81)
    expect(store.lastObservation?.distance).toBe(3)
    expect(store.auditPollingActive).toBe(true)

    // 软身份头必须带上；请求体里是场景文档
    const createCall = fetchMock.mock.calls.find(
      ([input, init]) => String(input).endsWith('/api/gym/sessions') && init?.method === 'POST',
    )
    expect(createCall).toBeDefined()
    expect(headerOf(createCall?.[1], 'X-Owner-Token')).toBeTruthy()
    const body = JSON.parse(createCall?.[1]?.body as string) as Record<string, unknown>
    expect(body.scene).toEqual({ name: 'demo', objects: [{ uuid: 'agent-1' }] })
  })

  it('step 成功：结果与观测落位，审计流立刻刷新一次', async () => {
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    const logsBefore = countLogCalls(fetchMock)

    const ok = await store.stepCurrent(5, 0)

    expect(ok).toBe(true)
    expect(store.lastStep?.reward).toBe(0.1)
    expect(store.lastObservation?.step).toBe(1)
    expect(store.stepError).toBe('')
    expect(store.repairHint).toBeNull()
    // step 之后不等下一次轮询，立刻拉一次日志
    expect(countLogCalls(fetchMock)).toBe(logsBefore + 1)
  })

  it('step 422 越界力：修复指令原文透传，上一次成功结果不被清掉', async () => {
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    await store.stepCurrent(5, 0)
    const logsBefore = countLogCalls(fetchMock)

    stepMode = 'over'
    const ok = await store.stepCurrent(999, 0)

    expect(ok).toBe(false)
    expect(store.repairHint?.code).toBe('gym_force_out_of_range')
    expect(store.repairHint?.message).toBe('力上限 = 30 × 质量 1.00kg = 30.00N，收到 999.00N，请减小')
    expect(store.stepError).toBe(store.repairHint?.message)
    // 上一次成功的执行结果还在，界面能对照着看
    expect(store.lastStep?.reward).toBe(0.1)
    // 被拒的这一步后端记了审计行：立刻拉一次，不等下一次轮询
    expect(countLogCalls(fetchMock)).toBe(logsBefore + 1)
  })

  it('step 409 回合已结束：进 stepError，不算修复指令', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })

    stepMode = 'done'
    const ok = await store.stepCurrent(5, 0)

    expect(ok).toBe(false)
    expect(store.repairHint).toBeNull()
    expect(store.stepError).toContain('本回合已结束')
  })

  /** 审计行上的快照：球在 x 米处（单智能体，目标在 (3, 0)） */
  const snapshotAt = (x: number) => ({
    ...observation,
    agent: { ...observation.agent, position: { x, y: 1, z: 0 } },
    objects: [{ uuid: 'agent-1', position: { x, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }],
    step: 1,
    distance: 3 - x,
  })

  /** 直接选中会话并放入审计行（不走 createSession：它的异步拉日志会盖掉这里放的数据） */
  const sessionWithLogs = (logs: GymStepLogItem[]) => {
    installFetch()
    const store = useGymWorkbenchStore()
    store.currentSessionId = 'sess-1'
    store.lastObservation = { ...observation, step: 2, distance: 1 }
    store.logs = logs
    return store
  }

  it('手动发的动作在审计行里记为人工', async () => {
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })

    await store.stepCurrent(5, 0)

    const stepCall = fetchMock.mock.calls.find(
      ([input, init]) => String(input).includes('/step') && init?.method === 'POST',
    )
    const body = JSON.parse(String(stepCall?.[1]?.body)) as { source: { kind: string } }
    expect(body.source).toEqual({ kind: 'manual' })
  })

  it('回看某一步：那一步的快照按行号单取，视口画它、读数与轨迹跟着走；自己发动作后回到最新', async () => {
    snapshotsNow = { 1: snapshotAt(0.2), 3: snapshotAt(0.9) }
    const store = sessionWithLogs([
      logItem({ id: 1, hasSnapshot: true, agentPosition: { x: 0.2, y: 1, z: 0 } }),
      // 旧行：没有快照，轨迹线跳过它
      logItem({ id: 2, stepIndex: 1 }),
      logItem({ id: 3, stepIndex: 2, hasSnapshot: true, agentPosition: { x: 0.9, y: 1, z: 0 } }),
    ])
    expect(store.isReplaying).toBe(false)
    expect(store.viewportObservation).toStrictEqual(store.lastObservation)
    expect(store.viewportHud).toMatchObject({ roundIndex: 0, stepIndex: 2, replaying: false })
    expect(store.viewportTrail).toEqual([
      { x: 0.2, y: 0.04, z: 0 },
      { x: 0.9, y: 0.04, z: 0 },
    ])

    store.viewStep(1)

    expect(store.isReplaying).toBe(true)
    // 快照还在路上：画面先留住上一帧（这里是最新观测），读数如实说正在取
    expect(store.viewportObservation).toStrictEqual(store.lastObservation)
    expect(store.viewportHud).toMatchObject({
      stepIndex: 0,
      replaying: true,
      hasSnapshot: false,
      snapshotPending: true,
    })
    await vi.waitFor(() =>
      expect(store.viewportHud).toMatchObject({ hasSnapshot: true, snapshotPending: false }),
    )
    expect(store.viewportObservation).toStrictEqual(snapshotAt(0.2))
    expect(store.newerStepCount).toBe(2)
    // 轨迹只画到正在看的那一步
    expect(store.viewportTrail).toEqual([{ x: 0.2, y: 0.04, z: 0 }])

    // 自己发了动作：结束回看
    await store.stepCurrent(5, 0)
    expect(store.viewedStepId).toBeNull()
    expect(store.viewportObservation).toStrictEqual(store.lastObservation)
  })

  it('回看旧行：没有快照就不画，如实标出来；换会话后不再回看', () => {
    const store = sessionWithLogs([logItem({ id: 1 }), logItem({ id: 2, stepIndex: 1 })])

    store.viewStep(1)

    expect(store.viewportObservation).toBeNull()
    expect(store.viewportHud).toMatchObject({
      replaying: true,
      hasSnapshot: false,
      snapshotPending: false,
      snapshotError: null,
    })
    expect(store.viewportTrail).toEqual([])

    store.selectSession('sess-2')
    expect(store.viewedStepId).toBeNull()
    expect(store.isReplaying).toBe(false)
  })

  describe('审计流的取法', () => {
    /** 选中会话并等第一页落地 */
    const openSession = async (sessionId = 'sess-1') => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      store.selectSession(sessionId)
      await vi.waitFor(() => expect(store.logsLoading).toBe(false))
      return { store, fetchMock }
    }

    /** 让挂着的 promise 链都跑完（假后端是异步的） */
    const settle = async (): Promise<void> => {
      for (let round = 0; round < 5; round += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }

    it('300 步的会话：一进来 300 行全在，最新的 S299 看得到，总数写 300', async () => {
      logsNow = rowsOf(300)
      const { store, fetchMock } = await openSession()

      expect(store.logs).toHaveLength(300)
      expect(store.logsTotal).toBe(300)
      expect(store.logsHasOlder).toBe(false)
      expect(store.logs[0].stepIndex).toBe(0)
      expect(store.logs.at(-1)?.stepIndex).toBe(299)
      // 先取最新的 200 行，行数不多就把更早的 100 行一次取齐
      expect(listCalls(fetchMock)).toEqual([
        '/api/gym/sessions/sess-1/logs?limit=200',
        '/api/gym/sessions/sess-1/logs?limit=1000&beforeId=101',
      ])
      store.dispose()
    })

    it('轮询只取新行：来了两步就多两行，已有的行不换对象', async () => {
      vi.useFakeTimers()
      logsNow = rowsOf(5)
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      store.selectSession('sess-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.logs).toHaveLength(5)
      const firstRow = store.logs[0]
      const fifthRow = store.logs[4]
      const baseline = listCalls(fetchMock).length

      // 又来了两步
      logsNow = [...rowsOf(5), ...rowsOf(7).slice(5)]
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)

      expect(listCalls(fetchMock).slice(baseline)).toEqual([
        '/api/gym/sessions/sess-1/logs?afterId=5',
      ])
      expect(store.logs).toHaveLength(7)
      expect(store.logsTotal).toBe(7)
      // 已有的行还是原来那几个对象：界面不白刷
      expect(store.logs[0]).toBe(firstRow)
      expect(store.logs[4]).toBe(fifthRow)

      // 没有新行：什么都不动
      const seventh = store.logs[6]
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
      expect(store.logs).toHaveLength(7)
      expect(store.logs[6]).toBe(seventh)
      store.dispose()
    })

    it('暂停期间落下的行，恢复后一次补齐', async () => {
      vi.useFakeTimers()
      logsNow = rowsOf(5)
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      store.selectSession('sess-1')
      await vi.advanceTimersByTimeAsync(0)
      store.setAuditPaused(true)

      logsNow = rowsOf(8)
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS * 2)
      expect(store.logs).toHaveLength(5)

      store.setAuditPaused(false)
      await vi.advanceTimersByTimeAsync(0)

      expect(listCalls(fetchMock).at(-1)).toBe('/api/gym/sessions/sess-1/logs?afterId=5')
      expect(store.logs).toHaveLength(8)
      store.dispose()
    })

    it('一行还没写完（没有距离、没有快照）：下次轮询把它重新取成写完的样子', async () => {
      vi.useFakeTimers()
      const inFlight = logItem({ id: 2, stepIndex: 1, distance: null })
      logsNow = [...rowsOf(1), inFlight]
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      store.selectSession('sess-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(store.logs).toHaveLength(2)
      const firstRow = store.logs[0]
      const pendingRow = store.logs[1]

      // 它一直没写完：每次轮询都重新取它，内容没变就不换对象
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
      expect(listCalls(fetchMock).at(-1)).toBe('/api/gym/sessions/sess-1/logs?afterId=1')
      expect(store.logs[1]).toBe(pendingRow)

      // 写完了：距离、位置、快照都有了
      const settled = logItem({
        id: 2,
        stepIndex: 1,
        hasSnapshot: true,
        agentPosition: { x: 0.4, y: 1, z: 0 },
      })
      logsNow = [logsNow[0], settled]
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)

      expect(store.logs[1]).toEqual(settled)
      expect(store.logs[1]).not.toBe(pendingRow)
      expect(store.logs[0]).toBe(firstRow)
      // 写完之后游标越过它：之后的轮询从它后面取
      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
      expect(listCalls(fetchMock).at(-1)).toBe('/api/gym/sessions/sess-1/logs?afterId=2')
      store.dispose()
    })

    it('很长的会话不一次取齐：先给最新的 200 行，「加载更早」一页页接上来', async () => {
      logsNow = rowsOf(2500)
      const { store, fetchMock } = await openSession()

      expect(store.logs).toHaveLength(200)
      expect(store.logsTotal).toBe(2500)
      expect(store.logsHasOlder).toBe(true)
      expect(store.logs[0].id).toBe(2301)

      expect(await store.loadOlderLogs()).toBe(true)
      expect(store.logs).toHaveLength(1200)
      expect(await store.loadOlderLogs()).toBe(true)
      expect(await store.loadOlderLogs()).toBe(true)

      expect(store.logs).toHaveLength(2500)
      expect(store.logsHasOlder).toBe(false)
      expect(listCalls(fetchMock).slice(1)).toEqual([
        '/api/gym/sessions/sess-1/logs?limit=1000&beforeId=2301',
        '/api/gym/sessions/sess-1/logs?limit=1000&beforeId=1301',
        '/api/gym/sessions/sess-1/logs?limit=1000&beforeId=301',
      ])
      store.dispose()
    })

    it('取更早的一页失败：原因单独记下，已加载的行不动，还能再试', async () => {
      logsNow = rowsOf(2500)
      const { store, fetchMock } = await openSession()
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))

      expect(await store.loadOlderLogs()).toBe(false)

      expect(store.olderLogsError).toContain('后端不可达')
      expect(store.olderLogsLoading).toBe(false)
      expect(store.logs).toHaveLength(200)
      expect(store.logsError).toBe('')

      expect(await store.loadOlderLogs()).toBe(true)
      expect(store.olderLogsError).toBe('')
      expect(store.logs).toHaveLength(1200)
      store.dispose()
    })

    it('换会话后晚到的旧响应作废：不会把上一个会话的行混进来', async () => {
      logsNow = rowsOf(3)
      let releaseSlow: (response: Response) => void = () => {}
      const slow = new Promise<Response>((resolve) => {
        releaseSlow = resolve
      })
      const fetchMock = installFetch()
      // 第一个请求（sess-1 的第一页）压住不放
      fetchMock.mockImplementationOnce(() => slow)
      const store = useGymWorkbenchStore()
      store.selectSession('sess-1')
      expect(store.logsLoading).toBe(true)

      // 等不及了，换到另一个会话
      logsNow = rowsOf(2).map((row) => ({ ...row, sessionId: 'sess-2' }))
      store.selectSession('sess-2')
      await vi.waitFor(() => expect(store.logs).toHaveLength(2))

      releaseSlow(jsonResponse({ items: rowsOf(7), total: 7, hasOlder: false, hasNewer: false }))
      await settle()

      expect(store.currentSessionId).toBe('sess-2')
      expect(store.logs).toHaveLength(2)
      expect(store.logs.every((row) => row.sessionId === 'sess-2')).toBe(true)
      expect(store.logsTotal).toBe(2)
      store.dispose()
    })

    it('第一页没取到：原因记下，「正在取」撤掉，下一次轮询重试第一页', async () => {
      vi.useFakeTimers()
      logsNow = rowsOf(3)
      const fetchMock = installFetch()
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const store = useGymWorkbenchStore()
      store.selectSession('sess-1')
      await vi.advanceTimersByTimeAsync(0)

      expect(store.logsLoading).toBe(false)
      expect(store.logsError).toContain('后端不可达')
      expect(store.logs).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
      expect(store.logsError).toBe('')
      expect(store.logs).toHaveLength(3)
      expect(listCalls(fetchMock).at(-1)).toBe('/api/gym/sessions/sess-1/logs?limit=200')
      store.dispose()
    })

    it('「之后又有几步」按步数算，不按行数：多智能体一步有好几行', () => {
      const store = sessionWithLogs([
        logItem({ id: 1, stepIndex: 0, agentUuid: 'a' }),
        logItem({ id: 2, stepIndex: 0, agentUuid: 'b' }),
        logItem({ id: 3, stepIndex: 1, agentUuid: 'a' }),
        logItem({ id: 4, stepIndex: 1, agentUuid: 'b' }),
        logItem({ id: 5, stepIndex: 2, agentUuid: 'a' }),
      ])

      store.viewStep(1)
      expect(store.newerStepCount).toBe(2)
      store.viewStep(3)
      expect(store.newerStepCount).toBe(1)
      store.viewStep(5)
      expect(store.newerStepCount).toBe(0)
    })

    it('回看时这一行有快照、单取却还是空的（取的时候它没写完）：行写完后重新取', async () => {
      snapshotsNow = {}
      const store = sessionWithLogs([logItem({ id: 1, hasSnapshot: true })])

      store.viewStep(1)
      await vi.waitFor(() => expect(store.viewedSnapshot).toEqual({ status: 'missing' }))

      // 后端这时有了；这一行被重新取到（对象换了）就再取一次快照
      snapshotsNow = { 1: snapshotAt(0.4) }
      store.logs = [{ ...store.logs[0] }]
      await vi.waitFor(() => expect(store.viewportObservation).toStrictEqual(snapshotAt(0.4)))
    })

    it('快照没取到：记下原因、画面留住上一帧，重试后取到', async () => {
      snapshotsNow = { 1: snapshotAt(0.4) }
      const store = sessionWithLogs([logItem({ id: 1, hasSnapshot: true })])
      const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>
      fetchMock.mockImplementationOnce(() =>
        Promise.resolve(
          jsonResponse({ error: { code: 'http_error', message: '后端出错', detail: null } }, 500),
        ),
      )

      store.viewStep(1)
      await vi.waitFor(() =>
        expect(store.viewedSnapshot).toEqual({ status: 'error', error: '后端出错' }),
      )
      // 画面不闪成空场，读数如实说没取到
      expect(store.viewportObservation).toStrictEqual(store.lastObservation)
      expect(store.viewportHud).toMatchObject({
        replaying: true,
        hasSnapshot: false,
        snapshotPending: false,
        snapshotError: '后端出错',
      })

      await store.retryStepSnapshot('sess-1', store.viewedStep!)

      expect(store.viewedSnapshot).toEqual({ status: 'ready', snapshot: snapshotAt(0.4) })
      expect(store.viewportObservation).toStrictEqual(snapshotAt(0.4))
      expect(store.viewportHud).toMatchObject({ hasSnapshot: true, snapshotError: null })
      // 同一行不重复取：再调一次 loadStepSnapshot 不会再发请求
      const calls = fetchMock.mock.calls.length
      await store.loadStepSnapshot('sess-1', store.viewedStep!)
      expect(fetchMock.mock.calls.length).toBe(calls)
    })

    it('回合过滤换了一个范围：已加载的行清掉重新取，暂停刷新时也取', async () => {
      logsNow = [
        ...rowsOf(3),
        ...rowsOf(2).map((row) => ({ ...row, id: row.id + 3, roundIndex: 1 })),
      ]
      const { store, fetchMock } = await openSession()
      store.setAuditPaused(true)

      store.setLogRoundFilter(1)

      await vi.waitFor(() => expect(store.logsTotal).toBe(2))
      expect(listCalls(fetchMock).at(-1)).toBe('/api/gym/sessions/sess-1/logs?round=1&limit=200')
      expect(store.logs.every((row) => row.roundIndex === 1)).toBe(true)
      store.dispose()
    })
  })

  it('选中外部建的会话：场地与最新观测都取回来，视口不再是空场', async () => {
    logsNow = [logItem({ id: 1, hasSnapshot: true })]
    snapshotsNow = { 1: snapshotAt(0.6) }
    installFetch()
    const store = useGymWorkbenchStore()

    store.selectSession('sess-1')

    await vi.waitFor(() => expect(store.lastObservation).toStrictEqual(snapshotAt(0.6)))
    expect(store.currentScene).toMatchObject({ id: 'scene-from-backend' })
    expect(store.logs).toHaveLength(1)
    store.dispose()
  })

  it('没有场地留档的旧会话：不编场景，最新快照照样能取到', async () => {
    sceneFails = true
    logsNow = [logItem({ id: 1, hasSnapshot: true })]
    snapshotsNow = { 1: snapshotAt(0.4) }
    installFetch()
    const store = useGymWorkbenchStore()

    store.selectSession('sess-1')

    await vi.waitFor(() => expect(store.lastObservation).toStrictEqual(snapshotAt(0.4)))
    expect(store.currentScene).toBeNull()
    store.dispose()
  })

  it('reset 成功：参数回显与观测刷新', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    await store.stepCurrent(5, 0)

    const ok = await store.resetCurrent()

    expect(ok).toBe(true)
    expect(store.currentParams?.forceLimit).toBe(30)
    expect(store.lastObservation?.step).toBe(0)
  })

  it('审计轮询按 3 秒节奏打日志端点，回合过滤生效', async () => {
    vi.useFakeTimers()
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })

    expect(store.auditPollingActive).toBe(true)
    const baseline = countLogCalls(fetchMock)

    await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
    expect(countLogCalls(fetchMock)).toBe(baseline + 1)

    await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS * 2)
    expect(countLogCalls(fetchMock)).toBe(baseline + 3)

    // 回合过滤立刻生效：URL 带上 round 参数
    store.setLogRoundFilter(1)
    await vi.advanceTimersByTimeAsync(0)
    const filtered = fetchMock.mock.calls.filter(
      ([input]) => String(input).includes('/logs?round=1'),
    )
    expect(filtered.length).toBeGreaterThan(0)
  })

  it('暂停刷新：轮询不再打日志端点；恢复后立刻拉一次最新', async () => {
    vi.useFakeTimers()
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    const baseline = countLogCalls(fetchMock)

    store.setAuditPaused(true)
    expect(store.auditPaused).toBe(true)
    // 轮询本身还在跑，只是暂停期间不拉；这一步成功也不触发刷新
    await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS * 3)
    await store.stepCurrent(5, 0)
    expect(countLogCalls(fetchMock)).toBe(baseline)
    expect(store.auditPollingActive).toBe(true)

    // 重复设置同一个值不多拉
    store.setAuditPaused(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(countLogCalls(fetchMock)).toBe(baseline)

    store.setAuditPaused(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.auditPaused).toBe(false)
    expect(countLogCalls(fetchMock)).toBe(baseline + 1)

    // 恢复后轮询照旧
    await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS)
    expect(countLogCalls(fetchMock)).toBe(baseline + 2)
  })

  it('暂停状态下切换会话：恢复自动刷新', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    store.setAuditPaused(true)

    store.selectSession('sess-1')

    expect(store.auditPaused).toBe(false)
    await vi.waitFor(() => expect(store.logs).toHaveLength(1))
  })

  it('卸载清理：stop 之后不再轮询', async () => {
    vi.useFakeTimers()
    const fetchMock = installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    const baseline = countLogCalls(fetchMock)

    store.stopAuditPolling()
    expect(store.auditPollingActive).toBe(false)

    await vi.advanceTimersByTimeAsync(AUDIT_POLL_INTERVAL_MS * 3)
    expect(countLogCalls(fetchMock)).toBe(baseline)
  })

  it('selectSession(空串) 也会收掉轮询并清空痕迹', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    expect(store.auditPollingActive).toBe(true)

    store.selectSession('')

    expect(store.currentSessionId).toBe('')
    expect(store.logs).toHaveLength(0)
    expect(store.currentParams).toBeNull()
    expect(store.auditPollingActive).toBe(false)
  })

  it('刷新列表发现当前会话没了（后端重启清空）：如实摘除当前状态', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })
    expect(store.currentSessionId).toBe('sess-1')

    sessionsNow = []
    await store.refreshSessions()

    expect(store.currentSessionId).toBe('')
    expect(store.sessions).toHaveLength(0)
  })

  it('后端缺席：create 返回 false 并记错误，不启动轮询', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const store = useGymWorkbenchStore()

    const ok = await store.createSession({ scene: { objects: [{}] } })

    expect(ok).toBe(false)
    expect(store.currentSessionId).toBe('')
    expect(store.listError).toContain('后端不可达')
    expect(store.auditPollingActive).toBe(false)
  })

  it('删除当前会话：清空当前状态并刷新列表', async () => {
    installFetch()
    const store = useGymWorkbenchStore()
    await store.createSession({ scene: { objects: [{}] } })

    const ok = await store.deleteCurrent()

    expect(ok).toBe(true)
    expect(store.currentSessionId).toBe('')
    expect(store.sessions).toHaveLength(0)
    expect(store.auditPollingActive).toBe(false)
  })

  describe('autoDecide（LLM 自动决策）', () => {
    it('提议成功：动作自动送进执行面，来源记为 LLM，提议留档 executed', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      stubInvokeOk('{"forceX": 5, "forceZ": 0}')

      const ok = await store.autoDecide()

      expect(ok).toBe(true)
      expect(store.decisionError).toBe('')
      expect(store.lastProposal?.action).toEqual({ forceX: 5, forceZ: 0 })
      expect(store.lastProposal?.executed).toBe(true)
      expect(store.lastProposal?.clamped).toBe(false)
      expect(store.lastProposal?.references).toEqual([])
      expect(store.lastActionSource).toBe('llm')
      expect(store.lastStep?.reward).toBe(0.1)
      expect(countStepCalls(fetchMock)).toBe(1)
    })

    it('决策注入：检索到的 gym 资料进提示词，引用标题留档', async () => {
      installFetch()
      knowledgeNow = [
        {
          id: 9,
          title: '力控经验',
          content: '接近目标时减小力度，避免冲过头。',
          tags: 'gym, 力控',
          importance: 0.8,
          createdAt: '2026-11-23T10:00:00',
          updatedAt: '2026-11-23T10:00:00',
          lastAccessedAt: '2026-11-23T10:00:00',
        },
      ]
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const invoke = stubInvokeOk('{"forceX": 5, "forceZ": 0}')

      const ok = await store.autoDecide()

      expect(ok).toBe(true)
      expect(store.lastProposal?.references).toEqual([
        { id: 9, title: '力控经验', source: 'knowledge' },
      ])

      const [messages] = invoke.mock.calls[0] as [
        Array<{ role: string; content: string }>,
        number,
      ]
      const payload = JSON.parse(messages[1].content) as {
        references: Array<{ title: string; content: string }>
      }
      expect(payload.references).toEqual([
        { title: '力控经验', content: '接近目标时减小力度，避免冲过头。' },
      ])
      expect(messages[0].content).toContain('references')
    })

    it('程序性记忆也注入决策：提示词带经验，留档 memoryIds 与资料分开', async () => {
      const fetchMock = installFetch()
      knowledgeNow = [
        {
          id: 9,
          title: '力控经验',
          content: '接近目标时减小力度，避免冲过头。',
          tags: 'gym, 力控',
          importance: 0.8,
          createdAt: '2026-11-23T10:00:00',
          updatedAt: '2026-11-23T10:00:00',
          lastAccessedAt: '2026-11-23T10:00:00',
        },
      ]
      memoriesNow = [
        {
          id: 3,
          kind: 'procedural',
          content: '上次一直向右推飞出去了，这次先小力。',
          source: 'audit_distilled',
          importance: 0.9,
          dedupeKey: null,
          createdAt: '2026-12-01T10:00:00',
          lastAccessedAt: '2026-12-01T10:00:00',
        },
      ]
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const invoke = stubInvokeOk('{"forceX": 5, "forceZ": 0}')

      expect(await store.autoDecide()).toBe(true)

      const [messages] = invoke.mock.calls[0] as [
        Array<{ role: string; content: string }>,
        number,
      ]
      const payload = JSON.parse(messages[1].content) as {
        references: Array<{ title: string; content: string }>
      }
      // 资料与程序性记忆都进了提示词
      expect(payload.references.map((item) => item.title)).toEqual([
        '力控经验',
        '记忆#3（procedural）',
      ])
      expect(payload.references[1].content).toContain('上次一直向右推飞出去了')

      // 留档分开：资料条目 id 与记忆 id 各归各，不混在一个数组里
      const stepCall = fetchMock.mock.calls.find(
        ([input, init]) => String(input).includes('/step') && init?.method === 'POST',
      )
      const body = JSON.parse(String(stepCall?.[1]?.body)) as {
        source: { references?: number[]; memoryIds?: number[] }
      }
      expect(body.source.references).toEqual([9])
      expect(body.source.memoryIds).toEqual([3])
    })

    it('资料检索失败不拦决策：照常出网，引用为空', async () => {
      installFetch()
      knowledgeFails = true
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const invoke = stubInvokeOk('{"forceX": 5, "forceZ": 0}')

      const ok = await store.autoDecide()

      expect(ok).toBe(true)
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(store.lastProposal?.references).toEqual([])
      expect(store.decisionError).toBe('')
    })

    it('超安全上限的提议：等比缩回后执行，原始值留档', async () => {
      installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      // 力上限 30 → 安全线 24；模型提议 30
      stubInvokeOk('{"forceX": 30, "forceZ": 0}')

      const ok = await store.autoDecide()

      expect(ok).toBe(true)
      expect(store.lastProposal?.clamped).toBe(true)
      expect(store.lastProposal?.action).toEqual({ forceX: 24, forceZ: 0 })
      expect(store.lastProposal?.original).toEqual({ forceX: 30, forceZ: 0 })
      expect(store.lastProposal?.executed).toBe(true)
    })

    it('LLM 提议的 step 带上模型、提示词版本、收窄前的力、用量与原话', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      vi.spyOn(useLlmStore(), 'invoke').mockResolvedValue({
        ok: true,
        content: '{"forceX": 30, "forceZ": 0}',
        error: '',
        usage: { promptTokens: 31, completionTokens: 7 },
      })

      await store.autoDecide()

      const stepCall = fetchMock.mock.calls.find(
        ([input, init]) => String(input).includes('/step') && init?.method === 'POST',
      )
      const body = JSON.parse(String(stepCall?.[1]?.body)) as {
        source: Record<string, unknown>
      }
      expect(body.source).toMatchObject({
        kind: 'llm',
        clamped: true,
        clampedFrom: { x: 30, z: 0 },
        raw: '{"forceX": 30, "forceZ": 0}',
        promptTokens: 31,
        completionTokens: 7,
      })
      expect(body.source.promptVersion).toMatch(/^force-decision@[0-9a-f]{12}$/)
      expect(store.lastProposal?.promptVersion).toBe(body.source.promptVersion)
    })

    it('走托管通道的提议：step 的来源带调用记录行号，厂商写实际答上那家', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      // 请求里点名的是设置里那家，后端故障转移后由另一家答的
      vi.spyOn(useLlmStore(), 'invoke').mockResolvedValue({
        ok: true,
        content: '{"forceX": 5, "forceZ": 0}',
        error: '',
        providerId: 'deepseek',
        model: 'deepseek-flash',
        auditIds: [12, 13],
      })

      await store.autoDecide()

      const stepCall = fetchMock.mock.calls.find(
        ([input, init]) => String(input).includes('/step') && init?.method === 'POST',
      )
      const body = JSON.parse(String(stepCall?.[1]?.body)) as { source: Record<string, unknown> }
      expect(body.source).toMatchObject({
        kind: 'llm',
        providerId: 'deepseek',
        model: 'deepseek-flash',
        callAuditIds: [12, 13],
      })
      expect(store.lastProposal?.auditIds).toEqual([12, 13])
    })

    it('自带 Key 直连的提议：出网口没报行号，来源里就没有调用记录这一项', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      stubInvokeOk('{"forceX": 5, "forceZ": 0}')

      await store.autoDecide()

      const stepCall = fetchMock.mock.calls.find(
        ([input, init]) => String(input).includes('/step') && init?.method === 'POST',
      )
      const body = JSON.parse(String(stepCall?.[1]?.body)) as { source: Record<string, unknown> }
      expect(body.source.kind).toBe('llm')
      expect(body.source).not.toHaveProperty('callAuditIds')
      expect(store.lastProposal).not.toHaveProperty('auditIds')
    })

    it('畸形输出：decisionError 如实报，不发 step、不静默降级', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      stubInvokeOk('我觉得应该往左推一点')

      const ok = await store.autoDecide()

      expect(ok).toBe(false)
      expect(store.decisionError).toContain('JSON')
      expect(store.lastProposal).toBeNull()
      // 只有建会话时的初始结果，没有新的执行
      expect(store.lastStep?.info).toEqual({})
      expect(countStepCalls(fetchMock)).toBe(0)
    })

    it('提议成功但 step 422：修复指令透传，提议记 executed=false', async () => {
      installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      stubInvokeOk('{"forceX": 5, "forceZ": 0}')
      stepMode = 'over'

      const ok = await store.autoDecide()

      expect(ok).toBe(false)
      expect(store.repairHint?.code).toBe('gym_force_out_of_range')
      expect(store.decisionError).toBe('')
      expect(store.lastProposal?.executed).toBe(false)
      // 没有成功的一步：来源口径保持空，不拿失败动作冒充「最近一步」
      expect(store.lastActionSource).toBeNull()
      expect(store.lastStep?.info).toEqual({})
    })

    it('出网口失败（未配 key / 冷却）：错误原样透传，不发 step', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      vi.spyOn(useLlmStore(), 'invoke').mockResolvedValue({
        ok: false,
        content: '',
        error: '未配置测试商的 API Key',
      })

      const ok = await store.autoDecide()

      expect(ok).toBe(false)
      expect(store.decisionError).toContain('未配置')
      expect(store.lastProposal).toBeNull()
      expect(countStepCalls(fetchMock)).toBe(0)
    })

    it('没有会话 / 没有观测：如实报错，不请求模型', async () => {
      installFetch()
      const store = useGymWorkbenchStore()
      const invokeSpy = stubInvokeOk('{"forceX": 1, "forceZ": 0}')

      const ok = await store.autoDecide()

      expect(ok).toBe(false)
      expect(store.decisionError).toContain('还没有选中会话')
      expect(invokeSpy).not.toHaveBeenCalled()
    })

    it('多智能体协同：每个智能体各请求一次，动作批量提交同一步', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({
        scene: { objects: [{}] },
        agents: [
          { uuid: 'agent-1', target: { x: 3, z: 0 } },
          { uuid: 'agent-2', target: { x: -1, z: 0 } },
        ],
      })
      const invoke = vi
        .spyOn(useLlmStore(), 'invoke')
        .mockResolvedValueOnce({
          ok: true,
          content: '{"forceX": 5, "forceZ": 0}',
          error: '',
          auditIds: [12],
        })
        .mockResolvedValueOnce({
          ok: true,
          content: '{"forceX": -4, "forceZ": 0}',
          error: '',
          auditIds: [13],
        })

      const ok = await store.autoDecideTeam()

      expect(ok).toBe(true)
      expect(invoke).toHaveBeenCalledTimes(2)
      expect(
        store.lastTeamRun?.proposals.map(({ uuid, action }) => ({ uuid, action })),
      ).toEqual([
        { uuid: 'agent-1', action: { forceX: 5, forceZ: 0 } },
        { uuid: 'agent-2', action: { forceX: -4, forceZ: 0 } },
      ])
      // 每个智能体那次提议都留了档：是 LLM 出的、哪版提示词、原话是什么
      expect(store.lastTeamRun?.proposals.map((item) => item.provenance.kind)).toEqual(['llm', 'llm'])
      expect(store.lastTeamRun?.proposals[0].provenance.raw).toBe('{"forceX": 5, "forceZ": 0}')
      expect(store.lastTeamRun?.executed).toBe(true)
      expect(store.lastActionSource).toBe('llm')

      const batchCall = fetchMock.mock.calls.find(
        ([input, init]) =>
          String(input).includes('/step') &&
          init?.method === 'POST' &&
          String(init.body).includes('actions'),
      )
      expect(batchCall).toBeDefined()
      const body = JSON.parse(String(batchCall?.[1]?.body)) as {
        actions: Array<{ agentUuid: string; forceX: number; forceZ: number }>
        source: {
          kind: string
          clamped: boolean
          agents: Record<string, { raw?: string; callAuditIds?: number[]; kind?: string }>
        }
      }
      expect(body.actions).toEqual([
        { agentUuid: 'agent-1', forceX: 5, forceZ: 0 },
        { agentUuid: 'agent-2', forceX: -4, forceZ: 0 },
      ])
      // 共享层：两个智能体各自的调用记录行号都收在里面，不重复
      expect(body.source).toMatchObject({ kind: 'llm', clamped: false, callAuditIds: [12, 13] })
      // 逐智能体明细也一起带上：后端按 agentUuid 拆到各自的审计行，不再只留在面板内存
      expect(body.source.agents['agent-1'].raw).toBe('{"forceX": 5, "forceZ": 0}')
      expect(body.source.agents['agent-1'].callAuditIds).toEqual([12])
      expect(body.source.agents['agent-2'].raw).toBe('{"forceX": -4, "forceZ": 0}')
      expect(body.source.agents['agent-2'].callAuditIds).toEqual([13])
      expect(body.source.agents['agent-1'].kind).toBeUndefined()
    })

    it('协同里任一提议失败：整队不动，错误指明是哪个智能体', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({
        scene: { objects: [{}] },
        agents: [
          { uuid: 'agent-1', target: { x: 3, z: 0 } },
          { uuid: 'agent-2', target: { x: -1, z: 0 } },
        ],
      })
      vi.spyOn(useLlmStore(), 'invoke')
        .mockResolvedValueOnce({ ok: true, content: '{"forceX": 5, "forceZ": 0}', error: '' })
        .mockResolvedValueOnce({ ok: true, content: '我觉得往左推', error: '' })

      const ok = await store.autoDecideTeam()

      expect(ok).toBe(false)
      expect(store.teamDecisionError).toContain('agent-2')
      expect(store.lastTeamRun).toBeNull()
      const batchCall = fetchMock.mock.calls.find(
        ([input, init]) =>
          String(input).includes('/step') &&
          init?.method === 'POST' &&
          String(init.body).includes('actions'),
      )
      expect(batchCall).toBeUndefined()
    })

    it('单智能体会话不能走协同：如实拒绝', async () => {
      installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const invokeSpy = stubInvokeOk('{"forceX": 1, "forceZ": 0}')

      const ok = await store.autoDecideTeam()

      expect(ok).toBe(false)
      expect(store.teamDecisionError).toContain('不是多智能体会话')
      expect(invokeSpy).not.toHaveBeenCalled()
    })
  })

  describe('buildProposalContext（上下文预览）', () => {
    it('没有会话 / 观测：返回可读原因，不请求模型', async () => {
      installFetch()
      const store = useGymWorkbenchStore()
      const invokeSpy = stubInvokeOk('{"forceX": 1, "forceZ": 0}')

      const noSession = await store.buildProposalContext()
      expect(noSession.ok).toBe(false)
      if (!noSession.ok) expect(noSession.error).toContain('还没有选中会话')

      // 有会话但没观测（模拟被清空）：也要给出可读原因
      store.currentSessionId = 'sess-1'
      store.lastObservation = null
      const noObservation = await store.buildProposalContext()
      expect(noObservation.ok).toBe(false)
      if (!noObservation.ok) expect(noObservation.error).toContain('还没有观测')

      expect(invokeSpy).not.toHaveBeenCalled()
    })

    it('有会话与观测：快照、messages、provider/model、forceLimit 完整', async () => {
      installFetch()
      knowledgeNow = [
        {
          id: 9,
          title: '力控经验',
          content: '接近目标时减小力度，避免冲过头。',
          tags: 'gym, 力控',
          importance: 0.8,
          createdAt: '2026-11-23T10:00:00',
          updatedAt: '2026-11-23T10:00:00',
          lastAccessedAt: '2026-11-23T10:00:00',
        },
      ]
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const llmStore = useLlmStore()

      const built = await store.buildProposalContext()

      expect(built.ok).toBe(true)
      if (!built.ok) return
      const { context } = built
      expect(context.snapshot.distance).toBe(3)
      expect(context.snapshot.forceLimit).toBe(30)
      expect(context.forceLimit).toBe(30)
      // 留档里写的是厂商代号：来源里要能按代号对上是哪家
      expect(context.provider).toBe(llmStore.providerId)
      expect(context.provider).toBe('minimax')
      expect(context.model).toBe(llmStore.model)
      expect(context.references).toEqual([
        {
          id: 9,
          title: '力控经验',
          content: '接近目标时减小力度，避免冲过头。',
          source: 'knowledge',
        },
      ])
      expect(context.messages.map((message) => message.role)).toEqual(['system', 'user'])
      expect(context.messages[0].content).toContain('references')
      const payload = JSON.parse(context.messages[1].content) as {
        force_limit: number
        safe_force_limit: number
        references: Array<{ title: string }>
      }
      expect(payload.force_limit).toBe(30)
      expect(payload.safe_force_limit).toBeCloseTo(24, 8)
      expect(payload.references[0].title).toBe('力控经验')
    })

    it('预览只读：不调用模型，也不发 step', async () => {
      const fetchMock = installFetch()
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })
      const invokeSpy = stubInvokeOk('{"forceX": 5, "forceZ": 0}')
      const stepsBefore = countStepCalls(fetchMock)

      await store.buildProposalContext()

      expect(invokeSpy).not.toHaveBeenCalled()
      expect(countStepCalls(fetchMock)).toBe(stepsBefore)
      expect(store.lastProposal).toBeNull()
    })

    it('资料检索失败不影响预览：资料为空数组', async () => {
      installFetch()
      knowledgeFails = true
      const store = useGymWorkbenchStore()
      await store.createSession({ scene: { objects: [{}] } })

      const built = await store.buildProposalContext()

      expect(built.ok).toBe(true)
      if (!built.ok) return
      expect(built.context.references).toEqual([])
      expect(built.context.messages[0].content).not.toContain('references')
    })
  })
})
