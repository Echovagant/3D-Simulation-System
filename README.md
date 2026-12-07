<h1 align="center">
  <img src="src/assets/images/logo.svg" alt="" width="42" height="42" />
  3D 仿真系统
</h1>
<p align="center"><b>基于 Vue 3 + Three.js + Rapier3D 的 Web3D 场景编辑与物理仿真平台</b></p>

<p align="center">
  <a href="https://www.npmjs.com/package/vue"><img alt="Vue 3.5.44" src="https://img.shields.io/badge/Vue-3.5.44-42b883?logo=vuedotjs&logoColor=35495e"></a>
  <a href="https://threejs.org/"><img alt="Three.js 0.187.0" src="https://img.shields.io/badge/Three.js-0.187.0-000000?logo=threedotjs&logoColor=000000"></a>
  <a href="https://rapier.rs/"><img alt="Rapier3D 0.21.0" src="https://img.shields.io/badge/Rapier3D-0.21.0-f47d21?logo=rust&logoColor=000000"></a>
  <a href="https://vite.dev/"><img alt="Vite 8.3.8" src="https://img.shields.io/badge/Vite-8.3.8-646cff?logo=vite&logoColor=646cff"></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript 5.8.3" src="https://img.shields.io/badge/TypeScript-5.8.3-3178c6?logo=typescript&logoColor=3178c6"></a>
  <img alt="113 test files / 1184 cases" src="https://img.shields.io/badge/test-113%20files%20%2F%201184%20cases-16a34a?logo=vitest&logoColor=fd9714">
  <img alt="15 build gates" src="https://img.shields.io/badge/build%20gates-15%20passed-16a34a?logo=githubactions&logoColor=2088ff">
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/License-Apache--2.0-FF6101?logo=apache&logoColor=FF6101"></a>
</p>

<div align="center">
  <img src="docs/screenshots/ai-playground.png" alt="AI 实验室 · 实时演练：3 个智能体在 48×48 米场地里读感知自主移动，右侧面板实时显示决策日志" width="880" />
  <br>
  <sub>AI 实验室 · 实时演练（生产产物实拍）· 智能体读真实感知自主移动，碰撞与运动由 Rapier 求解，右侧是实时的决策日志</sub>
</div>

<table>
  <tr>
    <td align="center"><b>16.82 KB</b><br><sub>入口 chunk · 上限 1.5 MB</sub></td>
    <td align="center"><b>1184</b><br><sub>测试用例 · 113 个文件</sub></td>
    <td align="center"><b>16</b><br><sub>构建闸门 · 全绿</sub></td>
    <td align="center"><b>4</b><br><sub>后端闸门 · ruff/mypy/pytest</sub></td>
  </tr>
</table>

<p align="center">
  <a href="#这是什么">这是什么</a> ·
  <a href="#功能">功能</a> ·
  <a href="#界面">界面</a> ·
  <a href="#模型">模型</a> ·
  <a href="#技术栈">技术栈</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#可选后端">可选后端</a> ·
  <a href="#架构">架构</a> ·
  <a href="#质量保障">质量保障</a> ·
  <a href="#许可证">许可证</a>
</p>

---

## 这是什么

一个 Web3D 场景编辑与物理仿真平台：**左边编辑场景，右边跑物理，中间放智能体**。

5 个入口：总览 / 场景编辑器 / 仿真实验室 / 资源中心 / AI 实验室。
物理由 **Rapier** 承担，它是场景与智能体行为的唯一权威。

三件值得先说的事：

- **前后端跑的是同一套物理。** 可选后端里的批量仿真用与浏览器完全相同的引擎与参数，
  自由落体段逐位相同，落地后的偏差在毫米级——结论可以拿去做回归基准。
- **后端是可选的。** `npm run build` 的产物可以直接扔到任何静态托管上；
  后端缺席时，前端功能一件不少，界面只多一句「后端不在」。
- **AI 那部分模型只提供意图，位移永远由物理引擎决定。**
  面板上能直接看到「LLM 生效 12 / 87 拍（13.8%）」——它降级了多久、降到什么程度，是可读的。

## 功能

