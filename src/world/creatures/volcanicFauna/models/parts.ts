import * as THREE from 'three/webgpu'
import { attribute, smoothstep, uniform, vec3 } from 'three/tsl'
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
  const filament = smoothstep(.42, .88, tint.r.sub(tint.b))
  palette.fur.emissiveNode = vec3(1, .31, .047).mul(filament).mul(heat).mul(nightVisNode)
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
