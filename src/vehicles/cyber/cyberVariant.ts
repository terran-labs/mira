import { Group } from 'three/webgpu'
import { buildCyberBehemothWheel } from './behemothWheel'
import { buildCyberVariantHull } from './cyberVariantHull'
import { CYBER_CONFIG, type CyberConfigId } from './params'

type Variant = Exclude<CyberConfigId, typeof CYBER_CONFIG.standard>
const bodies = new Map<Variant, Group>()
let bajaWheel: Group | undefined

/** Behemoth and Leviathan mount the same wheel at their own axle positions and scales. */
export function cyberVariant(config: Variant, hardware: readonly Group[]) {
  let body = bodies.get(config)
  if (!body) {
    body = new Group()
    body.add(...buildCyberVariantHull(config, hardware))
    bodies.set(config, body)
  }
  if (config === CYBER_CONFIG.tracks) return { body, wheels: null }
  if (!bajaWheel) {
    bajaWheel = new Group().add(...buildCyberBehemothWheel())
  }
  return { body, wheels: bajaWheel }
}
