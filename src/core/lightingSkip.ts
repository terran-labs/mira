/**
 * Guards per-pixel SpotLight PBR BRDF evaluation in Three.js PhysicalLightingModel behind a
 * non-zero lightColor check. Headlights add two SpotLights to the scene whose intensity is 0
 * throughout the day (and whose cone misses ~95% of pixels at night). Without this guard every
 * opaque PBR material evaluates both full GGX + Fresnel + diffuse BRDFs on every pixel every frame.
 */
import * as THREE from 'three/webgpu'
import { If } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

let installed = false

export function installLightingSkip(): void {
  if (installed) return
  installed = true
  const proto = THREE.PhysicalLightingModel.prototype as unknown as {
    direct(input: DirectInput, builder: THREE.NodeBuilder): void
  }
  const origDirect = proto.direct
  proto.direct = function patchedDirect(input: DirectInput, builder: THREE.NodeBuilder): void {
    if (input?.lightNode?.light?.isSpotLight === true) {
      const lc = input.lightColor
      If(lc.r.add(lc.g).add(lc.b).greaterThan(1e-5), () => {
        origDirect.call(this, input, builder)
      })
      return
    }
    origDirect.call(this, input, builder)
  }
}
