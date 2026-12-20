import { Group, type Object3D } from 'three/webgpu'
import { buildHybridBody, buildStockBody } from './stockBody'
import { buildStockHardware } from './stockHardware'
import { buildOmegaDistant, buildStockMovingParts } from './stockMovingParts'
import { stockSpec } from './stockShell'
import { OMEGA_ASSET_REVISIONS } from './omegaAssetManifest'
import { omegaGlbNodes } from './omegaGlb'

let shared: Group | undefined
let standard: Group | undefined
let moving: Group[] | undefined

function omegaMovingParts(): Group[] {
  return moving ??= buildStockMovingParts()
}

/** Other configurations use the cabin, moving parts and road wheel without building the Standard shell. */
function omegaSharedBase(): Group {
  if (!shared) {
    const scene = new Group()
    scene.add(...buildStockHardware(), ...omegaMovingParts().map(node => node.clone()))
    shared = scene
  }
  return shared
}

/** The road wheel every non-Behemoth build mounts, from the shared moving parts, without building a shell. */
export function omegaRoadWheel(): Object3D | undefined {
  return omegaMovingParts().find(node => node.name === 'omega-wheel')
}

export function stockOmegaBase(): Group {
  if (!standard) {
    const scene = omegaSharedBase()
    scene.add(buildStockBody(), ...buildOmegaDistant(stockSpec))
    standard = scene
  }
  return standard
}

type Shape = [Group, Group | null]
const builds = ['standard', 'behemoth', 'tracks', 'leviathan'] as const
const hybridShapes = new Map<number, Promise<Shape>>()

async function hybridShape(build: number, url: string): Promise<Shape> {
  const sculpt = await import('./omegaAsset').then(module => module.loadOmegaAsset(url))
  const base = new Group()
  base.name = 'omega-hybrid-source'
  const [front, rear] = buildStockHardware(true)
  if (!front || !rear) throw new Error('Omega hybrid is missing retained hardware')
  front.add(...sculpt.cabin.children.slice())
  rear.add(...sculpt.rear.children.slice())
  sculpt.dash.name = 'omega-dashboard-fascia'
  sculpt.tub.name = 'omega-cabin-tub'
  sculpt.steering.name = 'omega-steering'
  const movingParts = omegaMovingParts()
    .filter(node => node.name !== sculpt.steering.name)
    .map(node => node.clone())
  base.add(front, rear, sculpt.dash, sculpt.tub, sculpt.steering, ...movingParts)

  let delta: Group | null = null
  if (build === 1 || build === 2 || build === 3) {
    delta = (await import('./omegaVariant')).omegaHybridVariant(build, sculpt.body)
  } else {
    base.add(buildHybridBody(stockSpec, sculpt.body), ...buildOmegaDistant(stockSpec))
  }
  omegaGlbNodes(base, delta)
  return [base, delta]
}

/** Resolve the whole shape before mounting. A later truck can retry a failed request. */
export async function loadOmegaShape(build: number): Promise<Shape> {
  const revision = OMEGA_ASSET_REVISIONS[build]
  if (revision && typeof window !== 'undefined') {
    const url = `${import.meta.env.BASE_URL}models/omega/omega-${builds[build]}.glb?v=${revision}`
    let pending = hybridShapes.get(build)
    if (!pending) {
      pending = hybridShape(build, url).catch(err => {
        hybridShapes.delete(build)
        throw err
      })
      hybridShapes.set(build, pending)
    }
    try {
      return await pending
    } catch (err) {
      console.warn('Omega hybrid asset failed; keeping the generated shape', err)
    }
  }
  if (build === 1 || build === 2 || build === 3) {
    const variant = import('./omegaVariant')
    const base = omegaSharedBase()
    return [base, (await variant).omegaVariant(build)]
  }
  return [stockOmegaBase(), null]
}
