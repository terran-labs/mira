import { Group } from 'three/webgpu'
import { cyberCabin } from './stockHardware'
import { cyberBajaWheel } from './behemothWheel'
import { buildCyberVariantHull } from './cyberVariantHull'
import { CYBER_CONFIG, type CyberConfigId } from './params'

type Variant = Exclude<CyberConfigId, typeof CYBER_CONFIG.standard>
const bodies = new Map<Variant, { base: Group; body: Group }>()

/** The dashboard and glazing use the same drawing. Keep the raised pod
 * lamps and the floor over the tandem axle with their own configuration. */
export function cyberVariant(config: Variant) {
  let source = bodies.get(config)
  if (!source) {
    const { body, shared } = buildCyberVariantHull(config)
    const base = new Group()
    base.name = 'cyber-generated-cabin'
    base.userData.classA = true
    base.add(...cyberCabin(config), ...shared)
    source = { base, body }
    bodies.set(config, source)
  }
  return { ...source, wheels: config === CYBER_CONFIG.tracks ? null : cyberBajaWheel() }
}
