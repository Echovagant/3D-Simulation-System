import type { Model } from '@/stores/modelStore';

/**
 * 模型库的基准时间（固定值）。
 * 用固定基准而不是 Date.now()，是为了让 uploadDate 可复现：
 * 同一个 seed 永远得到同一个日期，测试与截图都不会随时间漂移。
 */
const LIBRARY_EPOCH = Date.UTC(2026, 0, 1);

/**
 * 由种子生成确定性的日期字符串（基准时间往前推若干天）。
 * @param seed 种子，同一个种子永远得到同一个日期
 */
export const getRandomDate = (seed: number): string => {
  const offset = (Math.abs(seed) % 365) * 24 * 60 * 60 * 1000;
  return new Date(LIBRARY_EPOCH - offset).toISOString();
};

/**
 * 是否是「占位条目」——没有可加载的文件。
 *
 * 占位条目**不报告任何文件属性**（格式/大小/面数/材质/动画）：
 * 没有文件，就没有这些数字对应的事实基础。
 * 界面据此显示「—」，而不是一组看起来很真的假数字。
 */
export const isPlaceholderModel = (model: Pick<Model, 'modelUrl'>): boolean =>
  model.modelUrl === '#';

/**
 * 内置模型的文件属性一律取自 GLB 实测值。
 *
 * 这些数字由 `scripts/check-model-metadata.mjs` 在构建时重新核对一遍：
 * 直接解析 public/ 下的 GLB，比对字节数、三角形数、材质数、动画数。
 * 改了文件或改了这里而没同步，构建会失败。
 *
 * 缩略图同样是**从这些文件渲染出来的**（npm run gen:thumbnails），
 * 不是占位图——卡片上看到的就是点进去加载到的东西。
 *
 * 全部 9 个模型都是本仓库程序化生成的
 * （几何配方 scripts/model-recipes.mjs + 生成器 scripts/generate-model-assets.mjs），
 * 随 Apache-2.0 发布，不含任何第三方素材。
 */

// 角色模型
const createCharacterModels = (seed: number = 0): Model[] => [
  {
    id: 'char-001',
    name: '机甲',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '风格化机甲，装甲与能源核心为靛紫主色',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/mech.webp',
    modelUrl: '/assets/models/characters/mech.glb',
    format: 'GLB',
    size: 79940,
    uploadDate: getRandomDate(seed + 0),
    polyCount: 656,
    materialCount: 7,
    hasAnimation: false
  },
  {
    id: 'char-002',
    name: '无人机',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '四旋翼巡检机，云台镜头与琥珀顶灯',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/drone.webp',
    modelUrl: '/assets/models/characters/drone.glb',
    format: 'GLB',
    size: 94136,
    uploadDate: getRandomDate(seed + 1),
    polyCount: 796,
    materialCount: 6,
    hasAnimation: false
  },
  {
    id: 'char-003',
    name: '悬浮守卫',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '带独眼与三推进器的悬浮球形守卫',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/hover-guardian.webp',
    modelUrl: '/assets/models/characters/hover-guardian.glb',
    format: 'GLB',
    size: 163156,
    uploadDate: getRandomDate(seed + 2),
    polyCount: 1580,
    materialCount: 6,
    hasAnimation: false
  },
  {
    id: 'char-004',
    name: '外星人',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 迷你外星人，带 32 段动作动画',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/alien.webp',
    modelUrl: '/assets/models/characters/alien.glb',
    format: 'GLB',
    size: 273272,
    uploadDate: getRandomDate(seed + 9),
    polyCount: 926,
    materialCount: 1,
    hasAnimation: true
  },
  {
    id: 'char-005',
    name: '宇航员',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 太空宇航员，轻量化太空服造型',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/astronaut.webp',
    modelUrl: '/assets/models/characters/astronaut.glb',
    format: 'GLB',
    size: 27912,
    uploadDate: getRandomDate(seed + 10),
    polyCount: 296,
    materialCount: 7,
    hasAnimation: false
  },
  {
    id: 'char-006',
    name: '机器人',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 迷你机器人，带 32 段动作动画',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/robot.webp',
    modelUrl: '/assets/models/characters/robot.glb',
    format: 'GLB',
    size: 264540,
    uploadDate: getRandomDate(seed + 11),
    polyCount: 870,
    materialCount: 1,
    hasAnimation: true
  },
  {
    id: 'char-007',
    name: '士兵',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 迷你士兵，带 32 段动作动画',
    category: 'characters',
    thumbnailUrl: '/assets/models/thumbnails/soldier.webp',
    modelUrl: '/assets/models/characters/soldier.glb',
    format: 'GLB',
    size: 281620,
    uploadDate: getRandomDate(seed + 12),
    polyCount: 947,
    materialCount: 1,
    hasAnimation: true
  }
];

