import { Group } from 'three/webgpu'
import { CYBER_CONFIG } from './params'
import { buildCyberHull } from './stockHull'
import { aeroWheel, bumperJets, buildCyberSharedHardware } from './stockHardware'

let shared: { scene: Group; hardware: Group[] } | undefined
let standard: Group | undefined

function sharedBase() {
  if (!shared) {
    const hardware = buildCyberSharedHardware()
    const scene = new Group()
    scene.add(...hardware)
    shared = { scene, hardware }
  }
  return shared
}

/** Standard and variants share the immutable cabin, glass and lights. */
export function stockCyberBase(): Group {
  if (!standard) {
    const { scene, hardware } = sharedBase()
    scene.add(bumperJets(), ...aeroWheel(), ...buildCyberHull(hardware))
    standard = scene
  }
  return standard
}

/** Tracks takes its wheel scene from the separately loaded fleet pod. */
export async function loadCyberShape(config: number): Promise<[base: Group, delta: Group | null, wheels: Group | null]> {
  if (config === CYBER_CONFIG.knobby || config === CYBER_CONFIG.tracks || config === CYBER_CONFIG.leviathan) {
    const variant = import('./cyberVariant')
    const { scene, hardware } = sharedBase()
    const { body, wheels } = (await variant).cyberVariant(config, hardware)
    return [scene, body, wheels]
  }
  const stock = stockCyberBase()
  return [stock, null, stock]
}