<div align="center">
<table>
<tr>
<td width="33%" valign="top" align="center">
<b>🛠️ 场景编辑器</b><br><br>
<sub>定格布景：拖拽放置基本体与模型后位置保持不变；时段 × 天气驱动天空、太阳、雾与地面，布好景一键送到实验室</sub>
</td>
<td width="33%" valign="top" align="center">
<b>🔬 仿真实验室</b><br><br>
<sub>固定步长刚体物理；承接编辑器的场地、镜头、环境与逐物体物理，20/40/60 场地一键切换</sub>
</td>
<td width="33%" valign="top" align="center">
<b>🤖 AI 实验室</b><br><br>
<sub>实时演练（智能体在 3D 场地里读感知自主移动）与评测审计（后端 Gym 会话、动作审计、记忆/资料；审计流里每一步记着力是谁定的，点一行，视口回到那一步的场地）两个页签</sub>
</td>
</tr>
<tr>
<td width="33%" valign="top" align="center">
<b>📊 批量仿真</b><br><br>
<sub>同一场景按参数网格批量跑，后端与浏览器用同一物理引擎，结果逐位对得上</sub>
</td>
<td width="33%" valign="top" align="center">
<b>🎬 服务端渲染</b><br><br>
<sub>提交场景，服务端逐帧推进物理产出 MP4；同一场景重跑帧数完全一致</sub>
</td>
<td width="33%" valign="top" align="center">
<b>📦 资源中心</b><br><br>
<sub>模型、场景模板与材质统一入口：24 个内置模型全部可加载；上传/生成模型可持久化；场景模板一键在编辑器中打开</sub>
</td>
</tr>
<tr>
<td width="33%" valign="top" align="center">
<b>🔐 LLM 托管</b><br><br>
<sub>Key 交给服务端加密保管，由后端做配额、调用审计与故障转移</sub>
</td>
<td width="33%" valign="top" align="center">
<b>📋 仿真过程规格</b><br><br>
<sub>世界/时间/状态/一致性/意图五层共 34 条约束，每条标出实现位置与验证它的测试</sub>
</td>
<td width="33%" valign="top" align="center">
<b>🧬 单图生成 3D</b><br><br>
<sub>资源中心 · 模型页签上传一张图片，本机 TripoSR 推理出带纹理的 GLB 自动入库；图片不出本机（可选，需配好推理环境）</sub>
</td>
</tr>
</table>
</div>

## 界面

<div align="center">
  <img src="docs/assets/demo.gif" alt="录屏：前段是仿真实验室的刚体仿真与批量仿真面板，后段是 AI 实验室的智能体自主移动" width="880" />
  <br>
  <sub>录屏（生产产物实拍）· 前段是仿真实验室的刚体仿真，后段是 AI 实验室的智能体自主移动 —— <a href="docs/assets/demo.mp4">MP4 版</a></sub>
</div>

<div align="center">
<table>
<tr>
  <td width="33%" align="center"><img src="docs/screenshots/scene-editor.png" alt="场景编辑器" width="100%"><br><sub>场景编辑器 · 定格摆位，环境与灯光实时预览</sub></td>
  <td width="33%" align="center"><img src="docs/screenshots/simulation-lab.png" alt="仿真实验室" width="100%"><br><sub>仿真实验室 · 固定步长物理 + 批量仿真 + 服务端渲染</sub></td>
  <td width="33%" align="center"><img src="docs/screenshots/model-library.png" alt="资源中心 · 模型" width="100%"><br><sub>资源中心 · 模型 · 24 个模型全部可加载</sub></td>
</tr>
<tr>
  <td width="50%" align="center"><img src="docs/screenshots/ai-playground.png" alt="AI 实验室 · 实时演练" width="100%"><br><sub>AI 实验室 · 实时演练 · 智能体自主移动，决策日志随时回看</sub></td>
  <td width="50%" align="center"><img src="docs/screenshots/overview.png" alt="系统总览" width="100%"><br><sub>系统总览 · 每个模块是什么、数据存在哪</sub></td>
</tr>
</table>
</div>

## 模型

资源中心里的 24 个模型全部可加载，卡片上显示的就是这些文件本身的渲染。
其中 9 个由本仓库的几何配方程序化生成（Apache-2.0），15 个为 CC0 开源资产（来源见 NOTICE）。

<details>
<summary><b>展开 24 个模型</b></summary>

