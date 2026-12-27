/**
 * The loading cover finds the tyre contact points (treadReach.ts) of the builds it does not warm
 * (issue 592). Covered entry builds config 0 of every kind and the player's own build
 * (swap.ts, entryWarmEntries); the alternate builds are made the first time one appears in play.
 * Their wheels' convex hulls cost a few milliseconds each, and a longer load beats any hitch in
 * play, so they are found here, from the wheel alone: no alternate body is built.
 */
import type { Mesh, Object3D } from 'three/webgpu'
import { cyberBajaWheel } from './cyber/behemothWheel'
import { OMEGA_BUILDS } from './omega/omegaChassis'
import { omegaRoadWheel } from './omega/stockBase'
import { omegaBehemothWheel } from './omega/behemothWheel'
import { warmOmegaTread } from './omega/omegaWheels'
import { stockTrackPod } from './tracks/stockTrackPod'
import { treadPoints } from './skins/treadReach'

/** Every tyre surface under `root` (CyberTyre in the Cyber's wheel scenes). */
function warmTyres(root: Object3D, isTyre: (mesh: Mesh) => boolean): void {
  root.traverse(o => { const mesh = o as Mesh; if (mesh.isMesh && isTyre(mesh)) treadPoints(mesh.geometry) })
}

export async function warmAlternateTreads(kinds: readonly string[], yieldFrame: (label: string) => Promise<void>): Promise<void> {
  if (kinds.includes('cyber')) {
    await yieldFrame('Warming Cyber tyres')
    // Behemoth and Leviathan share one wheel; Standard's is warmed with its truck.
    warmTyres(cyberBajaWheel(), mesh => (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material)?.name === 'CyberTyre')
  }
  if (kinds.includes('omega')) {
    await yieldFrame('Warming Omega tyres')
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
    warmTyres(stockTrackPod(), mesh => mesh.name === 'Track_Belt')
  }
}
