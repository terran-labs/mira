import { Group, type Object3D } from 'three/webgpu'
import { buildStockBody } from './stockBody'
import { buildStockHardware } from './stockHardware'
import { buildOmegaDistant, buildStockMovingParts } from './stockMovingParts'
import { stockSpec } from './stockShell'

let shared: Group | undefined
let standard: Group | undefined

/** Other configurations use the cabin, moving parts and road wheel without building the Standard shell. */
function omegaSharedBase(): Group {
  if (!shared) {
    const scene = new Group()
    scene.add(...buildStockHardware(), ...buildStockMovingParts())
    shared = scene
  }
  return shared
}

/** The road wheel every non-Behemoth build mounts, from the shared moving parts, without building a shell. */
export function omegaRoadWheel(): Object3D | undefined {
  return omegaSharedBase().getObjectByName('omega-wheel')
}

export function stockOmegaBase(): Group {
  if (!standard) {
    const scene = omegaSharedBase()
    scene.add(buildStockBody(), ...buildOmegaDistant(stockSpec))
    standard = scene
  }
  return standard
}

/** Standard loads only the stock generator. Request variant code before constructing its shared cabin. */
export async function loadOmegaShape(build: number): Promise<[Group, Group | null]> {
  if (build === 1 || build === 2 || build === 3) {
    const variant = import('./omegaVariant')
    const base = omegaSharedBase()
    return [base, (await variant).omegaVariant(build)]
  }
  return [stockOmegaBase(), null]
}
