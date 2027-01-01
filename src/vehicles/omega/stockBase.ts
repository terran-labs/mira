import { Group, type Object3D } from 'three/webgpu'
import { buildHybridBody, buildStockBody } from './stockBody'
import { breathe, drain, runBreathing } from '../../core/sliced'
import { buildStockHardware, stockHardwareSteps } from './stockHardware'
import { buildOmegaDistant, omegaDistantSteps, stockMovingPartSteps } from './stockMovingParts'
import { stockSpec } from './stockShell'
import { omegaHybridVariant, omegaVariant } from './omegaVariant'
import { omegaGlbNodes } from './omegaGlb'

let shared: Group | undefined
let standard: Group | undefined
let moving: Group[] | undefined

function omegaMovingParts(): Group[] {
  return moving ??= drain(stockMovingPartSteps())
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
    const scene = omegaSharedBase().clone()
    scene.add(buildStockBody(), ...buildOmegaDistant(stockSpec))
    standard = scene
  }
  return standard
}

type Shape = [Group, Group | null]
const builds = ['standard', 'behemoth', 'tracks', 'leviathan'] as const
const hybridShapes = new Map<number, Promise<Shape>>()
// An unexported source checkout has no URL modules and uses the stock generator.
const assetUrls: Record<string, () => Promise<string>> = typeof window === 'undefined' ? {} : import.meta.glob<string>('./meshes/omega-*.glb', {
  query: '?url&no-inline',
  import: 'default',
})

/** Gives the page a turn between the parts, so that no truck arriving holds it for all of them (#866). */
async function hybridShape(build: number, baseUrl: string, variantUrl: string): Promise<Shape> {
  const sculpt = await import('./omegaAsset').then(module => module.loadOmegaAsset(baseUrl, variantUrl))
  const base = new Group()
  base.name = 'omega-hybrid-source'
  const [front, rear] = await runBreathing(stockHardwareSteps(true, build === 2))
  if (!front || !rear) throw new Error('Omega hybrid is missing retained hardware')
  rear.add(...sculpt.rear.children.slice())
  sculpt.cabin.name = 'omega-cabin-detail-source'
  sculpt.dash.name = 'omega-dashboard-fascia'
  sculpt.tub.name = 'omega-cabin-tub'
  sculpt.steering.name = 'omega-steering'
  const made = moving ?? await runBreathing(stockMovingPartSteps())
  // Something else may have made them meanwhile; everybody shares one set.
  moving ??= made
  await breathe()
  const movingParts = omegaMovingParts()
    .filter(node => node.name !== sculpt.steering.name)
    .map(node => node.clone())
  base.add(front, rear, sculpt.cabin, sculpt.dash, sculpt.tub, sculpt.steering, ...movingParts)
  await breathe()

  let delta: Group | null = null
  if (build === 1 || build === 2 || build === 3) {
    delta = omegaHybridVariant(build, sculpt.body)
  } else {
    base.add(buildHybridBody(stockSpec, sculpt.body))
    base.add(...await runBreathing(omegaDistantSteps(stockSpec)))
  }
  omegaGlbNodes(base, delta)
  return [base, delta]
}

/**
 * Fetch what `loadOmegaShape(build)` reads and build nothing. Resolves once all of it is here, also for a load that is
 * already under way. Rejects when a file fails; the load says so itself and asks again next time.
 */
export async function downloadOmegaShape(build: number): Promise<void> {
  const urls = [assetUrls['./meshes/omega-base.glb'], assetUrls[`./meshes/omega-${builds[build]}.glb`]]
  if (typeof window === 'undefined' || !urls.every(Boolean)) return
  const [{ downloadMeshoptGlb }] = await Promise.all([import('../skins/meshoptGlb'), import('./omegaAsset')])
  await Promise.all(urls.map(async url => downloadMeshoptGlb(await url())))
}

/** Resolve the whole shape before mounting. A later truck can retry a failed request. */
export async function loadOmegaShape(build: number): Promise<Shape> {
  const baseUrl = assetUrls['./meshes/omega-base.glb']
  const variantUrl = assetUrls[`./meshes/omega-${builds[build]}.glb`]
  if (baseUrl && variantUrl && typeof window !== 'undefined') {
    let pending = hybridShapes.get(build)
    if (!pending) {
      pending = Promise.all([baseUrl(), variantUrl()])
        .then(([base, variant]) => hybridShape(build, base, variant))
        .catch(err => {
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
  return generatedOmegaShape(build)
}

/** Complete close and distant geometry, available even when the deployed asset URLs are stale. */
export function generatedOmegaShape(build: number): Shape {
  if (build === 1 || build === 2 || build === 3) return [omegaSharedBase(), omegaVariant(build)]
  return [stockOmegaBase(), null]
}
