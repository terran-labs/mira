import * as T from 'three/webgpu'
import { Fn, float, pass, positionView, uniform, vec4 } from 'three/tsl'
import { applyCurve } from '../curve'

type MantaMesh = T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
interface FocusScene {
  scene: T.Scene
  sources: Map<MantaMesh, MantaMesh>
}

const scenes = new WeakMap<T.Scene, FocusScene>()
function focusScene(world: T.Scene): FocusScene {
  let entry = scenes.get(world)
  if (!entry) {
    const scene = new T.Scene()
    scene.background = new T.Color(0)
    entry = { scene, sources: new Map() }
    scenes.set(world, entry)
  }
  return entry
}

/** Rasterize the same moving wings and opacity into a separate focus buffer. */
export function registerMantaFocusDepth(world: T.Scene, source: MantaMesh, ...levels: MantaMesh[]): () => void {
  const entry = focusScene(world)
  const material = new T.MeshBasicNodeMaterial({
    side: T.DoubleSide, forceSinglePass: true, depthWrite: true, toneMapped: false,
  })
  const opacity = source.material.opacityNode as T.Node<'float'>
  material.positionNode = source.material.positionNode
  material.fragmentNode = Fn(() => {
    const coverage = float(opacity).clamp(0, 1).toVar()
    coverage.lessThan(0.005).discard()
    // The premultiplied distance survives linear filtering at the edge of a thin wing.
    return vec4(positionView.length().mul(coverage), coverage, 0, 1)
  })()
  applyCurve(material)
  const batches = [source, ...levels]
  for (const mesh of batches) {
    const proxy = new T.Mesh(mesh.geometry, material)
    proxy.name = 'Manta focus depth'
    proxy.frustumCulled = false
    proxy.matrixAutoUpdate = false
    entry.scene.add(proxy)
    entry.sources.set(mesh, proxy)
  }
  return () => {
    for (const mesh of batches) {
      entry.sources.get(mesh)?.removeFromParent()
      entry.sources.delete(mesh)
    }
    material.dispose()
  }
}

/** The buffer is sampled only when live mantas can contribute to underwater focus. */
export function mantaFocusPass(world: T.Scene, camera: T.Camera) {
  const entry = focusScene(world)
  const depthPass = pass(entry.scene, camera, { samples: 0 }).setResolutionScale(0.5)
  const enabled = uniform(0)
  const draw = depthPass.updateBefore.bind(depthPass)
  let warm = false
  depthPass.renderTarget.texture.name = 'Manta focus distance and coverage'
  depthPass.updateBefore = frame => {
    if (!warm && enabled.value === 0) return undefined
    if (!warm) return draw(frame)
    const empty: T.InstancedBufferGeometry[] = []
    for (const mesh of entry.sources.keys()) {
      if (mesh.geometry.instanceCount === 0) {
        empty.push(mesh.geometry)
        mesh.geometry.instanceCount = 1
      }
    }
    try { return draw(frame) }
    finally { for (const geometry of empty) geometry.instanceCount = 0 }
  }
  return {
    pass: depthPass,
    texture: depthPass.getTextureNode(),
    enabled,
    setActive(active: boolean, warming = false): void {
      warm = warming
      enabled.value = 0
      for (const [mesh, proxy] of entry.sources) {
        const live = mesh.visible && mesh.geometry.instanceCount > 0
        proxy.visible = warming || live
        if (active && live) enabled.value = 1
      }
    },
  }
}
