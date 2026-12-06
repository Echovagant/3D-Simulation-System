#!/usr/bin/env node
/**
 * 图标字体子集：只把源码里实际用到的 Font Awesome 图标打进字体文件和样式。
 *
 * 用法：node scripts/build-icon-font.mjs            生成并写入产物
 *       node scripts/build-icon-font.mjs --check    只核对：产物与源码不一致时退出 1（构建闸门用）
 *
 * 为什么要有这个脚本：
 * Font Awesome Free 的 solid 字体带一千九百多个图标、150 多 KB，配套样式表 57 KB，
 * 还会把 400 多 KB 的 ttf 回退文件带进构建产物；而本项目只用到四十来个图标。
 * 按源码里实际出现的图标类名取子集后，字体 4 KB，样式表只剩用到的规则。
 *
 * 图标到码点的映射直接读 Font Awesome 自己的样式表，和原来渲染用的是同一份规则；
 * 样式也是从原样式表里按规则原样挑出来的，不手抄，渲染结果因此不变。
 *
 * 顺带把「类名拼错」拦在构建期：Font Awesome 遇到不认识的类名不报错，只是渲染成空白。
 * 源码里扫到的 fa-* 类名在它的样式表里查不到，这里直接判失败。
 *
 * 产物（都入库，不要手改）：
 *   src/assets/fonts/fa-solid-900.subset.woff2
 *   src/assets/styles/icon-font.css
 */
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import subsetFont from 'subset-font'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const faDir = dirname(require.resolve('@fortawesome/fontawesome-free/package.json'))
export const OUT_FONT_REL = 'src/assets/fonts/fa-solid-900.subset.woff2'
export const OUT_CSS_REL = 'src/assets/styles/icon-font.css'
/** icon-font.css 里引用字体用的相对路径（两份产物都在 src/assets 下） */
const FONT_URL = `../fonts/${basename(OUT_FONT_REL)}`

/** WOFF2 表目录用 6 位索引引用的已知表名；索引 63 表示后面跟 4 字节表名 */
const WOFF2_KNOWN_TAGS = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE',
  'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt',
  'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar',
  'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
]

// ---- 源码扫描 ----

const SOURCE_EXT = /\.(vue|ts|tsx|js|jsx|mjs|css|scss|html)$/

async function walkSource(dir) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walkSource(full)))
    else if (SOURCE_EXT.test(entry.name)) out.push(full)
  }
  return out
}

/** 产物自己的样式表也是源码目录下的 css，不能拿来反推图标，读源码时跳过 */
async function readSourceFiles() {
  const out = []
  const add = async (abs) => {
    const rel = relative(repoRoot, abs).split('\\').join('/')
    if (rel !== OUT_CSS_REL) out.push({ file: rel, text: await readFile(abs, 'utf8') })
  }
  if (existsSync(join(repoRoot, 'index.html'))) await add(join(repoRoot, 'index.html'))
  for (const file of await walkSource(join(repoRoot, 'src'))) await add(file)
  return out
}

/**
 * 收集文本里出现的 fa-* 类名，值是它首次出现的文件。
 * 前面紧挨着字母、数字或连字符的不算：`--fa-font-…` 是自定义属性，`data-fa-…` 是数据属性。
 */
export function collectFaTokens(files) {
  const tokens = new Map()
  for (const { file, text } of files) {
    for (const m of text.matchAll(/(?<![\w-])fa-([a-z0-9]+(?:-[a-z0-9]+)*)/g)) {
      if (!tokens.has(m[1])) tokens.set(m[1], file)
    }
  }
  return tokens
}