// 环境模型
const createEnvironmentModels = (seed: number = 0): Model[] => [
  {
    id: 'env-001',
    name: '太空站内部',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '一段舱室：舷窗、管线、货箱与控制台',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/space-station-interior.webp',
    modelUrl: '/assets/models/environments/space-station-interior.glb',
    format: 'GLB',
    size: 170296,
    uploadDate: getRandomDate(seed + 3),
    polyCount: 1616,
    materialCount: 9,
    hasAnimation: false
  },
  {
    id: 'env-002',
    name: '森林场景',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '低多边形林地：四棵树、灌木与碎石',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/forest.webp',
    modelUrl: '/assets/models/environments/forest.glb',
    format: 'GLB',
    size: 78544,
    uploadDate: getRandomDate(seed + 4),
    polyCount: 664,
    materialCount: 4,
    hasAnimation: false
  },
  {
    id: 'env-003',
    name: '城市街道',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '街区块：两侧楼宇、路灯与发亮的窗带',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/city-street.webp',
    modelUrl: '/assets/models/environments/city-street.glb',
    format: 'GLB',
    size: 47292,
    uploadDate: getRandomDate(seed + 5),
    polyCount: 340,
    materialCount: 6,
    hasAnimation: false
  },
  {
    id: 'env-004',
    name: '巨石',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 大型岩石，低多边形场景装饰件',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/rock_large.webp',
    modelUrl: '/assets/models/environments/rock_large.glb',
    format: 'GLB',
    size: 7552,
    uploadDate: getRandomDate(seed + 13),
    polyCount: 80,
    materialCount: 2,
    hasAnimation: false
  },
  {
    id: 'env-005',
    name: '橡树',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 橡树，低多边形植被',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/tree_oak.webp',
    modelUrl: '/assets/models/environments/tree_oak.glb',
    format: 'GLB',
    size: 14644,
    uploadDate: getRandomDate(seed + 14),
    polyCount: 196,
    materialCount: 2,
    hasAnimation: false
  },
  {
    id: 'env-006',
    name: '松树',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 高大松树，低多边形植被',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/tree_pine.webp',
    modelUrl: '/assets/models/environments/tree_pine.glb',
    format: 'GLB',
    size: 7200,
    uploadDate: getRandomDate(seed + 15),
    polyCount: 78,
    materialCount: 2,
    hasAnimation: false
  },
  {
    id: 'env-007',
    name: '太空机库',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 大型机库建筑，太空基地场景件',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/hangar_large.webp',
    modelUrl: '/assets/models/environments/hangar_large.glb',
    format: 'GLB',
    size: 25304,
    uploadDate: getRandomDate(seed + 16),
    polyCount: 412,
    materialCount: 4,
    hasAnimation: false
  },
  {
    id: 'env-008',
    name: '太空站走廊',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 圆窗走廊转角段，可与机库拼接扩展',
    category: 'environments',
    thumbnailUrl: '/assets/models/thumbnails/station_corridor.webp',
    modelUrl: '/assets/models/environments/station_corridor.glb',
    format: 'GLB',
    size: 30524,
    uploadDate: getRandomDate(seed + 17),
    polyCount: 484,
    materialCount: 4,
    hasAnimation: false
  }
];

