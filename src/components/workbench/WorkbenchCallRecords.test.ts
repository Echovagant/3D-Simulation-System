// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import WorkbenchCallRecords from './WorkbenchCallRecords.vue'
import { useLlmStore } from '@/stores/llmStore'
import type { LlmCallRecord } from '@/services/api/llm'

/**
 * 一步对应的托管调用记录：按行号取回来列成两行一条。
 * 读得到 / 读不到 / 记录没了 / 行号变了，各自怎么说。
 */

const record = (overrides: Partial<LlmCallRecord> = {}): LlmCallRecord => ({
  id: 12,
  ts: '2026-12-06T10:00:00',
  providerId: 'minimax',
  model: 'MiniMax-M3.1-Flash',
  ok: true,
  latencyMs: 320,
  promptTokens: 812,
  completionTokens: 40,
  ...overrides,
})

const jsonResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const FAILED: LlmCallRecord = {
  id: 13,
  ts: '2026-12-06T10:00:00',
  providerId: 'minimax',
  model: 'MiniMax-M3.1-Flash',
  ok: false,
  latencyMs: 1204,
  errorCode: 'upstream_server_error',
}

type FetchMock = ReturnType<typeof vi.fn>

const installFetch = (respond: (url: string) => Promise<Response> | Response): FetchMock => {
  const mock = vi.fn(async (url: string) => respond(String(url)))
  vi.stubGlobal('fetch', mock)
  return mock
}

const mountRecords = (ids: number[]) => {
  setActivePinia(createPinia())
  const store = useLlmStore()
  const wrapper = mount(WorkbenchCallRecords, { props: { ids } })
  return { store, wrapper }
}

const rowTexts = (wrapper: ReturnType<typeof mount>) =>
  wrapper.findAll('.wb-call-record').map((item) => item.text().replace(/\s+/g, ' ').trim())

describe('WorkbenchCallRecords', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('按行号取记录：带软身份头，每次尝试两行，失败的那次标红', async () => {
    const fetchMock = installFetch(() => jsonResponse([FAILED, record()]))
    const { store, wrapper } = mountRecords([13, 12])
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/llm/calls?ids=13%2C12')
    expect(new Headers(init.headers).get('X-Owner-Token')).toBe(store.ownerToken)

    expect(rowTexts(wrapper)).toEqual([
      '#13失败：厂商服务出错 · 1204 msMiniMax / MiniMax-M3.1-Flash',
      '#12成功 · 320 msMiniMax / MiniMax-M3.1-Flash · 输入 812 · 输出 40 token',
    ])
    expect(wrapper.findAll('.wb-call-record.failed')).toHaveLength(1)
    // 记录里只有发生了什么：没有密钥、没有请求正文
    expect(wrapper.text()).not.toContain('sk-')
    wrapper.unmount()
  })

  it('取回来之前先说在读；读的时候不出空结论', async () => {
    let resolve: (response: Response) => void = () => {}
    installFetch(() => new Promise<Response>((done) => {
      resolve = done
    }))
    const { wrapper } = mountRecords([12])

    expect(wrapper.text()).toBe('读取调用记录…')
    expect(wrapper.findAll('.wb-call-record')).toHaveLength(0)

    resolve(jsonResponse([record()]))
    await flushPromises()
    expect(rowTexts(wrapper)).toHaveLength(1)
    wrapper.unmount()
  })

  it('后端不可达：如实说读不到，点「重试」再取一次', async () => {
    const fetchMock = installFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    const { wrapper } = mountRecords([12])
    await flushPromises()

    expect(wrapper.text()).toContain('调用记录暂时读不到：后端不可达。')
    expect(wrapper.find('.wb-call-retry').exists()).toBe(true)

    fetchMock.mockImplementation(async () => jsonResponse([record()]))
    await wrapper.find('.wb-call-retry').trigger('click')
    await flushPromises()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(rowTexts(wrapper)).toHaveLength(1)
    wrapper.unmount()
  })

  it('后端拒答：把后端给的原因带出来，没有重试以外的出路也不乱编', async () => {
    installFetch(() =>
      jsonResponse({ error: { code: 'unauthorized', message: '身份无效', detail: null } }, 401),
    )
    const { wrapper } = mountRecords([12])
    await flushPromises()

    expect(wrapper.text()).toContain('调用记录读不到：身份无效')
    wrapper.unmount()
  })

  it('记录已经不在了：如实说，不编一条；只回来一部分时说清差几条', async () => {
    installFetch(() => jsonResponse([]))
    const gone = mountRecords([12, 13])
    await flushPromises()
    expect(gone.wrapper.text()).toBe('这几条调用记录已经不在了。')
    gone.wrapper.unmount()

    installFetch(() => jsonResponse([record()]))
    const partial = mountRecords([12, 13])
    await flushPromises()
    expect(rowTexts(partial.wrapper)).toHaveLength(1)
    expect(partial.wrapper.text()).toContain('另有 1 条记录查不到。')
    partial.wrapper.unmount()
  })

  it('行号变了重新取；先发后到的旧应答不盖住新的', async () => {
    const pending: Array<(response: Response) => void> = []
    installFetch(
      () =>
        new Promise<Response>((done) => {
          pending.push(done)
        }),
    )
    const { wrapper } = mountRecords([12])
    await wrapper.setProps({ ids: [14] })

    // 第二次请求先回来
    pending[1](jsonResponse([{ ...record(), id: 14 }]))
    await flushPromises()
    expect(rowTexts(wrapper)).toEqual([
      '#14成功 · 320 msMiniMax / MiniMax-M3.1-Flash · 输入 812 · 输出 40 token',
    ])

    // 第一次请求后回来：已经不作数
    pending[0](jsonResponse([record()]))
    await flushPromises()
    expect(rowTexts(wrapper)).toEqual([
      '#14成功 · 320 msMiniMax / MiniMax-M3.1-Flash · 输入 812 · 输出 40 token',
    ])
    wrapper.unmount()
  })
})