<div align="center">
<table>
<tr>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/mech.webp" alt="机甲" width="100%"><br><sub>机甲</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/drone.webp" alt="无人机" width="100%"><br><sub>无人机</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/hover-guardian.webp" alt="悬浮守卫" width="100%"><br><sub>悬浮守卫</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/space-station-interior.webp" alt="太空站内部" width="100%"><br><sub>太空站内部</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/forest.webp" alt="森林场景" width="100%"><br><sub>森林场景</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/city-street.webp" alt="城市街道" width="100%"><br><sub>城市街道</sub></td>
</tr>
<tr>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/energy-blaster.webp" alt="科幻武器" width="100%"><br><sub>科幻武器</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/arcane-book.webp" alt="魔法书" width="100%"><br><sub>魔法书</sub></td>
<td width="16%" align="center"><img src="public/assets/models/thumbnails/terminal-console.webp" alt="控制台" width="100%"><br><sub>控制台</sub></td>
<td colspan="3" align="center"><sub>—— 9 个程序化生成模型随 Apache-2.0 发布；另有 15 个 CC0 模型见 NOTICE</sub></td>
</tr>
</table>
</div>

</details>

## 技术栈

| 领域 | 选型 | 版本 |
| --- | --- | --- |
| 框架 | Vue | 3.5.44 |
| 构建 / 语言 | Vite · TypeScript | 8.3.8 · 5.8.3 |
| 渲染 | Three.js | 0.187.0 |
| 物理 | Rapier3D（WASM） | 0.21.0 |
| 状态 / 路由 | Pinia · Vue Router | 4.1.0 · 5.5.1 |
| 测试 | Vitest + jsdom | 5.0.5 / 30.1.3 |
| 图标 | Font Awesome Free | 6.7.2 |
| 后端 | FastAPI · SQLAlchemy · Alembic · ARQ | 0.158 / 2.1 / 1.20 / 0.28 |

> 全站**深色工具风**：一套令牌（[`src/assets/styles/tokens.css`](src/assets/styles/tokens.css)，
> 语义与约束见 [`DESIGN.md`](DESIGN.md)）撑起导航轨、面板与三级文字，
> 六个页面同一套观感。**没有接 Tailwind**——模板里的工具类不生效，
> 仓库有闸门盯着死类名数量不增长。

## 快速开始

```bash
# Node 20+
git clone https://github.com/Echovagant/3D-Simulation-System.git
cd 3D-Simulation-System
npm install

npm run dev        # 开发服务器
npm run build      # 类型检查 + 构建 + 测试 + 16 道闸门
npm run preview    # 预览生产产物
```

浏览器打开 `http://localhost:5173`。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发服务器 |
| `npm run build` | 类型检查 + 构建 + 测试 + 16 道闸门 |
| `npm test` | Vitest 全量用例（113 个测试文件 / 1184 个用例） |
| `npm run verify:all` | 单独跑全部闸门 |
| `npm run verify:backend` | 后端闸门：ruff + 格式 + mypy + pytest |
| `npm run verify:api-contract` | 校验 API 契约文档与后端代码一致 |
| `npm run gen:api-contract` | 从后端代码重新生成 API 契约文档 |
| `npm run verify:offline` | 离线降级闸门：拔掉后端，6 个页面逐个走一遍（需要 Chrome） |
| `npm run verify:llm-live` | 真厂商连通性验证：用自己的 key 跑一遍控制器提示词（需要 key 与网络，不在构建链里） |
| `npm run build:all` | 前后端一起跑（前端构建 + 后端闸门） |
| `npm run gen:models` | 用几何配方重新生成 9 个模型与缩略图 |
| `npm run gen:icon-font` | 按源码里实际用到的图标重新生成图标字体子集（增删图标后跑一次；`verify:icon-font` 会拦住过期的产物） |
| `npm run gen:docs` | 重新生成封面与页面截图（演武场那张会把仿真跑起来再拍） |
| `npm run record:demo` | 重新录制 README 里那段演示（产出 GIF 与 MP4） |

## 可选后端

本项目默认是**纯前端**应用：`npm run build` 出来的产物可以直接扔到任何静态托管上。

仓库里另带一个 Python 后端（`backend/`），只做浏览器天生做不到的事：

| 能力 | 说明 |
| --- | --- |
| 跨设备场景库 | 在 A 设备保存的场景，B 设备打开就能看到 |
| LLM 托管 | Key 交给服务端加密保管；后端做**配额、调用审计与故障转移**（一家不通会自动换下一家，但**各家的 key 互不通用**） |
| 批量仿真 | 同一场景按参数网格批量跑；用**与前端同一个物理引擎**，结果与浏览器逐位对得上 |
| 服务端渲染 | 提交场景，服务端产出 MP4；同一场景重跑两次的帧数完全一致 |
| 单图生成 3D | 资源中心 · 模型页签上传图片，本机 TripoSR 推理出 GLB 自动入库；图片不出本机 |
| Gymnasium 会话 API | `POST /api/gym/sessions` 起 RL 会话，step/reset/observe 与 Farama 规范对齐；`clients/gym-client` 提供 `ArenaEnv`（gymnasium.Env） |
| 错误上报 | 前端的错误现场收进后端，不只是控制台里滚过去就没了 |

