import { Group } from 'three/webgpu'
import { cyberCabin } from './stockHardware'
import { cyberBajaWheel } from './behemothWheel'
import { buildCyberVariantHull } from './cyberVariantHull'
import { CYBER_CONFIG, type CyberConfigId } from './params'

type Variant = Exclude<CyberConfigId, typeof CYBER_CONFIG.standard>
const bodies = new Map<Variant, Group>()
let base: Group | undefined

/** Behemoth and Leviathan mount the same wheel at their own axle positions and scales. */
export function cyberVariant(config: Variant) {
  let body = bodies.get(config)
  if (!body) {
    const built = buildCyberVariantHull(config, !base)
    if (!base) {
      base = new Group()
      base.name = 'cyber-generated-cabin'
      base.userData.classA = true
      base.add(...cyberCabin(), ...built.shared)
    }
    body = built.body
    bodies.set(config, body)
  }
  return { base: base!, body, wheels: config === CYBER_CONFIG.tracks ? null : cyberBajaWheel() }
}
