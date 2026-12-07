/**
 * GLB 模型加载：带缓存与克隆，避免同一个资产被重复下载/解析。
 *
 * 主视口默认演示从基础几何体换成细节更丰富的 GLB 模型时使用；
 * 加载失败由调用方回退到基础几何体，不阻断场景初始化。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

const cache = new Map<string, Promise<THREE.Group>>()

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

/** 清空缓存（测试与卸载时用） */
export const clearGlbCache = (): void => {
  cache.clear()
}