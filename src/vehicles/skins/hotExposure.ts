import type * as T from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { skyExposure } from '../../world/sky/skyParams'

type SkyLike = T.Object3D & { sunDirection?: { value: T.Vector3 } }
const skyCache = new WeakMap<T.Scene, { sky: SkyLike | null; childCount: number }>()
let lastScene: T.Scene | null = null
let lastFrame = -1
let lastExposure = -1
let lastDaytime = -1
let lastValue = 1

function hasSceneSky(scene: T.Scene | null | undefined): boolean {
  if (!scene) return false
  const children = scene.children
  const cached = skyCache.get(scene)
  if (cached) {
    if (cached.sky && cached.sky.parent === scene) return true
    if (!cached.sky && children.length === cached.childCount) return false
  }
  let sky: SkyLike | null = null
  for (let i = 0; i < children.length; i++) {
    if ('sunDirection' in children[i]) { sky = children[i] as SkyLike; break }
  }
  skyCache.set(scene, { sky, childCount: children.length })
  return sky !== null
}

/** Match the lava sea: retain a little night boost without bleaching hot colours. */
export function hotExposureDim(exposure: number, daytime = skyExposure.value): number {
  const over = exposure / (daytime > 1e-3 ? daytime : 1e-3)
  return over > 1 ? 1 / (over * 0.8 + 0.2) : 1
}

const sharedHotExposure = uniform(1).setGroup(renderGroup).onRenderUpdate(frame => {
  const scene = (frame.scene as T.Scene | null | undefined) ?? null
  const fid = frame.frameId ?? -1
  const daytime = skyExposure.value
  const exposure = frame.renderer?.toneMappingExposure ?? daytime
  if (scene === lastScene && fid >= 0 && fid === lastFrame && exposure === lastExposure && daytime === lastDaytime) {
    return lastValue
  }
  lastScene = scene
  lastFrame = fid
  lastExposure = exposure
  lastDaytime = daytime
  lastValue = hasSceneSky(scene) ? hotExposureDim(exposure, daytime) : 1
  return lastValue
})

/** Per-render update also works in paused inspection views and standalone model viewers. */
export function hotExposureNode() {
  return sharedHotExposure
}