**后端缺席时前端功能完全不受影响**：场景仍然存在浏览器本地，Key 仍然只留在本页内存里，
错误仍然能在控制台看到，界面不会多出任何提示以外的打扰。

<details>
<summary><b>起后端，以及批量仿真 / 服务端渲染的额外前提</b></summary>

```bash
cd backend
uv sync
uv run uvicorn app.main:app --port 8000
```

前端要连后端时，开发服务器会把 `/api` 代理过去（用 `VITE_API_PROXY_TARGET` 指定后端地址）：

```bash
VITE_API_PROXY_TARGET=http://127.0.0.1:8000 npm run dev
```

**批量仿真**走 Redis 队列，要多起一个 worker 进程：

```bash
cd backend
uv run arq app.workers.simulation.WorkerSettings
```

Redis 连不上时 `POST /api/simulations` 直接返回 503 `simulation_queue_unavailable`——
队列不通就说队列不通，不会假装排队成功。

**Agent 评测台的后端任务**走独立队列，要再起一个 worker（长评测不会堵住批量仿真）：

```bash
cd backend
uv run arq app.workers.gym_evaluation.WorkerSettings
```

LLM 评测需要先在页面里托管一次厂商 Key。后端配置 `BACKEND_LLM_KEY_MASTER_KEY`
后 Key 加密落库，刷新浏览器或重启后端都不用重填；托管配额用
`BACKEND_LLM_QUOTA_PER_DAY` 调整（默认 5000 次/天）。

**后端任务的 LLM 策略需要 master key。** 评测 worker 是独立进程，调用时不会带
用户口令：**用口令（argon2id）托管的 Key 它解不开**，LLM 策略会全部回落为规则。
要跑后端 LLM 评测，先在 `backend/.env` 里配置 `BACKEND_LLM_KEY_MASTER_KEY`，再重新
托管这些 Key（此后 Key 用 master key 派生的 KEK 加密，worker 解得开）。弹窗提交前
会自检：Key 被口令锁住、今天的托管额度用完，都会在 LLM 策略旁写明原因。
每一次回落的原因也会写进审计行的 `fallbackReason` 与 run 的 `fallbackReasons`
（原因 × 次数），步详情与评测结果里能看到「厂商拒绝（401）：login fail…」这样的话，
网络类失败（域名解析失败 / 连不上 / 超时 / 证书）会先对同一家厂商自动重试一次，
两次各写一行调用记录，两次都失败才换下一家。

**服务端渲染**要的是**生产产物 + Chrome + ffmpeg**，缺哪个就直接回 503 并说清楚缺什么：

| 缺什么 | 错误码 | 怎么办 |
| --- | --- | --- |
| 生产产物 `dist/` | `render_build_missing` | 先跑 `npm run build` |
| Chrome | `render_browser_unavailable` | 装 Chrome，或设 `CHROME_PATH` |
| ffmpeg | `render_ffmpeg_unavailable` | 装 ffmpeg，或设 `FFMPEG_PATH` |

渲染页在**生产产物**里（`dist/render.html`），开发服务器不提供它。

**单图生成 3D（可选）**跑在**本机 TripoSR 环境**里：图片不出本机。
需要自备一个 TripoSR 环境（推理仓库 + venv + 本地权重），用 `BACKEND_TRIPOSR_HOME`
指向环境根目录；缺任何一样，`POST /api/triposr` 都会回 503 `triposr_env_missing`
并说明缺什么、先做什么。

**Gymnasium 客户端（可选）**是独立的 Python 薄包，把后端的会话 API 包成 `gymnasium.Env`：

```bash
cd clients/gym-client
uv sync
uv run pytest    # 9 个用例（MockTransport，不需要真后端）
```

```python
from threesim_gym import ArenaEnv

env = ArenaEnv()          # 后端默认 http://127.0.0.1:8021
obs, info = env.reset()
obs, reward, terminated, truncated, info = env.step(env.action_space.sample())
```

后端自己的测试与质量检查：

```bash
cd backend
uv run pytest        # 464 个用例
npm run verify:backend   # ruff + 格式 + mypy + pytest
```

