/**
 * 实验报告生成器回归网。
 *
 * 盯的是「报告能不能独立打开、用户数据会不会被当成标签执行、字段缺失是否留白」：
 * 报告是导出物，一旦把记录里的名称原样拼进 HTML，就变成了注入面。
 */
import { describe, expect, it } from 'vitest'
import type { ExperimentRun } from '@/stores/experimentRunStore'
import {
  buildExperimentReport,
  buildExperimentReportFileName,
  escapeReportHtml,
  sanitizeReportFileName,
} from './experimentReport'

const makeRun = (overrides: Partial<ExperimentRun> = {}): ExperimentRun => ({
  id: 'run-1',
  name: '自由落体 · 第 1 次',
  createdAt: '2026-03-04T05:06:07.000Z',
  source: { kind: 'preset', id: 'free-fall', name: '自由落体' },
  config: { gravity: -9.8, friction: 0.1, restitution: 0.5, simulationSpeed: 1 },
  objectCount: 3,
  simulationTime: 4.25,
  recordedFrames: 85,
  ...overrides,
})

describe('实验报告 —— 内容完整性', () => {
  it('包含标题、生成时间、名称、场景、配置与指标', () => {
    const html = buildExperimentReport(makeRun())

    expect(html).toContain('<!doctype html>')
    expect(html).toContain('实验报告')
    expect(html).toContain('生成时间：')
    expect(html).toContain('自由落体 · 第 1 次')
    expect(html).toContain('自由落体')
    expect(html).toContain('3 个')
    expect(html).toContain('4.25 秒')
    expect(html).toContain('85 帧')
    expect(html).toContain('关键配置')
    expect(html).toContain('-9.80')
    expect(html).toContain('仿真速度')
    expect(html).toContain('参数 JSON')
    expect(html).toContain('结论')
    expect(html).toContain('备注')
  })

  it('参数 JSON 经过转义后仍保留真实数值', () => {
    const html = buildExperimentReport(makeRun())

    expect(html).toContain('&quot;gravity&quot;: -9.8')
    expect(html).toContain('&quot;objectCount&quot;: 3')
    expect(html).toContain('&quot;recordedFrames&quot;: 85')
  })

  it('自包含：没有脚本和外链资源', () => {
    const html = buildExperimentReport(makeRun())

    expect(html).not.toContain('<script')
    expect(html).not.toContain('http://')
    expect(html).not.toContain('https://')
    expect(html).not.toContain('<link')
  })

  it('未采集的指标不编号码，只说明未采集', () => {
    const html = buildExperimentReport(makeRun())

    expect(html).toContain('下落距离')
    expect(html).toContain('未采集')
  })
})

describe('实验报告 —— 转义与空值', () => {
  it('名称里的标签被转义，不会成为页面结构', () => {
    const html = buildExperimentReport(
      makeRun({
        name: '<script>alert("x")</script>',
        source: { kind: 'scene', id: 's1', name: '<img src=x onerror=alert(1)>' },
      }),
    )

    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('空名称显示「—」', () => {
    const html = buildExperimentReport(
      makeRun({
        name: '   ',
        source: { kind: 'scene', id: '', name: '' },
      }),
    )

    expect(html).toContain('实验名称：—')
    expect(html).toContain('<td>—</td>')
  })

  it('坏时间戳原样显示而不是抛异常', () => {
    const html = buildExperimentReport(makeRun({ createdAt: '不是时间' }))

    expect(html).toContain('不是时间')
  })

  it('escapeReportHtml 覆盖五个特殊字符', () => {
    expect(escapeReportHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;')
  })
})

describe('实验报告 —— 下载文件名', () => {
  it('格式为「实验报告-名称-时间戳.html」', () => {
    expect(buildExperimentReportFileName(makeRun())).toMatch(
      /^实验报告-自由落体 · 第 1 次-\d{8}-\d{6}\.html$/,
    )
  })

  it('非法文件名字符被替换，空名回退为「未命名运行」', () => {
    expect(buildExperimentReportFileName(makeRun({ name: 'a/b:c*?' }))).toMatch(
      /^实验报告-a-b-c-\d{8}-\d{6}\.html$/,
    )
    expect(sanitizeReportFileName('   ')).toBe('未命名运行')
    expect(sanitizeReportFileName('CON')).toBe('CON-运行')
  })
})
