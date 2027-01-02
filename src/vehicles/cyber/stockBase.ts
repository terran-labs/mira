import { Group } from 'three/webgpu'
import { delivered } from '../unseenBody'
import { CYBER_CONFIG } from './params'
import { drain, runBreathing, type SliceStep } from '../../core/sliced'
import { cyberVariant } from './cyberVariant'
import { cyberHullSteps } from './stockHull'
import { aeroWheel, bumperJets, cyberSharedHardwareSteps, fallbackRearLight, standardThrusters } from './stockHardware'

let shared: { scene: Group; hardware: Group[] } | undefined
let standard: Group | undefined
let making: Promise<Group> | undefined

// Two trucks may load at once and take turns here. Nothing is kept or joined to the shared scene until it is
// whole, and whoever is whole first is the one both use.
function* sharedBaseSteps(): Generator<SliceStep, NonNullable<typeof shared>> {
  if (!shared) {
    const hardware = yield* cyberSharedHardwareSteps()
    if (!shared) {
      const scene = new Group()
      scene.add(...hardware)
      shared = { scene, hardware }
    }
  }
  return shared
}

/** Standard and variants share the immutable cabin, glass and lights. */
function* stockCyberBaseSteps(): Generator<SliceStep, Group> {
  if (!standard) {
    const shared = yield* sharedBaseSteps()
    // Keep the variant diffuser separate from the ten Rocketman ports.
    const hardware = shared.hardware.map(node => {
      if (node.name === 'Shared_Thruster') return standardThrusters()
      if (node.name === 'Shared_RearLight') return fallbackRearLight()
      return node.clone()
    })
    yield
    const jets = bumperJets()
    yield
    const wheel = aeroWheel()
    yield
    const hull = yield* cyberHullSteps(hardware)
    if (!standard) {
      const scene = new Group()
      scene.add(...hardware, jets, ...wheel, ...hull)
      standard = scene
    }
  }
  return standard
}

/** The same shape made in one go. */
export const stockCyberBase = (): Group => drain(stockCyberBaseSteps())

let sculpt: Promise<Group | undefined> | undefined

async function loadStandard(): Promise<Group | undefined> {
  // The file wait is bounded. A late download can serve a later truck,
  // but cannot change a truck that already has its generated body.
  let file: Awaited<ReturnType<typeof fetchStandard>> | undefined
  await delivered(fetchStandard().then(value => { file = value }))
  if (!file) return undefined
  const { url, loadMeshoptGlb, cyberSource } = file
  return cyberSource((await loadMeshoptGlb(url)).scene)
}

async function fetchStandard() {
  const [{ default: url }, { loadMeshoptGlb, downloadMeshoptGlb }, { cyberSource }] = await Promise.all([
    import('./meshes/cyber-base.glb?url'), import('../skins/meshoptGlb'), import('./cyberAsset'),
  ])
  await downloadMeshoptGlb(url)
  return { url, loadMeshoptGlb, cyberSource }
}

/** Tracks takes its wheel scene from the separately loaded fleet pod. */
export async function loadCyberShape(config: number): Promise<[base: Group, delta: Group | null, wheels: Group | null]> {
  if (config === CYBER_CONFIG.knobby || config === CYBER_CONFIG.tracks || config === CYBER_CONFIG.leviathan) {
    const { scene, hardware } = drain(sharedBaseSteps())
    const { body, wheels } = cyberVariant(config, hardware)
    return [scene, body, wheels]
  }
  // The dive and all parked players share one decode. A later entry can retry
  // a failed download. The generated truck still works with stale asset URLs.
  if (typeof window !== 'undefined') {
    try {
      const base = await (sculpt ??= loadStandard().then(value => {
        if (!value) sculpt = undefined
        return value
      }).catch(error => {
        sculpt = undefined
        throw error
      }))
      if (base) return [base, null, base]
    } catch (error) {
      console.warn('Cyber model unavailable, using generated body', error)
    }
  }
  const stock = standard ?? await (making ??= runBreathing(stockCyberBaseSteps()).finally(() => { making = undefined }))
  return [stock, null, stock]
}