后端接口的契约文档 [`docs/api-contract.md`](docs/api-contract.md)（56 个端点）是**生成物**：
它由后端代码生成，改了接口却没重新生成，CI 会直接红。

</details>

<details>
<summary><b>接入线：端点 × 凭证</b></summary>

同一家厂商可能有多条**互不兼容**的接入线。清单里每个条目就是一条接入线，不是一家厂商。

**接入线 = 端点 × 凭证类型**，两个维度各自独立：

| 维度 | 例子 | 区别 |
| --- | --- | --- |
| 端点 | `api.minimax.io` / `api.minimax.cn` | 不同域名可能是不同账号体系，key 不通用 |
| 凭证 | `sk-api-` / `sk-cp-` / `sk-sp-` | 按量计费与订阅消耗不同的计费资源 |

实测：2026-11-20 无 key 探活，`api.minimax.cn` 与旧域名 `api.minimaxi.com` 都返回官方 401
authorized_error（同体）；kit（自 cartouche 抽出）2026-10-21 用真 key 在 `api.minimax.cn` 验证过。
国内版域名切换以 kit 为准，账号体系以平台控制台为准。

当前支持 **16 条接入线，覆盖 10 个厂商**（MiniMax、DeepSeek、智谱 GLM、通义千问、火山方舟、
月之暗面 Kimi、OpenAI、Anthropic、Google Gemini、xAI），其中 5 条是订阅制。

所以清单里**每条接入线各占一个条目**（key 是按条目分槽存的，一个槽位装不下两种互斥的组合），
界面会提示当前要的是哪一种凭证，贴错了当场就能看出来。

模型能调哪些也跟凭证绑定——面板上的**「拉取可用模型」**按钮会用你这把 key
调 `GET {base_url}/models`，直接列出它实际能用的模型，而不是让用户凭记忆手填再撞 404。
少数接入线不开放这个接口（如百炼 Coding Plan），那就标出来、直接跳过。

</details>

<details>
<summary><b>用真 key 验证 LLM 控制器</b>（可选）</summary>

AI 实验室的 LLM 逻辑全部由替身模型测试，**没有一条用例跑过真实厂商**。
真实厂商返回的格式只要对不上，整套逻辑会「看起来完全正常」——仿真照跑、
智能体照动，只是每一次决策都悄悄回落到了规则式控制器。

`verify:llm-live` 用真 key 把这件事变成可测的：

```bash
# key 放在仓库外的文件里（文件内容就是裸 key，一行）
npm run verify:llm-live -- --key-file /path/to/key.env --provider minimax-cn-subscription --runs 12
```

它会跑 N 次控制器提示词，统计**正文为空率**、**闸门通过率**、**推理 token 分布**，
并区分两种「空」：输出被长度上限截断（调大上限能救）与模型真没给（调大也没用）。

密钥只从命令行给的仓库外文件或环境变量读，**不打印、不落盘、不进仓库**。
这道检查要真 key、要花钱、还要网络，所以**不在构建链里**。

</details>

## 架构

```mermaid
flowchart LR
  U["用户编辑<br/>场景编辑器 · 属性面板"] -->|update-transform 事件| S["sceneEditorStore · Pinia<br/>objects: shallowRef<br/>单一真源"]
  S -->|updateObject| P["刚体 Rapier<br/>唯一物理权威"]
  P -->|syncPhysicsToObjects<br/>每帧绝对覆盖| M["threeObject<br/>markRaw · 不被 Vue 代理"]
  M -->|mesh 位置回写| S
  P -.->|碰撞体账本| S
  T["固定步长累加器<br/>fixedTimeStep = 1/60"] --> P
```

1. **Rapier 是唯一权威**——物体的变换只有一条通路：用户编辑 → 事件 → 刚体 → 同步 → mesh。
2. **three.js 对象不进 Vue 响应式**——`shallowRef` + `markRaw`，避免每帧遍历整棵场景图。
3. **仿真按固定步长推进**——真实时间按 1/60 秒切成整步，步数与显示帧率无关。

「一次仿真到底发生了什么」写成了一份可核对的规格：[**仿真过程规格**](docs/simulation-spec.md)——
世界、时间、状态、一致性、意图五层共 34 条约束，每条都标出它在源码里的实现位置与验证它的测试。
文档里写下的每个数值都由 `verify:spec` 闸门自动与源码对账（当前 **117 项**），
改了代码没改规格，构建会直接失败。

