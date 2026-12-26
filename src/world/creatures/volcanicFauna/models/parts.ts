import * as THREE from 'three/webgpu'
import { attribute, float, fwidth, max, smoothstep, uniform, vec3 } from 'three/tsl'
import { hotExposureNode } from '../../../../vehicles/skins/hotExposure'
import { nightVisNode } from '../../../terrain/bioGlow'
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
  // Screen-space pre-filtering (#1318): soften the upper ramp shoulder and conserve
  // energy as glowing seams narrow toward sub-pixel widths, keeping mid-distance
  // molten cracks vivid while preventing isolated pixels from strobing bloom in motion.
  const fw = fwidth(rb)
  const filament = smoothstep(float(.42), float(.88).add(fw.mul(.35)), rb)
  const subpixel = max(fw.sub(.45), float(0))
  const aaEnergy = float(1).div(float(1).add(subpixel.mul(.85)))
  // Compensate night auto-exposure like lava and vehicle lamps so molten cracks keep
  // rich amber-orange glow at night instead of bleaching yellow-white into bloom flares.
  const nightGain = hotExposureNode().mul(2.35)
  palette.fur.emissiveNode = vec3(1, .31, .047).mul(filament).mul(aaEnergy).mul(heat).mul(nightVisNode).mul(nightGain)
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
