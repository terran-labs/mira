import { Group } from 'three/webgpu'
import { cyberBajaWheel } from './behemothWheel'
import { buildCyberVariantHull } from './cyberVariantHull'
import { CYBER_CONFIG, type CyberConfigId } from './params'

type Variant = Exclude<CyberConfigId, typeof CYBER_CONFIG.standard>
const bodies = new Map<Variant, Group>()

/** Behemoth and Leviathan mount the same wheel at their own axle positions and scales. */
export function cyberVariant(config: Variant, hardware: readonly Group[]) {
  let body = bodies.get(config)
  if (!body) {
    body = new Group()
    body.add(...buildCyberVariantHull(config, hardware))
    bodies.set(config, body)
  }
  if (config === CYBER_CONFIG.tracks) return { body, wheels: null }
  return { body, wheels: cyberBajaWheel(config === CYBER_CONFIG.knobby) }
}
