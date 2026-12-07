/**
 * 环境反射：给 MeshStandardMaterial 提供「环境到底长什么样」的反射信息。
 *
 * 没有 scene.environment 时，金属/塑料表面只能被灯光照亮，暗部容易死黑、
 * 亮部像塑料。PMREM（预过滤 Mipmap 辐射环境贴图）把环境变成可查询的反射贴图，
 * 是提升 PBR 质感最直接的一步。
 *
 * 默认用 Three.js 自带的 RoomEnvironment（程序生成、无外部资源、加载快）；
 * 也支持传 HDRI 文件 URL（RGBELoader），便于以后换更有特点的环境。
 */
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

export interface EnvironmentMapOptions {
  /** 独立开关：false 时清空环境反射 */
  enabled?: boolean
  /** 环境反射强度，默认 0.65（太高会把物体照得像塑料） */
  intensity?: number
  /** 可选 HDRI 文件；不给就用 RoomEnvironment */
  hdriUrl?: string
}

/**
 * 应用环境反射。返回一个清理函数，用于组件卸载时释放 PMREM 生成的纹理。
 *
 * 失败时保持无环境反射，不抛异常阻断场景初始化。
 */
export const applyEnvironmentMap = async (
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  options: EnvironmentMapOptions = {},
): Promise<() => void> => {
  if (options.enabled === false) {
    scene.environment = null
    return () => {}
  }

  const pmrem = new THREE.PMREMGenerator(renderer)
  let generated: THREE.Texture | null = null
  try {
    if (options.hdriUrl) {
      const { RGBELoader } = await import('three/examples/jsm/loaders/RGBELoader.js')
      const hdr = await new RGBELoader().loadAsync(options.hdriUrl)
      generated = pmrem.fromEquirectangular(hdr).texture
      hdr.dispose()
    } else {
      const room = new RoomEnvironment()
      generated = pmrem.fromScene(room, 0.04).texture
      // RoomEnvironment 是 Scene 子类，内部几何与材质也要释放
      room.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose()
          const material = object.material
          if (Array.isArray(material)) material.forEach((item) => item.dispose())
          else material.dispose()
        }
      })
    }
    scene.environment = generated
    scene.environmentIntensity = options.intensity ?? 0.65
  } catch {
    // 环境反射是增强，不是前置依赖：失败时退回无环境反射
    scene.environment = null
    generated = null
  } finally {
    pmrem.dispose()
  }

  return () => {
    if (scene.environment === generated) scene.environment = null
    generated?.dispose()
  }
}