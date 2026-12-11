/**
 * Guards expensive per-pixel PBR terms in Three.js PhysicalLightingModel that evaluate to a no-op
 * on most pixels:
 *  - direct(): guards DirectionalLight and SpotLight BRDFs behind a non-zero lightColor check
 *    (headlight SpotLights have 0 intensity by day and miss ~95% of pixels at night).
 *  - ambientOcclusion(): guards Lagarde's specular AO exp2() + pow() behind ambientOcclusion < 0.9995.
 *    For any ao >= 1.0 (including TerminatorSkyLightNode ambientScaleAt > 1.0), dotNV >= 0 and
 *    aoExp > 0 imply pow(dotNV + ao, aoExp) >= 1.0, so clamp(ao - (1 - pow(...)), 0, 1) === 1.0.
 *    Diffuse, clearcoat, and sheen indirect terms still multiply by ao unconditionally.
 */
import * as THREE from 'three/webgpu'
import { If, normalView, positionViewDirection, roughness, vec3 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

let installed = false

export function installLightingSkip(): void {
  if (installed) return
  installed = true
  const proto = THREE.PhysicalLightingModel.prototype as unknown as {
    direct(input: DirectInput, builder: THREE.NodeBuilder): void
    ambientOcclusion(builder: THREE.NodeBuilder): void
  }
  const origDirect = proto.direct
  proto.direct = function patchedDirect(this: DirectInput, input: DirectInput, builder: THREE.NodeBuilder): void {
    const light = input?.lightNode?.light
    const isSpot = light?.isSpotLight === true
    const isDir = light?.isDirectionalLight === true
    if (isSpot || isDir) {
      const lc = input.lightColor
      if (isDir && input.reflectedLight) {
        // Initialize direct accumulators at top-level before the guard so WebGL 2 GLSL
        // never reads uninitialized locals when the first light (sun/moon) is skipped.
        input.reflectedLight.directDiffuse.addAssign(vec3(0))
        input.reflectedLight.directSpecular.addAssign(vec3(0))
        if (this.clearcoat && this.clearcoatSpecularDirect) this.clearcoatSpecularDirect.addAssign(vec3(0))
        if (this.sheen && this.sheenSpecularDirect) this.sheenSpecularDirect.addAssign(vec3(0))
      }
      If(lc.r.add(lc.g).add(lc.b).greaterThan(1e-5), () => {
        origDirect.call(this, input, builder)
      })
      return
    }
    origDirect.call(this, input, builder)
  }

  proto.ambientOcclusion = function patchedAmbientOcclusion(this: DirectInput, builder: THREE.NodeBuilder): void {
    const { ambientOcclusion, reflectedLight } = builder.context as DirectInput

    if (this.clearcoat === true) {
      this.clearcoatSpecularIndirect.mulAssign(ambientOcclusion)
    }

    if (this.sheen === true) {
      this.sheenSpecularIndirect.mulAssign(ambientOcclusion)
    }

    reflectedLight.indirectDiffuse.mulAssign(ambientOcclusion)

    If(ambientOcclusion.lessThan(0.9995), () => {
      const dotNV = normalView.dot(positionViewDirection).clamp()
      const aoNV = dotNV.add(ambientOcclusion)
      const aoExp = roughness.mul(-16).oneMinus().negate().exp2()
      const aoNode = ambientOcclusion.sub(aoNV.pow(aoExp).oneMinus()).clamp()
      reflectedLight.indirectSpecular.mulAssign(aoNode)
    })
  }
}
