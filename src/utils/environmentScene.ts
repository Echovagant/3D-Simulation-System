/**
 * 默认环境场景：把资产库里的 city-street.glb / forest.glb 作为主视口背景。
 *
 * 只做视觉背景：不写进场景文档、不参与物理、不加入 store；
 * 加载失败时静默回退到空场景，不阻断用户编辑/仿真。
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export type EnvironmentSceneId = 'city-street' | 'forest'

const cache = new Map<string, Promise<THREE.Group>>()

/** 场景缩放到场地边长附近，并让底部贴地；纯函数便于测试 */
export const computeEnvironmentSceneTransform = (
  rawSize: { x: number; y: number; z: number },
  rawMinY: number,
  worldSize: number,
): { scale: number; offsetY: number } => {
  const maxHorizontal = Math.max(rawSize.x, rawSize.z, 0.001)
  // 背景场景铺满场地，但不要大到把可操作物体全罩住
  const scale = (worldSize * 1.1) / maxHorizontal
  return { scale, offsetY: -rawMinY * scale }
}

/** 加载默认环境场景；返回独立克隆，调用方负责 add/remove */
export const loadEnvironmentScene = async (
  id: EnvironmentSceneId,
  worldSize: number,
): Promise<THREE.Group> => {
  const url = `/assets/models/environments/${id}.glb`
  let promise = cache.get(url)
  if (!promise) {
    promise = new GLTFLoader().loadAsync(url).then((gltf) => gltf.scene)
    cache.set(url, promise)
  }

  const source = await promise
  const model = source.clone(true)
  model.name = `EnvironmentScene-${id}`
  model.updateMatrixWorld(true)

  const box = new THREE.Box3().setFromObject(model)
  const size = box.getSize(new THREE.Vector3())
  const transform = computeEnvironmentSceneTransform(size, box.min.y, worldSize)
  model.scale.setScalar(transform.scale)
  model.updateMatrixWorld(true)
  model.position.y += transform.offsetY

  // 背景场景只保留网格：去掉 GLB 自带的灯光/相机，避免与我们的环境预设打架
  model.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      // 每个克隆独立材质：切换场景时可以安全 dispose，不影响缓存源
      child.material = Array.isArray(child.material)
        ? child.material.map((material) => material.clone())
        : child.material.clone()
      child.castShadow = true
      child.receiveShadow = true
    }
    if (child instanceof THREE.Light || child instanceof THREE.Camera) {
      child.visible = false
    }
  })
  return model
}

export const clearEnvironmentSceneCache = (): void => {
  cache.clear()
}