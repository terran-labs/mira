import { Group } from 'three/webgpu'
import { cyberCabin } from './stockHardware'
import { cyberBajaWheel } from './behemothWheel'
import { buildCyberVariantHull } from './cyberVariantHull'
import { CYBER_CONFIG, type CyberConfigId } from './params'

type Variant = Exclude<CyberConfigId, typeof CYBER_CONFIG.standard>
const bodies = new Map<Variant, Group>()
let shared: Group | undefined

/** The dashboard and glazing use the same drawing. Keep the raised pod
 * lamps and the floor over the tandem axle with their own configuration. */
export function cyberVariant(config: Variant) {
  let body = bodies.get(config)
  if (!body) {
    const built = buildCyberVariantHull(config, !shared)
    if (!shared) {
      shared = new Group()
      shared.name = 'cyber-generated-cabin'
      shared.userData.classA = true
      shared.add(...cyberCabin(true), ...built.shared)
    }
    body = built.body
    bodies.set(config, body)
  }
  return { base: shared!, body, wheels: config === CYBER_CONFIG.tracks ? null : cyberBajaWheel() }
}
