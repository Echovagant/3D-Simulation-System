// @vitest-environment jsdom
/**
 * 页面级批量评测（/ai-lab/evaluation）的冒烟网。
 *
 * 盯两件事：以页面模式铺开（不再是 overlay 弹窗），点关闭回到评测审计工作台。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import GymEvaluation from './GymEvaluation.vue'

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, useRouter: vi.fn() }
})

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response

const installFetch = (): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path === '/api/gym/sessions') return jsonResponse([])
      if (path === '/api/llm/keys') return jsonResponse([])
      if (path === '/api/llm/quota') {
        return jsonResponse({ limit: 0, used: 0, remaining: 0, unlimited: true, resetAt: '' })
      }
      return jsonResponse({ error: { code: 'http_error', message: `意外路径 ${path}`, detail: null } })
    }),
  )
}

describe('GymEvaluation（页面级批量评测）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('以页面模式铺开（不再 overlay），关闭时回到工作台', async () => {
    installFetch()
    const { useRouter } = await import('vue-router')
    const push = vi.fn()
    vi.mocked(useRouter).mockReturnValue({ push } as never)
    setActivePinia(createPinia())

    const wrapper = mount(GymEvaluation)

    expect(wrapper.find('.bev-page').exists()).toBe(true)
    expect(wrapper.find('.bev-backdrop').exists()).toBe(false)
    expect(wrapper.find('[aria-label="批量评测"]').exists()).toBe(true)

    await wrapper.find('[aria-label="关闭"]').trigger('click')
    expect(push).toHaveBeenCalledWith('/ai-lab/workbench')
    wrapper.unmount()
  })
})