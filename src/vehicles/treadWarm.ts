/**
 * The loading cover finds the tyre contact points (treadReach.ts) of the builds it does not warm
 * (issue 592). Covered entry builds config 0 of every kind and the player's own build
 * (swap.ts, entryWarmEntries); the alternate builds are made the first time one appears in play.
 * Their wheels' convex hulls cost a few milliseconds each, and a longer load beats any hitch in
 * play, so they are found here, from the wheel alone: no alternate body is built.
 */
import type { Mesh, Object3D } from 'three/webgpu'
import { treadPoints } from './skins/treadReach'

/** Every tyre surface under `root` (CyberTyre in the Cyber's wheel scenes). */
function warmTyres(root: Object3D, isTyre: (mesh: Mesh) => boolean): void {
  root.traverse(o => { const mesh = o as Mesh; if (mesh.isMesh && isTyre(mesh)) treadPoints(mesh.geometry) })
}

const ignorePrefetchError = () => {}

/** Pre-fetch dynamic wheel/track module chunks (pure JS fetch, zero GPU work) ahead of CPU tread hull warming. */
export function prefetchAlternateTreadModules(kinds: readonly string[]): void {
  if (kinds.includes('cyber')) void import('./cyber/behemothWheel').catch(ignorePrefetchError)
  if (kinds.includes('omega')) {
    void import('./omega/omegaChassis').catch(ignorePrefetchError)
    void import('./omega/stockBase').catch(ignorePrefetchError)
    void import('./omega/behemothWheel').catch(ignorePrefetchError)
    void import('./omega/omegaWheels').catch(ignorePrefetchError)
  }
  if (kinds.includes('cyber') || kinds.includes('omega')) void import('./tracks/stockTrackPod').catch(ignorePrefetchError)
}

/**
 * What the tap on a planet may start while the dive is on screen: the Cyber's and the Omega's modules and
 * files. Nothing here makes a mesh or a vehicle (#866). Building both held the dive for three long frames.
 */
export function downloadParkedTrucks(kinds: readonly string[]): void {
  if (kinds.includes('cyber')) void import('./cyber/stockBase').catch(ignorePrefetchError)
  if (kinds.includes('omega')) void import('./omega/stockBase').then(module => module.downloadOmegaShape(0)).catch(ignorePrefetchError)
}

export async function warmAlternateTreads(kinds: readonly string[], yieldFrame: (label: string) => Promise<void>): Promise<void> {
  if (kinds.includes('cyber')) {
    await yieldFrame('Warming Cyber tyres')
    // Behemoth and Leviathan share one wheel; Standard's is warmed with its truck.
    const { cyberBajaWheel } = await import('./cyber/behemothWheel')
    warmTyres(cyberBajaWheel(), mesh => (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name === 'CyberTyre')
  }
  if (kinds.includes('omega')) {
    await yieldFrame('Warming Omega tyres')
    const [{ OMEGA_BUILDS }, { omegaRoadWheel }, { omegaBehemothWheel }, { warmOmegaTread }] = await Promise.all([
      import('./omega/omegaChassis'), import('./omega/stockBase'), import('./omega/behemothWheel'), import('./omega/omegaWheels'),
    ])
    for (const build of OMEGA_BUILDS) {
      if (build.gear === 'tracks') continue
      // The off-road build mounts the Behemoth wheel; the others the road wheel, each at its own width.
      const node = build.gear === 'offroad' ? omegaBehemothWheel() : omegaRoadWheel()
      if (node) warmOmegaTread(node, build.width)
    }
  }
  if (kinds.includes('cyber') || kinds.includes('omega')) {
    await yieldFrame('Warming track pods')
    // Shared industrial track pod belt (issue 639): warmed once for both Cyber Tracks and Omega Tracks.
    const { stockTrackPod } = await import('./tracks/stockTrackPod')
    warmTyres(stockTrackPod(), mesh => mesh.name === 'Track_Belt')
  }
}
