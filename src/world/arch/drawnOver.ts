/**
 * World arch (#993): the driver's vehicle, kept in sight while the far view fills the screen.
 *
 * The far view held over the screen is two draws (FarView.ts). An opaque sheet covers everything
 * opaque drawn before it, whatever its depth, and writes a depth just behind the vehicle; a
 * transparent pass then clears the world's own water, spray and snow off the sheet. For as long as
 * they are up the vehicle's parts are drawn after them: the opaque ones over the sheet's order, the
 * transparent ones (glass, flame, a Zorb's shell) over the second pass's, each lot in the order it
 * had among itself. Afterwards every part has its own order again.
 *
 * The water sorts transparent parts too (acrossSurface.ts): it lowers one on the far side of the
 * surface and takes any order it did not set as that part's own. So a part's own order is found by
 * undoing that, and a raised part the water has lowered since is still raised.
 *
 * Only meshes are raised. three takes a Group's order for all that hangs under it.
 */
import type * as THREE from 'three/webgpu'
import { BELOW_WATER_SHIFT } from '../water/acrossSurface'

/** Room over the sheet for an opaque part whose own order is below zero. */
const OPAQUE_ROOM = 100
/** What a transparent part is raised by: over the second pass (4.5) with the water's 32 taken off again. */
const TRANSPARENT_LIFT = 2 * BELOW_WATER_SHIFT
/** A vehicle's own orders run from about -1 to 10. Over this one is raised, under minus this lowered by the water. */
const OWN_LIMIT = 20

type Drawn = THREE.Object3D & { isMesh?: boolean; material?: THREE.Material | THREE.Material[] }

function isOpaque(material: THREE.Material | THREE.Material[]): boolean {
  return Array.isArray(material) ? material.some(m => !m.transparent) : !material.transparent
}

/** The order that belongs to a part not raised: what it has, or had before the water lowered it. */
function ownOrder(mesh: Drawn, opaque: boolean): number {
  const order = mesh.renderOrder
  // The far half of a part split at the waterline is below the water by its own right.
  return !opaque && order < -OWN_LIMIT && mesh.userData.splitAcrossWater !== true ? order + BELOW_WATER_SHIFT : order
}

export class DrawnOver {
  private readonly own = new Map<THREE.Object3D, number>()

  /** `sheet`: the draw order of the opaque sheet. */
  constructor(private readonly sheet: number) {}

  /** Once before each draw: parts that came since the last (another detail level, a Zorb opening) are raised too. */
  raise(roots: Iterable<THREE.Object3D>): void {
    for (const root of roots) root.traverse(object => {
      const mesh = object as Drawn
      if (mesh.isMesh !== true || !mesh.material) return
      const opaque = isOpaque(mesh.material), before = this.own.get(mesh)
      const raised = before !== undefined && mesh.renderOrder > OWN_LIMIT
      // One that has turned from glass to solid since needs the higher of the two.
      if (raised && (!opaque || mesh.renderOrder > this.sheet)) return
      const own = raised ? before : ownOrder(mesh, opaque)
      this.own.set(mesh, own)
      mesh.renderOrder = own + (opaque ? this.sheet + OPAQUE_ROOM : TRANSPARENT_LIFT)
    })
  }

  /** Every part back to its own order, those that have left the vehicle since included. */
  restore(): void {
    // One no longer raised was given another order by its owner meanwhile: that one stands.
    for (const [mesh, own] of this.own) if (mesh.renderOrder > OWN_LIMIT) mesh.renderOrder = own
    this.own.clear()
  }
}
