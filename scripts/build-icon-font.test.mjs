/**
 * build-icon-font.mjs 的测试（node:test，`npm run verify:icon-font` 先跑这里再跑 --check）。
 * 扫描、筛规则、读字符表都是纯函数，直接喂样例；
 * 最后一组跑真实生成，拿 Font Awesome 自带的 woff2 / ttf 两种文件互相对照。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import {
  buildIconFont,
  collectFaTokens,
  diffCodepoints,
  filterCss,
  parseFaCss,
  readCmapCodepoints,
  readWoff2Codepoints,
  resolveTokens,
} from './build-icon-font.mjs'

const require = createRequire(import.meta.url)
const faDir = dirname(require.resolve('@fortawesome/fontawesome-free/package.json'))

test('扫描：模板、属性、字符串里的图标类名都收；自定义属性和数据属性不算', () => {
  const tokens = collectFaTokens([
    { file: 'A.vue', text: `<i class="fa fa-solid fa-play" :icon="'fa-times'"/>` },
    { file: 'B.vue', text: `.x{--fa-animation-duration:2s}\n<span data-fa-flag="1"></span>` },
    { file: 'C.ts', text: `const spin = 'fa-spin'\nconst dup = "fa-play"` },
  ])
  assert.deepEqual([...tokens], [
    ['solid', 'A.vue'],
    ['play', 'A.vue'],
    ['times', 'A.vue'],
    ['spin', 'C.ts'],
  ])
})

test('读样式表：别名规则里每个名字拿到同一个码点；工具类只记类名', () => {
  const { icons, classes } = parseFaCss(
    `.fa,.fas{display:inline-block}.fa-close,.fa-times,.fa-xmark{--fa:"\\f00d"}.fa-spin{animation-name:fa-spin}`,
  )
  assert.equal(icons.get('times'), 'f00d')
  assert.equal(icons.get('xmark'), 'f00d')
  assert.equal(icons.has('spin'), false)
  assert.deepEqual([...classes].sort(), ['close', 'spin', 'times', 'xmark'])
})

test('分类：带码点的是图标，纯工具类放过，查不到的连文件一起报', () => {
  const known = { icons: new Map([['times', 'f00d']]), classes: new Set(['spin', 'times']) }
  const tokens = new Map([
    ['times', 'a.vue'],
    ['spin', 'b.vue'],
    ['timse', 'c.vue'],
  ])
  assert.deepEqual(resolveTokens(tokens, known), {
    icons: new Map([['times', 'f00d']]),
    unknown: ['fa-timse（c.vue）'],
  })
})

const sample = `
/*! license */
:host,:root{--fa-font-solid:normal 900 1em/1 "X"}
@font-face{font-family:"X";src:url(../a.woff2) format("woff2"),url(../a.ttf) format("truetype")}
.fa{display:inline-block}
.fa-brands,.fa-solid,.fas{font-weight:900}
.fa-beat,.fa-spin{animation-delay:0s}
.fa-spin{animation-name:fa-spin}
.fa-beat{animation-name:fa-beat}
.fa-times{--fa:"\\f00d"}
@keyframes fa-beat{from{opacity:1}}
@keyframes fa-spin{from{transform:rotate(0deg)}}
@media (prefers-reduced-motion:reduce){.fa-beat,.fa-spin{animation-duration:1ms}.fa-bounce{animation-duration:1ms}}
`
const keep = new Set(['fa', 'fa-solid', 'fa-spin', 'fa-times'])

test('筛规则：命中的整条原样留下，同一行的别名跟着留；没命中的丢掉', () => {
  const out = filterCss(sample, keep)
  assert.ok(out.includes(':host,:root{--fa-font-solid:normal 900 1em/1 "X"}'))
  assert.ok(out.includes('.fa{display:inline-block}'))
  assert.ok(out.includes('.fa-brands,.fa-solid,.fas{font-weight:900}'))
  assert.ok(out.includes('.fa-beat,.fa-spin{animation-delay:0s}'))
  assert.ok(out.includes('.fa-spin{animation-name:fa-spin}'))
  assert.ok(out.includes('.fa-times{--fa:"\\f00d"}'))
  assert.ok(out.includes('@media (prefers-reduced-motion:reduce){.fa-beat,.fa-spin{animation-duration:1ms}}'))
  assert.ok(!out.includes('@font-face'))
  assert.ok(!out.includes('.fa-beat{'))
  assert.ok(!out.includes('fa-bounce'))
})

test('筛规则：动画只留被保留下来的规则引用到的 @keyframes', () => {
  const out = filterCss(sample, keep)
  assert.ok(out.includes('@keyframes fa-spin{from{transform:rotate(0deg)}}'))
  assert.ok(!out.includes('@keyframes fa-beat'))
  // 只用到 fa-beat 时反过来：留 fa-beat 的动画、丢 fa-spin 的
  const beatOnly = filterCss(sample, new Set(['fa', 'fa-beat']))
  assert.ok(beatOnly.includes('@keyframes fa-beat{from{opacity:1}}'))
  assert.ok(!beatOnly.includes('@keyframes fa-spin'))
})

test('筛规则：包裹块里一条都没命中时整块丢掉', () => {
  assert.equal(filterCss('@media print{.fa-beat{color:red}}', new Set(['fa'])), '')
})

test('读字符表：不是 WOFF2 就报错', () => {
  assert.throws(() => readWoff2Codepoints(Buffer.from('not a font at all, definitely longer than 48 bytes........')), /不是 WOFF2/)
  assert.throws(() => readWoff2Codepoints(Buffer.alloc(10)), /不是 WOFF2/)
})

test('读字符表：同一套字形的 woff2 和 ttf 读出来是同一批码点', () => {
  const woff2 = readFileSync(join(faDir, 'webfonts', 'fa-solid-900.woff2'))
  const ttf = readFileSync(join(faDir, 'webfonts', 'fa-solid-900.ttf'))
  // ttf 没有压缩容器：表目录里每项 16 字节，前 4 字节是表名，后 8 字节是偏移和长度
  const entry = Array.from({ length: ttf.readUInt16BE(4) }, (_, i) => 12 + i * 16)
    .find((at) => ttf.toString('latin1', at, at + 4) === 'cmap')
  const start = ttf.readUInt32BE(entry + 8)
  const fromTtf = readCmapCodepoints(ttf.subarray(start, start + ttf.readUInt32BE(entry + 12)))
  const fromWoff2 = readWoff2Codepoints(woff2)
  assert.ok(fromWoff2.size > 1000, `完整字体的码点数不对劲：${fromWoff2.size}`)
  assert.deepEqual([...fromWoff2].sort((a, b) => a - b), [...fromTtf].sort((a, b) => a - b))
})

test('真实生成（仓库源码）：子集字符表与要求逐个一致，两次生成字节相同，样式表不丢类名', async () => {
  const out = await buildIconFont()
  assert.deepEqual(out.unknown, [])
  assert.deepEqual(out.lost, [])
  // 入口只引子集样式；谁再直接引完整包，完整字体和 ttf 回退文件就回来了
  assert.deepEqual(out.direct, [])
  assert.deepEqual(diffCodepoints(out.font, out.icons), { missing: [], extra: [] })
  assert.equal(out.glyphs, out.icons.size)
  // 子集没生效（工具把原字体原样吐回来）时，这条会先红
  assert.ok(out.font.length < out.fullBytes / 8, `子集 ${out.font.length} B，完整字体 ${out.fullBytes} B`)
  assert.match(out.css, /@font-face\{[^}]*url\("\.\.\/fonts\/fa-solid-900\.subset\.woff2"\) format\("woff2"\)/)
  assert.ok(!out.css.includes('.ttf'))

  const again = await buildIconFont()
  assert.ok(again.font.equals(out.font))
  assert.equal(again.css, out.css)
})

test('真实生成（样例源码）：拼错的类名被报出来，图标只取样例里的，对账逐个比', async () => {
  const out = await buildIconFont({
    files: [
      { file: 'Sample.vue', text: `<i class="fa fa-solid fa-play fa-plya"/>` },
      { file: 'main.ts', text: `import '@fortawesome/fontawesome-free/css/all.min.css'` },
    ],
  })
  assert.deepEqual(out.unknown, ['fa-plya（Sample.vue）'])
  assert.deepEqual(out.direct, ['main.ts'])
  assert.deepEqual([...out.icons], [['play', 'f04b']])
  assert.deepEqual(diffCodepoints(out.font, out.icons), { missing: [], extra: [] })
  // 要一个字体里没有的码点，报缺；字体里多出来的，也报名字
  assert.deepEqual(diffCodepoints(out.font, new Map([['ghost', 'ffff']])), { missing: ['U+ffff'], extra: ['U+f04b'] })
})