## 质量保障

`npm run build` 会依次跑完类型检查、构建、全部测试，并用 **16 道构建闸门**守住不回退：
入口体积、图标字体子集与源码一致、README 数字与产物对账、**仿真规格与源码逐项对账**、资产来源与协议、仓库里不许有疑似密钥、零引用依赖、
**深色界面的配色必须达到 WCAG AA**、**死 Tailwind 类名不得超过 74 处** 等。任何一道不过，构建就失败。

| 指标 | 数值 |
| --- | --- |
| 产物体积 | 10.87 MB |
| 运行时依赖 | 5 个 |
| 可加载模型 | 24 个（9 个程序化生成 + 15 个 CC0 开源资产） |
| 类型检查 | 0 错误 |
| 页面体检 | 6 个页面 0 console error / 0 未捕获异常 / 0 网络失败 |

渲染器一律显式请求高性能 GPU（`powerPreference: 'high-performance'`）——**双显卡笔记本**上
浏览器默认可能把 WebGL 上下文交给核显，帧率直接掉一半；显式请求能显著提高拿到独显的概率。

后端另有一道独立的 Python 闸门：**ruff 静态检查 + 格式检查 + mypy 类型检查 + pytest**（464 个用例）。
CI 在 Python 3.12 / 3.13 / 3.14 三个版本上各跑一遍——
`requires-python` 声明的下限是真的被验证过的，不是写在纸上的。

还有一道**离线降级闸门**（`npm run verify:offline`）：把后端整个拔掉，
再用无头浏览器走完 6 个页面，要求**逐页 0 console error、0 个未捕获异常**，
而且依赖后端的面板必须给出降级说明——
「后端不在时一切照旧」是本项目的承诺，承诺不能靠人工记得验。

还有一道**真厂商验证**（`npm run verify:llm-live`）：用真 key 跑 N 次控制器提示词，
统计正文为空率、闸门通过率与推理 token 分布。AI 那侧的逻辑全部由替身模型测试，
真实厂商的返回格式只要对不上，整套逻辑会「看起来完全正常」——
仿真照跑、智能体照动，只是每一次决策都悄悄回落到了规则式控制器。
这道检查把那件事变成可测的（需要 key 与网络，因此不在构建链里）。

## 文档

两篇操作手册随仓库走（[`docs/manual/`](docs/manual/)）：**系统总览**（每个模块是什么、
数据存在哪）与**已知问题与边界**（那些界面里点不出来、也猜不到的限制，
按「现象 → 原因 → 怎么办」列）。界面里另有 **2 篇手册** 的关键条目做成了控件旁的
`?` 提示，就地说明，不必翻手册。

界面点不出来的限制，关键条目已经做成控件旁的 `?` 提示，就地说明，不必翻手册。

面向**集成者**的 API 参考与操作示例随仓库走，在 [`docs/dev/`](docs/dev/)：
[`api/`](docs/dev/api/)（AI 接口 / 物理引擎 / Three.js 集成）与
[`examples/`](docs/dev/examples/)；后端接口契约见 [`docs/api-contract.md`](docs/api-contract.md)（由后端代码生成，CI 校验一致）。

**仿真过程规格**见 [`docs/simulation-spec.md`](docs/simulation-spec.md)：
规定一次仿真从场景到结果的每一步判定，并逐条标出实现位置与验证方式。

## 贡献

欢迎提 Issue 与 PR。动手前先读 [`DESIGN.md`](DESIGN.md)，
**改完必须跑 `npm run build`**，16 道闸门全绿才算完成。

## 许可证

**Apache License 2.0**，完整文本见 [`LICENSE`](LICENSE)。

仓库里的非源码资产分三类：本项目脚本生成的（9 个程序化模型、模型缩略图、logo、favicon、封面、页面截图、演示录屏）
随 Apache-2.0 发布；15 个 CC0 模型属公有领域；图标字体是 Font Awesome Free Solid 的子集（只含本项目用到的字形，SIL OFL 1.1），
不在 Apache-2.0 的授权范围内。后两类的来源与署名见 [`NOTICE`](NOTICE)。

## 致谢

- [Three.js](https://threejs.org/) — 渲染
- [Rapier](https://rapier.rs/) — 刚体物理
- [Vue](https://vuejs.org/) / [Vite](https://vite.dev/) / [Pinia](https://pinia.vuejs.org/) — 框架层
- [Font Awesome Free](https://fontawesome.com/) — 图标
