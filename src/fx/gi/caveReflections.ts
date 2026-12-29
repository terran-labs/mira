import type { MeshStandardNodeMaterial } from 'three/webgpu'
import { float, Fn, If, mix, positionWorld, renderGroup, smoothstep, uniform } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { deviceClassSync } from '../../core/device'
import { flashSwitches } from '../../core/flashSwitches'
import { caveAccessAt, setCaveSunVisibility } from '../../world/sky/terminatorNodes'
import { ddgiGpuState, nearSkyOpenness } from './ddgiNodes'

const strength = defineParam({
  id: 'gfx.ddgiCaveOcclusion', group: 'Graphics', scope: 'client', hidden: true,
  label: 'DDGI cave sun and sky occlusion', default: 1, min: 0, max: 1, step: 0.05,
})
const enabled = uniform(0).setGroup(renderGroup).onRenderUpdate(() =>
  ddgiGpuState.geometryReady && ddgiGpuState.global.x > 0 ? strength.value : 0)

/** Attenuate the outdoor key and sky reflections. Direct lamps and local emission keep their glints.
 * The passage bounds visibility even when a probe on the other side of rock sees open sky.
 * Reuse the sky access sample shared by fog and sky lighting. */
export function occludeCaveReflections(material: MeshStandardNodeMaterial): void {
  if (!flashSwitches.ddgi1 || deviceClassSync() !== 'desktop') return
  const share = Fn(() => {
    const access = caveAccessAt(positionWorld).toVar()
    const visibility = float(1).toVar()
    If(enabled.greaterThan(0).and(access.lessThan(1)), () => {
      const interior = smoothstep(0.05, 0.85, access)
      const cover = smoothstep(0, 0.15, float(1).sub(access))
      visibility.assign(mix(1, interior.mul(nearSkyOpenness()), enabled.mul(cover)))
    })
    return visibility
  })()
  setCaveSunVisibility(material, share)
  const setup = material.setupEnvironment.bind(material)
  material.setupEnvironment = builder => {
    const env = setup(builder)
    const capabilities = builder as typeof builder & { isAvailable(feature: string): boolean }
    if (!env || !capabilities.isAvailable('storageBuffer')) return env
    const build = env.setup.bind(env)
    env.setup = b => {
      const result = build(b)
      const ctx = b.context as { radiance: { mulAssign(k: typeof share): void }
        lightingModel?: { clearcoatRadiance?: { mulAssign(k: typeof share): void } } }
      ctx.radiance.mulAssign(share)
      ctx.lightingModel?.clearcoatRadiance?.mulAssign(share)
      return result
    }
    return env
  }
}