// 道具模型
const createPropModels = (seed: number = 0): Model[] => [
  {
    id: 'prop-001',
    name: '科幻武器',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '紧凑型能量手枪，靛紫外壳配琥珀能量条',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/energy-blaster.webp',
    modelUrl: '/assets/models/props/energy-blaster.glb',
    format: 'GLB',
    size: 124428,
    uploadDate: getRandomDate(seed + 6),
    polyCount: 1200,
    materialCount: 6,
    hasAnimation: false
  },
  {
    id: 'prop-002',
    name: '魔法书',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '悬浮的靛紫古籍，封面符文与光点发亮',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/arcane-book.webp',
    modelUrl: '/assets/models/props/arcane-book.glb',
    format: 'GLB',
    size: 30012,
    uploadDate: getRandomDate(seed + 7),
    polyCount: 212,
    materialCount: 5,
    hasAnimation: false
  },
  {
    id: 'prop-003',
    name: '控制台',
    license: 'Apache-2.0',
    author: '3D Simulation System',
    description: '斜面操作台，青色屏幕配琥珀按键',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/terminal-console.webp',
    modelUrl: '/assets/models/props/terminal-console.glb',
    format: 'GLB',
    size: 57328,
    uploadDate: getRandomDate(seed + 8),
    polyCount: 480,
    materialCount: 7,
    hasAnimation: false
  },
  {
    id: 'prop-004',
    name: '一捗书',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 书堆道具，低多边形',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/books.webp',
    modelUrl: '/assets/models/props/books.glb',
    format: 'GLB',
    size: 6864,
    uploadDate: getRandomDate(seed + 18),
    polyCount: 62,
    materialCount: 4,
    hasAnimation: false
  },
  {
    id: 'prop-005',
    name: '电脑屏',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 显示器道具，屏幕与支架分离材质',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/computer_screen.webp',
    modelUrl: '/assets/models/props/computer_screen.glb',
    format: 'GLB',
    size: 6404,
    uploadDate: getRandomDate(seed + 19),
    polyCount: 72,
    materialCount: 2,
    hasAnimation: false
  },
  {
    id: 'prop-006',
    name: '月球车',
    license: 'CC0-1.0',
    author: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    description: 'Kenney 六轮探测车，桅杆相机造型',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/rover.webp',
    modelUrl: '/assets/models/props/rover.glb',
    format: 'GLB',
    size: 13384,
    uploadDate: getRandomDate(seed + 20),
    polyCount: 172,
    materialCount: 4,
    hasAnimation: false
  },
  {
    id: 'prop-007',
    name: '磁带机',
    license: 'CC0-1.0',
    author: 'Poly Haven',
    sourceUrl: 'https://polyhaven.com/',
    description: 'Poly Haven 扫描磁带播放器，含 1K 贴图',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/cassette-player.webp',
    modelUrl: '/assets/models/props/cassette-player.glb',
    format: 'GLB',
    size: 1353240,
    uploadDate: getRandomDate(seed + 21),
    polyCount: 4830,
    materialCount: 3,
    hasAnimation: false
  },
  {
    id: 'prop-008',
    name: '十字锤',
    license: 'CC0-1.0',
    author: 'Poly Haven',
    sourceUrl: 'https://polyhaven.com/',
    description: 'Poly Haven 扫描十字锤，含 1K 贴图',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/cross-pein-hammer.webp',
    modelUrl: '/assets/models/props/cross-pein-hammer.glb',
    format: 'GLB',
    size: 1507660,
    uploadDate: getRandomDate(seed + 22),
    polyCount: 2124,
    materialCount: 1,
    hasAnimation: false
  },
  {
    id: 'prop-009',
    name: '罐头组',
    license: 'CC0-1.0',
    author: 'Poly Haven',
    sourceUrl: 'https://polyhaven.com/',
    description: 'Poly Haven 扫描食品罐头组，含 1K 贴图',
    category: 'props',
    thumbnailUrl: '/assets/models/thumbnails/russian-food-cans.webp',
    modelUrl: '/assets/models/props/russian-food-cans.glb',
    format: 'GLB',
    size: 1499516,
    uploadDate: getRandomDate(seed + 23),
    polyCount: 1348,
    materialCount: 1,
    hasAnimation: false
  }
];

/**
 * 整合所有模型。
 * 做成工厂而不是模块级常量：每次调用都返回全新数组，
 * 调用方（modelStore）再复制一份，就不会再出现"两个 store 共享同一份数组"的问题。
 */
export const createModelLibrary = (seed: number = 0): Model[] => [
  ...createCharacterModels(seed),
  ...createEnvironmentModels(seed),
  ...createPropModels(seed)
];