/** 源码里不该再直接引 Font Awesome 包：图标照常显示，但完整字体和 ttf 回退文件会悄悄回到构建产物 */
export function findDirectFaImports(files) {
  return files.filter(({ text }) => /(?:from|import|require|@import)\s*\(?\s*['"]@fortawesome\//.test(text)).map(({ file }) => file)
}

// ---- 读 Font Awesome 的样式表 ----

/** 把压缩过的 CSS 切成一条条规则：{ prelude, body }；注释跳过 */
export function splitRules(css) {
  const rules = []
  let i = 0
  while (i < css.length) {
    if (css.startsWith('/*', i)) {
      i = css.indexOf('*/', i) + 2
      continue
    }
    if (/\s/.test(css[i])) {
      i++
      continue
    }
    const open = css.indexOf('{', i)
    if (open < 0) break
    const prelude = css.slice(i, open).trim()
    let depth = 0
    let close = open
    for (; close < css.length; close++) {
      if (css[close] === '{') depth++
      else if (css[close] === '}' && --depth === 0) break
    }
    rules.push({ prelude, body: css.slice(open + 1, close) })
    i = close + 1
  }
  return rules
}

const selectorClasses = (selector) => [...selector.matchAll(/\.(fa-?[a-z0-9-]*)/g)].map((m) => m[1])

/**
 * 图标 → 码点：取自 `.fa-times,.fa-xmark{--fa:"\f00d"}` 这类规则，别名与正名共用同一个码点。
 * 同时收下样式表里出现过的全部 fa-* 类名，用来区分「工具类」和「不存在的类名」。
 */
export function parseFaCss(css) {
  const icons = new Map()
  const classes = new Set()
  for (const { prelude, body } of splitRules(css)) {
    const code = /--fa:"\\([0-9a-f]+)"/.exec(body)
    for (const selector of prelude.split(',')) {
      for (const name of selectorClasses(selector)) {
        if (!name.startsWith('fa-')) continue
        classes.add(name.slice(3))
        if (code) icons.set(name.slice(3), code[1])
      }
    }
  }
  return { icons, classes }
}

/** 源码里的 fa-* 类名分成三类：图标（带码点）、工具类、Font Awesome 不认识的（拼错或 Pro 专属） */
export function resolveTokens(tokens, known) {
  const icons = new Map()
  const unknown = []
  for (const [name, file] of tokens) {
    const code = known.icons.get(name)
    if (code) icons.set(name, code)
    else if (!known.classes.has(name)) unknown.push(`fa-${name}（${file}）`)
  }
  return { icons, unknown }
}

/**
 * 按选择器筛规则，命中的整条原样保留（同一行里的别名选择器也一起留下）。
 * @media 这类包裹块递归筛，里面没有命中就整块丢弃；
 * @keyframes 按「保留下来的规则引用了哪个动画」来留，不靠动画名和类名碰巧相同。
 * @font-face 不从这里出——字体文件换成了子集，由调用方另写。
 */
export function filterCss(css, keep) {
  const keyframes = []
  const visit = (text) => {
    let out = ''
    for (const { prelude, body } of splitRules(text)) {
      if (prelude.startsWith('@font-face')) continue
      if (prelude.startsWith('@keyframes')) {
        keyframes.push({ name: prelude.replace(/^@keyframes\s+/, ''), prelude, body })
        continue
      }
      if (prelude.startsWith('@')) {
        const inner = visit(body)
        if (inner) out += `${prelude}{${inner}}`
        continue
      }
      const hit = prelude
        .split(',')
        .some((selector) => /^:(root|host)\b/.test(selector) || selectorClasses(selector).some((name) => keep.has(name)))
      if (hit) out += `${prelude}{${body}}`
    }
    return out
  }
  const rules = visit(css)
  // 动画名在声明值里是单独一个词：animation-name:fa-spin;-webkit-… 的前缀版本不用看，标准属性总在
  const animated = new Set(
    [...rules.matchAll(/[{;\s]animation(?:-name)?:([^;}]+)/g)].flatMap(([, value]) =>
      value.split(/[\s,]+/).filter((word) => word.startsWith('fa-')),
    ),
  )
  const usedKeyframes = keyframes
    .filter(({ name }) => animated.has(name))
    .map(({ prelude, body }) => `${prelude}{${body}}`)
    .join('')
  return rules + usedKeyframes
}

// ---- 读 WOFF2 的字符表：验证子集里到底有哪些码点，不靠"调用成功" ----

function readUIntBase128(buf, pos) {
  let value = 0
  for (let i = 0; i < 5; i++) {
    const byte = buf[pos.i++]
    value = (value << 7) | (byte & 0x7f)
    if ((byte & 0x80) === 0) return value
  }
  throw new Error('WOFF2 的 UIntBase128 编码超过 5 字节')
}

/** 解析 cmap 表，返回有字形（glyph id ≠ 0）的码点集合 */
export function readCmapCodepoints(table) {
  const codepoints = new Set()
  const numTables = table.readUInt16BE(2)
  const collect = (offset) => {
    const format = table.readUInt16BE(offset)
    if (format === 4) {
      const segCount = table.readUInt16BE(offset + 6) / 2
      const ends = offset + 14
      const starts = ends + segCount * 2 + 2
      const deltas = starts + segCount * 2
      const ranges = deltas + segCount * 2
      for (let s = 0; s < segCount; s++) {
        const end = table.readUInt16BE(ends + s * 2)
        const start = table.readUInt16BE(starts + s * 2)
        const delta = table.readInt16BE(deltas + s * 2)
        const rangeOffset = table.readUInt16BE(ranges + s * 2)
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let glyph
          if (rangeOffset === 0) glyph = (c + delta) & 0xffff
          else {
            glyph = table.readUInt16BE(ranges + s * 2 + rangeOffset + (c - start) * 2)
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff
          }
          if (glyph !== 0) codepoints.add(c)
        }
      }
    } else if (format === 12) {
      const numGroups = table.readUInt32BE(offset + 12)
      for (let g = 0; g < numGroups; g++) {
        const at = offset + 16 + g * 12
        const start = table.readUInt32BE(at)
        const end = table.readUInt32BE(at + 4)
        const startGlyph = table.readUInt32BE(at + 8)
        for (let c = start; c <= end && c <= 0x10ffff; c++) {
          if (startGlyph + (c - start) !== 0) codepoints.add(c)
        }
      }
    }
  }
  for (let i = 0; i < numTables; i++) {
    const at = 4 + i * 8
    const platform = table.readUInt16BE(at)
    const encoding = table.readUInt16BE(at + 2)
    if ((platform === 3 && (encoding === 1 || encoding === 10)) || (platform === 0 && encoding >= 4)) {
      collect(table.readUInt32BE(at + 4))
      break
    }
  }
  return codepoints
}

/**
 * 读出 WOFF2 字体的字符表。
 * WOFF2 把所有表拼成一条 brotli 流；表目录里每张表记的是它在流里的长度，按顺序累加得到偏移。
 */
export function readWoff2Codepoints(buf) {
  if (buf.length < 48 || buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error('不是 WOFF2 文件')
  const numTables = buf.readUInt16BE(12)
  const compressedSize = buf.readUInt32BE(20)
  const pos = { i: 48 }
  let offset = 0
  let cmap = null
  for (let t = 0; t < numTables; t++) {
    const flags = buf[pos.i++]
    const tag = (flags & 0x3f) === 0x3f ? buf.toString('latin1', (pos.i += 4) - 4, pos.i) : WOFF2_KNOWN_TAGS[flags & 0x3f]
    const origLength = readUIntBase128(buf, pos)
    let storedLength = origLength
    if ((tag === 'glyf' || tag === 'loca') && flags >> 6 !== 3) storedLength = readUIntBase128(buf, pos)
    if (tag === 'cmap') cmap = { offset, length: origLength }
    offset += storedLength
  }
  if (!cmap) throw new Error('WOFF2 里没有 cmap 表')
  const stream = brotliDecompressSync(buf.subarray(pos.i, pos.i + compressedSize))
  if (stream.length < cmap.offset + cmap.length) throw new Error('WOFF2 解压后的数据比表目录声明的短')
  return readCmapCodepoints(stream.subarray(cmap.offset, cmap.offset + cmap.length))
}

// ---- 生成 ----

/**
 * 生成子集字体和样式。
 * files 不传时读仓库源码（根 index.html + src/ 下会写图标类名的文件）。
 * 返回值里 lost 是「源码用到了、但筛完的样式表里没有」的类名——筛规则有漏时它不为空，正常恒为空；
 * direct 是仍在直接引 Font Awesome 包的源码文件，正常恒为空。
 */
export async function buildIconFont({ files } = {}) {
  const sources = files ?? (await readSourceFiles())
  const faCss = await readFile(join(faDir, 'css', 'fontawesome.min.css'), 'utf8')
  const faSolidCss = await readFile(join(faDir, 'css', 'solid.min.css'), 'utf8')
  const fullFont = await readFile(join(faDir, 'webfonts', 'fa-solid-900.woff2'))

  const tokens = collectFaTokens(sources)
  const { icons, unknown } = resolveTokens(tokens, parseFaCss(`${faCss}\n${faSolidCss}`))

  // 子集按码点取：别名和正名指向同一个字形，只要一份
  const codepoints = [...new Set(icons.values())].map((hex) => parseInt(hex, 16)).sort((a, b) => a - b)
  const font = Buffer.from(await subsetFont(fullFont, String.fromCodePoint(...codepoints), { targetFormat: 'woff2' }))

  // 样式：.fa 基类 + 源码里用到的 fa-* 类名，涉及的规则原样保留，先后顺序同原样式表
  const keep = new Set(['fa', ...[...tokens.keys()].map((name) => `fa-${name}`)])
  const kept = filterCss(`${faCss}\n${faSolidCss}`, keep)

  // @font-face 沿用原样式表那一条（字体族、字重、font-display 都跟着上游走），只换字体地址。
  // 原来还带一个 ttf 回退地址，是给不支持 WOFF2 的老浏览器用的，现在不值得为它多发 400 多 KB
  const fontFaceBody = splitRules(faSolidCss).find(({ prelude }) => prelude === '@font-face')?.body
  if (!fontFaceBody) throw new Error('Font Awesome 的 solid.min.css 里找不到 @font-face 规则')
  const fontFace = `@font-face{${fontFaceBody.replace(/src:[^;}]*(;|$)/, `src:url("${FONT_URL}") format("woff2");`)}}`

  const license = faSolidCss.slice(0, faSolidCss.indexOf('*/') + 2)
  const css =
    `${license}\n` +
    '/* 由 scripts/build-icon-font.mjs 生成：只含本项目用到的图标与工具类，不要手改；\n' +
    '   源码里新增或删除 fa-* 类名后跑 npm run gen:icon-font 重新生成。 */\n' +
    `${fontFace}\n${kept.replaceAll('}{', '}\n')}\n`

  const generated = parseFaCss(css)
  const lost = [...tokens.keys()].filter((name) => !generated.classes.has(name)).map((name) => `fa-${name}`)
  return {
    font,
    css,
    icons,
    unknown,
    lost,
    direct: findDirectFaImports(sources),
    glyphs: codepoints.length,
    fullBytes: fullFont.length,
  }
}

/** 子集字体里实际有的码点，要和源码要求的逐个对上 */
export function diffCodepoints(font, icons) {
  const have = readWoff2Codepoints(font)
  const want = new Set([...icons.values()].map((hex) => parseInt(hex, 16)))
  const name = (c) => `U+${c.toString(16)}`
  return {
    missing: [...want].filter((c) => !have.has(c)).map(name),
    extra: [...have].filter((c) => !want.has(c)).map(name),
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  try {
    const check = process.argv.includes('--check')
    const out = await buildIconFont()

    if (out.unknown.length > 0) {
      console.error('❌ 源码里有 Font Awesome 不认识的图标类名（界面上会渲染成空白）：')
      for (const line of out.unknown) console.error(`  - ${line}`)
    }
    if (out.lost.length > 0) console.error(`❌ 生成的样式表里缺这些类名的规则：${out.lost.join('、')}`)
    if (out.direct.length > 0) console.error(`❌ 这些源码文件还在直接引 Font Awesome 包，请改用 fa-* 类名：${out.direct.join('、')}`)
    const diff = diffCodepoints(out.font, out.icons)
    if (diff.missing.length > 0 || diff.extra.length > 0) {
      console.error(`❌ 子集字体与源码要求的码点对不上：缺 ${diff.missing.join(' ') || '无'}；多 ${diff.extra.join(' ') || '无'}`)
    }
    if (out.unknown.length > 0 || out.lost.length > 0 || out.direct.length > 0 || diff.missing.length > 0 || diff.extra.length > 0) {
      process.exit(1)
    }

    console.log(
      `图标 ${out.glyphs} 个字形（源码引用 ${out.icons.size} 个类名）· 字体 ${(out.font.length / 1024).toFixed(2)} KB` +
        `（完整版 ${(out.fullBytes / 1024).toFixed(0)} KB）· 样式 ${(out.css.length / 1024).toFixed(2)} KB`,
    )

    const outFont = join(repoRoot, OUT_FONT_REL)
    const outCss = join(repoRoot, OUT_CSS_REL)
    if (check) {
      const stale = []
      if (!existsSync(outFont) || !(await readFile(outFont)).equals(out.font)) stale.push(OUT_FONT_REL)
      if (!existsSync(outCss) || (await readFile(outCss, 'utf8')) !== out.css) stale.push(OUT_CSS_REL)
      if (stale.length > 0) {
        console.error(`❌ 图标字体产物与源码不一致：${stale.join('、')}（跑 npm run gen:icon-font 重新生成）`)
        process.exit(1)
      }
      console.log('OK: 图标字体子集与源码一致')
    } else {
      await mkdir(dirname(outFont), { recursive: true })
      await writeFile(outFont, out.font)
      await writeFile(outCss, out.css)
      console.log(`已写入 ${OUT_FONT_REL}、${OUT_CSS_REL}`)
    }
  } catch (err) {
    console.error(`❌ 生成图标字体失败：${err.message}`)
    process.exit(1)
  }
}
