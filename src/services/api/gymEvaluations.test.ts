import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cancelGymEvaluation,
  createGymEvaluation,
  getGymEvaluation,
  getGymEvaluationResults,
} from './gymEvaluations'

/**
 * 批量评测任务客户端的契约网：路径、方法、软身份头、请求体形状。
 * 契约按后端并行实现的 `/api/gym/evaluations` 端点编写。
 */

/** apiRequest 会把 headers 包成 Headers 实例再传给 fetch：按 Headers 读 */
const headerOf = (init: RequestInit | undefined, name: string): string | null =>
  new Headers(init?.headers).get(name)

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('gymEvaluations 客户端', () => {
  it('createGymEvaluation：POST /api/gym/evaluations，带 owner token 与提交体', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ jobId: 'job-1' }, 202))
    vi.stubGlobal('fetch', fetchMock)

    const result = await createGymEvaluation('owner-1', {
      label: '套件 A',
      suite: {
        id: 'suite-1',
        name: '套件 A',
        tasks: [
          { id: 't1', name: '任务 1', scene: { objects: [] }, target: { x: 1, z: 2 }, maxSteps: 50 },
        ],
      },
      policies: ['constant', 'llm'],
      concurrency: 2,
      llm: { decisionInterval: 5 },
    })

    expect(result).toEqual({ jobId: 'job-1' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/gym/evaluations')
    expect(init.method).toBe('POST')
    expect(headerOf(init, 'X-Owner-Token')).toBe('owner-1')
    expect(JSON.parse(init.body as string)).toEqual({
      label: '套件 A',
      suite: {
        id: 'suite-1',
        name: '套件 A',
        tasks: [
          { id: 't1', name: '任务 1', scene: { objects: [] }, target: { x: 1, z: 2 }, maxSteps: 50 },
        ],
      },
      policies: ['constant', 'llm'],
      concurrency: 2,
      llm: { decisionInterval: 5 },
    })
  })

  it('createGymEvaluation：可选字段缺省时不发空字段', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ jobId: 'job-2' }, 202))
    vi.stubGlobal('fetch', fetchMock)

    await createGymEvaluation('owner-1', {
      suite: { id: 's', name: 'n', tasks: [] },
      policies: ['constant'],
      concurrency: 1,
    })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(init.body as string) as Record<string, unknown>
    expect(body).not.toHaveProperty('label')
    expect(body).not.toHaveProperty('llm')
  })

  it('getGymEvaluation：GET 任务状态，jobId 要编码', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ jobId: 'a/b', status: 'running', total: 4, done: 1 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const status = await getGymEvaluation('owner-1', 'a/b')

    expect(status.status).toBe('running')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/gym/evaluations/a%2Fb')
    expect(init.method).toBeUndefined()
    expect(headerOf(init, 'X-Owner-Token')).toBe('owner-1')
  })

  it('getGymEvaluationResults：GET /results', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ runs: [], summary: {} }))
    vi.stubGlobal('fetch', fetchMock)

    const result = await getGymEvaluationResults('owner-1', 'job-1')

    expect(result).toEqual({ runs: [], summary: {} })
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/gym/evaluations/job-1/results')
  })

  it('cancelGymEvaluation：POST /cancel', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ jobId: 'job-1', status: 'canceled' }, 202))
    vi.stubGlobal('fetch', fetchMock)

    const receipt = await cancelGymEvaluation('owner-1', 'job-1')

    expect(receipt).toEqual({ jobId: 'job-1', status: 'canceled' })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/gym/evaluations/job-1/cancel')
    expect(init.method).toBe('POST')
    expect(headerOf(init, 'X-Owner-Token')).toBe('owner-1')
  })
})
