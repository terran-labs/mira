import * as T from 'three/webgpu'
import { Fn, float, pass, positionView, uniform, vec4 } from 'three/tsl'
import { applyCurve } from '../curve'

type MantaMesh = T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
interface FocusScene {
  scene: T.Scene
  source?: MantaMesh
}

const scenes = new WeakMap<T.Scene, FocusScene>()
function focusScene(world: T.Scene): FocusScene {
  let entry = scenes.get(world)
  if (!entry) {
    const scene = new T.Scene()
    scene.background = new T.Color(0)
    entry = { scene }
    scenes.set(world, entry)
  }
  return entry
}

/** Rasterize the same moving wings and opacity into a separate focus buffer. */
export function registerMantaFocusDepth(world: T.Scene, source: MantaMesh): () => void {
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
  const proxy = new T.Mesh(source.geometry, material)
  proxy.name = 'Manta focus depth'
  proxy.frustumCulled = false
  proxy.matrixAutoUpdate = false
  entry.scene.add(proxy)
  entry.source = source
  return () => {
    if (entry.source === source) entry.source = undefined
    proxy.removeFromParent()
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
    const geometry = entry.source?.geometry
    const count = geometry?.instanceCount ?? 0
    if (warm && geometry && count === 0) geometry.instanceCount = 1
    try { return draw(frame) }
    finally { if (geometry) geometry.instanceCount = count }
  }
  return {
    pass: depthPass,
    texture: depthPass.getTextureNode(),
    enabled,
    setActive(active: boolean, warming = false): void {
      warm = warming
      const source = entry.source
      enabled.value = active && source?.visible && source.geometry.instanceCount > 0 ? 1 : 0
    },
  }
}
