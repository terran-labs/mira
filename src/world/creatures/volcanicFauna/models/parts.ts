import * as THREE from 'three/webgpu'
import { attribute, float, fwidth, mix, smoothstep, uniform, vec3 } from 'three/tsl'
import { hotExposureNode } from '../../../../vehicles/skins/hotExposure'
import { nightVisNode } from '../../../terrain/bioGlow'
import { fireLight } from '../../fireLight'
import { joint, materials, Sculpt, type Coat } from '../../worldFauna/sculpt'

/** Use one coat for the entire cast. Only lantern strokes have a red minus
 * blue difference above .65 in linear colour. The first anchor belongs to
 * the same animal in every LOD. Warm-up copies carry no light. */
export function volcanicMaterials(mobile: boolean) {
  const palette = materials(mobile, true)
  const heat = uniform(0).onObjectUpdate(({ object }) => {
    const anchor = (object as THREE.SkinnedMesh | undefined)?.skeleton?.bones[0]
    return Number((anchor ?? object)?.userData.volcanicLight ?? 0)
  })
  const tint = attribute('color', 'vec3')
  const rb = tint.r.sub(tint.b)
  // Screen-space pre-filtering (#1318): keep the ramp continuous so mid-distance molten
  // seams stay vivid and clearly readable, while easing sub-pixel peaks toward a warm
  // ember floor so isolated pixels cannot spike into HDR bloom strobing in motion.
  const fw = fwidth(rb)
  const filament = smoothstep(float(.40), float(.80), rb)
  const aaEnergy = mix(float(1), float(.68), smoothstep(float(.40), float(1.6), fw))
  // Compensate night auto-exposure like lava and vehicle lamps so molten cracks keep
  // rich amber-orange glow across the night instead of bleaching yellow-white into bloom flares.
  const nightGain = hotExposureNode().mul(3.6)
  const { coat } = fireLight()
  palette.fur.emissiveNode = vec3(1, .31, .047).mul(filament).mul(aaEnergy).mul(heat).mul(nightVisNode).mul(nightGain).add(coat)
  palette.polished.emissiveNode = coat
  return palette
}

// Give the shell seams and the wing veins explicit sample rows. Automatic
// distance thinning loses narrow lines or drops the entire antenna.
export function part(ctx: Coat, parent: THREE.Group, name: string,
  sculpt: (s: Sculpt, level: number) => void, gloss = false, last = 2) {
  const single = { ...ctx, batch: undefined, mobile: false }
  if (!ctx.batch) {
    const s = new Sculpt(single, parent, name, gloss)
    sculpt(s, 0)
    return s.finish(true)
  }
  const anchor = joint(parent, name)
  if (ctx.batch.worn) { ctx.batch.add(anchor, gloss, []); return anchor }
  const staging = new THREE.Group()
  const levels = [0, 1, 2].map(level => {
    if (level > last) return
    const s = new Sculpt(single, staging, name, gloss)
    sculpt(s, level)
    return (s.finish(true) as THREE.Mesh).geometry as THREE.BufferGeometry
  })
  ctx.batch.add(anchor, gloss, levels)
  return anchor
}
