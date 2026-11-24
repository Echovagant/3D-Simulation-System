/**
 * 实验报告生成：把一条运行记录导出成自包含的 HTML。
 *
 * 用浏览器自带的打印能力而不是 PDF 库：报告只需要「能下载、能打印」，
 * 不新增依赖，离线也能直接打开。
 *
 * 运行记录里的名称、来源、时间戳都可能被用户改过，拼进 HTML 之前一律转义，
 * 避免记录里的标签被当成页面结构执行。
 */
import type { ExperimentRun, ExperimentRunSource } from '@/stores/experimentRunStore'

const SOURCE_LABEL: Record<ExperimentRunSource['kind'], string> = {
  preset: '预设',
  scene: '场景',
  handoff: '编辑器交接',
}

/** HTML 转义：覆盖文本节点与属性值里需要转义的五个字符 */
export const escapeReportHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** 空字段统一显示「—」；有值才转义 */
const displayText = (value: string | null | undefined): string =>
  typeof value === 'string' && value.trim() ? escapeReportHtml(value) : '—'

/** 固定小数展示；非有限值降级成「—」，不把 NaN 打进报告 */
const formatFixed = (value: number, digits: number): string =>
  Number.isFinite(value) ? value.toFixed(digits) : '—'

/** 时间戳转本地可读时间；坏时间戳原样返回（由调用方转义） */
const formatDateTime = (value: string | Date): string => {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return typeof value === 'string' ? value : ''
  return date.toLocaleString('zh-CN', { hour12: false })
}

const sourceLabel = (source: ExperimentRunSource): string =>
  `${SOURCE_LABEL[source.kind] ?? '未知来源'} · ${source.name}`

/** Windows 保留名：`CON.html` 之类建不出来，得加后缀躲开 */
const RESERVED_FILE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

/**
 * 文件名安全化：去掉控制字符，把 Windows 非法字符换成横线，
 * 收敛空白并限长，最后去掉首尾会惹麻烦的点、空格与横线。
 */
export const sanitizeReportFileName = (name: string): string => {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]+/g, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .replace(/^[\s.-]+|[\s.-]+$/g, '')

  if (!cleaned) return '未命名运行'
  return RESERVED_FILE_NAME.test(cleaned) ? `${cleaned}-运行` : cleaned
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

/** 文件名时间戳：`YYYYMMDD-HHmmss`；坏时间戳退回当前时间 */
const fileTimestamp = (iso: string): string => {
  const parsed = new Date(iso)
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(
    date.getHours(),
  )}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
}

/** 报告下载文件名：`实验报告-<名称>-<时间戳>.html` */
export const buildExperimentReportFileName = (run: ExperimentRun): string => {
  const base = sanitizeReportFileName(run.name || run.source.name)
  return `实验报告-${base}-${fileTimestamp(run.createdAt)}.html`
}

/**
 * 关键指标：只列 ExperimentRun 真实采集到的量。
 *
 * 下落距离、穿透、静止帧等需要在运行时逐帧测量，当前记录结构里没有这些字段，
 * 报告里不编号码，只如实说明未采集。
 */
const buildMetricRows = (run: ExperimentRun): Array<[string, string]> => {
  const rows: Array<[string, string]> = [
    ['物体数量', `${Math.max(0, Math.round(run.objectCount))} 个`],
    ['仿真时长', `${formatFixed(Math.max(0, run.simulationTime), 2)} 秒`],
  ]
  const frames = Math.max(0, Math.round(run.recordedFrames))
  if (frames > 0) rows.push(['录制帧数', `${frames} 帧`])
  return rows
}

