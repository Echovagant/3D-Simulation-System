/**
 * GLB 模型加载：带缓存与克隆，避免同一个资产被重复下载/解析。
 *
 * 主视口默认演示从基础几何体换成细节更丰富的 GLB 模型时使用；
 * 加载失败由调用方回退到基础几何体，不阻断场景初始化。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'

const cache = new Map<string, Promise<THREE.Group>>()
const animationCache = new Map<
  string,
  Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>
>()

/** 加载一个 GLB 模型；每次返回一个克隆，避免调用方互相改到同一份场景 */
export const loadGlbModel = async (url: string): Promise<THREE.Group> => {
  const cached = cache.get(url)
  if (cached) return (await cached).clone(true)

  const promise = new GLTFLoader().loadAsync(url).then((gltf) => gltf.scene)
  cache.set(url, promise)
  try {
    const model = await promise
    return model.clone(true)
  } catch (error) {
    cache.delete(url)
    throw error
  }
}

/** 加载带骨骼动画的 GLB（如 robot.glb 的 idle/walk/sprint/jump） */
export const loadGlbModelWithAnimations = async (
  url: string,
): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }> => {
  let cached = animationCache.get(url)
  if (!cached) {
    cached = new GLTFLoader().loadAsync(url).then((gltf) => ({
      scene: gltf.scene,
      animations: gltf.animations,
    }))
    animationCache.set(url, cached)
  }
  try {
    const gltf = await cached
    // 骨骼模型不能用 scene.clone()：SkeletonUtils 会正确复制骨架与蒙皮
    return { scene: cloneSkeleton(gltf.scene) as THREE.Group, animations: gltf.animations }
  } catch (error) {
    animationCache.delete(url)
    throw error
  }
}

/** 清空缓存（测试与卸载时用） */
export const clearGlbCache = (): void => {
  cache.clear()
  animationCache.clear()
}