/**
 * 地面材质：程序化 PBR 纹理（颜色斑驳 + 粗糙度 + 凹凸）+ 网格纹理。
 *
 * 调研结论：
 * - 真实地面不靠「纯色 + 一盏灯」，而是颜色/粗糙度/凹凸的多尺度变化 + 环境反射 + 阴影；
 * - 网格线用几何线框在远处会摩尔纹，用 CanvasTexture + mipmap + anisotropy 更稳；
 * - 程序化纹理不增加下载体积、不依赖外部资源，适合先落地；后续可替换为 Poly Haven 的
 *   CC0 PBR 地面纹理（Ground & Terrain / Concrete / Stone）。
 */
import * as THREE from 'three'

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)))

const makeCanvas = (size: number): [HTMLCanvasElement, CanvasRenderingContext2D] | null => {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  return [canvas, ctx]
}

/** 低频斑驳 + 细颗粒的灰度噪声图 */
const createNoiseCanvas = (
  size: number,
  base: number,
  variation: number,
  blotchCount: number,
): [HTMLCanvasElement, CanvasRenderingContext2D] | null => {
  const surface = makeCanvas(size)
  if (!surface) return null
  const [canvas, ctx] = surface
  ctx.fillStyle = `rgb(${base}, ${base}, ${base})`
  ctx.fillRect(0, 0, size, size)
  // 低频斑块：模拟泥土/水泥的色差
  for (let i = 0; i < blotchCount; i++) {
    const radius = size * (0.04 + Math.random() * 0.16)
    const x = Math.random() * size
    const y = Math.random() * size
    const shade = clampByte(base + (Math.random() - 0.5) * variation * 2)
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
    gradient.addColorStop(0, `rgba(${shade}, ${shade}, ${shade}, 0.22)`)
    gradient.addColorStop(1, `rgba(${shade}, ${shade}, ${shade}, 0)`)
    ctx.fillStyle = gradient
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.fill()
  }
  // 细颗粒：逐像素轻微扰动
  const image = ctx.getImageData(0, 0, size, size)
  for (let i = 0; i < image.data.length; i += 4) {
    const delta = (Math.random() - 0.5) * variation
    image.data[i] = clampByte(image.data[i] + delta)
    image.data[i + 1] = clampByte(image.data[i + 1] + delta)
    image.data[i + 2] = clampByte(image.data[i + 2] + delta)
  }
  ctx.putImageData(image, 0, 0)
  return [canvas, ctx]
}

const toTexture = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 8
  if (isColor) texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

export interface GroundMaterialSet {
  material: THREE.MeshStandardMaterial
  textures: THREE.Texture[]
}

/** 可替换的 PBR 贴图槽位：后续接 Poly Haven 的 CC0 地面纹理时用 */
export interface GroundTextureSource {
  map?: THREE.Texture
  normalMap?: THREE.Texture
  roughnessMap?: THREE.Texture
}

/** 由高度场生成法线图：比 bumpMap 更能表现颗粒/凹凸的光照反应 */
const createNormalCanvas = (
  size: number,
  strength: number,
): [HTMLCanvasElement, CanvasRenderingContext2D] | null => {
  const surface = makeCanvas(size)
  if (!surface) return null
  const [canvas, ctx] = surface
  const height = new Float32Array(size * size)
  for (let i = 0; i < height.length; i++) height[i] = Math.random() * 0.35
  for (let blotch = 0; blotch < 18; blotch++) {
    const radius = size * (0.05 + Math.random() * 0.2)
    const centerX = Math.random() * size
    const centerY = Math.random() * size
    const amplitude = 0.3 + Math.random() * 0.7
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const distance = Math.hypot(x - centerX, y - centerY)
        if (distance < radius) {
          height[y * size + x] += amplitude * (1 - distance / radius)
        }
      }
    }
  }
  const image = ctx.createImageData(size, size)
  const at = (x: number, y: number): number =>
    height[((y + size) % size) * size + ((x + size) % size)]
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength
      const length = Math.hypot(dx, dy, 1)
      const index = (y * size + x) * 4
      image.data[index] = clampByte(((-dx / length) * 0.5 + 0.5) * 255)
      image.data[index + 1] = clampByte(((-dy / length) * 0.5 + 0.5) * 255)
      image.data[index + 2] = clampByte(((1 / length) * 0.5 + 0.5) * 255)
      image.data[index + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  return [canvas, ctx]
}