/** 结论提示：只陈述记录里的参数与计数，不做因果推断 */
const buildConclusionParagraphs = (run: ExperimentRun): string[] => {
  const source = `${SOURCE_LABEL[run.source.kind] ?? '未知来源'}「${run.source.name}」`
  const objectCount = Math.max(0, Math.round(run.objectCount))
  const simSeconds = Math.max(0, run.simulationTime)
  const frames = Math.max(0, Math.round(run.recordedFrames))

  const paragraphs = [
    `本次实验以${source}为来源，共载入 ${objectCount} 个物体。`,
    `仿真累计推进 ${simSeconds.toFixed(2)} 秒，录制 ${frames} 帧。`,
  ]

  if (frames > 0 && simSeconds > 0) {
    paragraphs.push(
      `按录制帧数估算，平均每帧对应约 ${((simSeconds / frames) * 1000).toFixed(1)} 毫秒仿真时间。`,
    )
  } else if (frames === 0) {
    paragraphs.push('本次运行未录制帧数据，无法估算采样间隔。')
  }

  paragraphs.push(
    `环境参数为重力 ${formatFixed(run.config.gravity, 2)} m/s²、摩擦 ${formatFixed(run.config.friction, 2)}、弹性 ${formatFixed(run.config.restitution, 2)}，仿真速度 ${formatFixed(run.config.simulationSpeed, 2)}x。`,
  )
  paragraphs.push(
    '以上仅为该次运行的参数与计数，不构成对实验现象的因果判断；需要比较时，请以相同参数重跑后的结果为准。',
  )

  return paragraphs
}