/** 创建一块有真实质感的地面材质；jsdom 无 2D 上下文时回退纯色 */
export const createGroundMaterial = (
  worldSize: number,
  source?: GroundTextureSource,
): GroundMaterialSet => {
  // 外部 PBR 贴图（如 Poly Haven）优先；调用方负责纹理的 colorSpace / repeat
  if (source?.map) {
    return {
      material: new THREE.MeshStandardMaterial({
        map: source.map,
        normalMap: source.normalMap,
        roughnessMap: source.roughnessMap,
        normalScale: new THREE.Vector2(0.7, 0.7),
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0,
        side: THREE.DoubleSide,
      }),
      textures: [],
    }
  }

  const colorSurface = createNoiseCanvas(512, 70, 22, 26)
  const roughSurface = createNoiseCanvas(256, 196, 32, 12)
  const normalSurface = createNormalCanvas(256, 2.2)
  if (!colorSurface || !roughSurface || !normalSurface) {
    return {
      material: new THREE.MeshStandardMaterial({
        color: 0x3a444e,
        roughness: 0.92,
        metalness: 0,
        // 单面地面从下往上看会被背面剔除，表现为「地平面消失」；双面可见
        side: THREE.DoubleSide,
      }),
      textures: [],
    }
  }

  const repeat = Math.max(1, worldSize / 4)
  const colorMap = toTexture(colorSurface[0], true)
  const roughnessMap = toTexture(roughSurface[0], false)
  const normalMap = toTexture(normalSurface[0], false)
  for (const texture of [colorMap, roughnessMap, normalMap]) {
    texture.repeat.set(repeat, repeat)
  }

  return {
    material: new THREE.MeshStandardMaterial({
      map: colorMap,
      roughnessMap,
      normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
    textures: [colorMap, roughnessMap, normalMap],
  }
}

/** 网格纹理：每 spacing 米一条线，mipmap + anisotropy 抗摩尔纹 */
export const createGridTexture = (worldSize: number, spacing = 1): THREE.CanvasTexture | null => {
  const tileWorld = Math.max(4, Math.min(16, worldSize))
  const pixelsPerMeter = 64
  const size = tileWorld * pixelsPerMeter
  const surface = makeCanvas(size)
  if (!surface) return null
  const [canvas, ctx] = surface
  ctx.clearRect(0, 0, size, size)
  ctx.strokeStyle = 'rgba(176, 192, 208, 0.5)'
  ctx.lineWidth = 1.2
  for (let meter = 0; meter <= tileWorld; meter += spacing) {
    const position = meter * pixelsPerMeter
    ctx.beginPath()
    ctx.moveTo(position, 0)
    ctx.lineTo(position, size)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(0, position)
    ctx.lineTo(size, position)
    ctx.stroke()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(worldSize / tileWorld, worldSize / tileWorld)
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 8
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** 网格叠加层：独立于地面的透明平面，开关只改它的 visible */
export const createGridOverlay = (worldSize: number): THREE.Mesh | null => {
  const texture = createGridTexture(worldSize)
  if (!texture) return null
  const geometry = new THREE.PlaneGeometry(worldSize, worldSize)
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    side: THREE.DoubleSide,
  })
  const mesh = new THREE.Mesh(geometry, material)
  mesh.rotation.x = -Math.PI / 2
  mesh.position.y = 0.002
  mesh.name = 'Grid'
  return mesh
}