/** 生成可下载、可打印的自包含实验报告 HTML（内联样式，无外链、无脚本） */
export const buildExperimentReport = (run: ExperimentRun): string => {
  const runName = displayText(run.name)
  const sceneName = displayText(run.source.name)
  const sourceText = displayText(sourceLabel(run.source))
  const createdAt = displayText(formatDateTime(run.createdAt))
  const generatedAt = displayText(formatDateTime(new Date()))

  const overviewRows: Array<[string, string]> = [
    ['实验名称', runName],
    ['运行时间', createdAt],
    // 记录结构里没有「运行状态」字段，不臆造，按空值显示
    ['运行状态', '—'],
    ['来源', sourceText],
    ['场景名称', sceneName],
    ['物体数量', `${Math.max(0, Math.round(run.objectCount))} 个`],
    ['仿真时长', `${formatFixed(run.simulationTime, 2)} 秒`],
    ['录制帧数', `${Math.max(0, Math.round(run.recordedFrames))} 帧`],
  ]

  const configRows: Array<[string, string, string]> = [
    ['重力', formatFixed(run.config.gravity, 2), 'm/s²'],
    ['摩擦', formatFixed(run.config.friction, 2), '—'],
    ['弹性', formatFixed(run.config.restitution, 2), '—'],
    ['仿真速度', formatFixed(run.config.simulationSpeed, 2), '倍'],
  ]

  const metrics = buildMetricRows(run)

  const paramsJson = JSON.stringify(
    {
      config: run.config,
      objectCount: run.objectCount,
      simulationTime: run.simulationTime,
      recordedFrames: run.recordedFrames,
    },
    null,
    2,
  )

  const overviewHtml = overviewRows
    .map(
      ([label, value]) =>
        `          <tr><th scope="row">${label}</th><td>${value}</td></tr>`,
    )
    .join('\n')

  const configHtml = configRows
    .map(
      ([label, value, unit]) =>
        `          <tr><td>${escapeReportHtml(label)}</td><td>${value}</td><td>${escapeReportHtml(unit)}</td></tr>`,
    )
    .join('\n')

  const metricHtml = metrics
    .map(
      ([label, value]) =>
        `          <tr><th scope="row">${escapeReportHtml(label)}</th><td>${escapeReportHtml(value)}</td></tr>`,
    )
    .join('\n')

  const conclusionHtml = buildConclusionParagraphs(run)
    .map((paragraph) => `        <p>${escapeReportHtml(paragraph)}</p>`)
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>实验报告 · ${runName}</title>
<style>
  @page {
    size: A4;
    margin: 16mm 14mm;
  }

  * {
    box-sizing: border-box;
  }

  html,
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111111;
  }

  body {
    font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui,
      -apple-system, "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.65;
  }

  .report {
    width: 100%;
    max-width: 182mm;
    margin: 0 auto;
    padding: 10mm 0 6mm;
  }

  .report-head {
    padding-bottom: 8px;
    border-bottom: 2px solid #111111;
  }

  h1 {
    margin: 0;
    font-size: 20px;
    line-height: 1.35;
    letter-spacing: 0.02em;
  }

  .report-name {
    margin: 4px 0 0;
    font-size: 13px;
    color: #333333;
  }

  .report-generated {
    margin: 2px 0 0;
    font-family: "Consolas", "Courier New", monospace;
    font-size: 11px;
    color: #555555;
  }

  section {
    margin-top: 16px;
    break-inside: avoid;
    page-break-inside: avoid;
  }

  h2 {
    margin: 0 0 6px;
    padding-bottom: 3px;
    font-size: 14px;
    border-bottom: 1px solid #999999;
    break-after: avoid;
    page-break-after: avoid;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }

  th,
  td {
    padding: 5px 8px;
    border: 1px solid #aaaaaa;
    text-align: left;
    vertical-align: top;
  }

  thead th {
    background: #f0f0f0;
    font-weight: 600;
  }

  tbody th[scope="row"] {
    width: 26%;
    background: #f7f7f7;
    font-weight: 600;
  }

  .metric-note,
  .notes-hint {
    margin: 6px 0 0;
    font-size: 10px;
    color: #666666;
  }

  pre.params {
    margin: 0;
    padding: 8px 10px;
    border: 1px solid #aaaaaa;
    background: #f7f7f7;
    font-family: "Consolas", "Courier New", monospace;
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .notes-box {
    min-height: 34mm;
    border: 1px solid #aaaaaa;
    background-image: repeating-linear-gradient(
      to bottom,
      transparent 0,
      transparent 8.5mm,
      #d8d8d8 8.5mm,
      #d8d8d8 8.6mm
    );
  }

  .conclusion p {
    margin: 0 0 6px;
  }

  .conclusion p:last-child {
    margin-bottom: 0;
  }

  .report-foot {
    margin-top: 20px;
    padding-top: 6px;
    border-top: 1px solid #aaaaaa;
    font-size: 10px;
    color: #666666;
    text-align: center;
  }

  @media print {
    .report {
      max-width: none;
      padding: 0;
    }

    section {
      break-inside: avoid;
      page-break-inside: avoid;
    }
  }
</style>
</head>
<body>
  <main class="report">
    <header class="report-head">
      <h1>实验报告</h1>
      <p class="report-name">实验名称：${runName}</p>
      <p class="report-generated">生成时间：${generatedAt}</p>
    </header>

    <section>
      <h2>运行概况</h2>
      <table>
        <tbody>
${overviewHtml}
        </tbody>
      </table>
    </section>

    <section>
      <h2>关键配置</h2>
      <table>
        <thead>
          <tr><th scope="col">参数</th><th scope="col">取值</th><th scope="col">单位</th></tr>
        </thead>
        <tbody>
${configHtml}
        </tbody>
      </table>
    </section>

    <section>
      <h2>关键指标</h2>
      <table>
        <tbody>
${metricHtml}
        </tbody>
      </table>
      <p class="metric-note">当前运行记录未采集下落距离、穿透、静止帧等指标，故不列出。</p>
    </section>

    <section>
      <h2>参数 JSON</h2>
      <pre class="params">${escapeReportHtml(paramsJson)}</pre>
    </section>

    <section class="conclusion">
      <h2>结论</h2>
${conclusionHtml}
    </section>

    <section>
      <h2>备注</h2>
      <p class="notes-hint">可打印后手写，或在浏览器中直接编辑本页后另存。</p>
      <div class="notes-box"></div>
    </section>

    <footer class="report-foot">由 3D Simulation System 生成</footer>
  </main>
</body>
</html>`
}

/** 下载报告：Blob + 临时 `<a download>`，不依赖任何后端或第三方库 */
export const downloadExperimentReport = (run: ExperimentRun): void => {
  if (typeof document === 'undefined') return

  const html = buildExperimentReport(run)
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = buildExperimentReportFileName(run)
  link.rel = 'noopener'

  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)

  // 立刻 revoke 会把还没开始的下载掐掉——延后释放
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
