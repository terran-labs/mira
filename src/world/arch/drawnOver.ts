/**
 * World arch (#993): the driver's vehicle, kept in sight while the far view fills the screen.
 *
 * The far view's sheet covers everything drawn before it, whatever its depth, and writes a depth
 * just behind the vehicle. So the vehicle has to be drawn after it: for the length of the fill its
 * opaque meshes are raised above the sheet's draw order, in the order they had among themselves.
 * Its transparent parts (glass, flame, lamp glare, a Zorb's shell) are left alone: three draws
 * those after every opaque mesh as it is, and the sheet's depth is behind them.
 *
 * Only meshes are raised. three takes a Group's own draw order for all that hangs under it, the
 * transparent parts too.
 */
import type * as THREE from 'three/webgpu'

/** The draw order of the far view's sheet among the opaque meshes: over anything the game has there (10 at most). */
export const ARCH_SHEET_ORDER = 1000
/** Room above the sheet for a part whose own draw order is below zero. */
const ROOM = 100

type Drawn = THREE.Object3D & { isMesh?: boolean; material?: THREE.Material | THREE.Material[] }

function isOpaque(material: THREE.Material | THREE.Material[] | undefined): boolean {
  if (!material) return false
  return Array.isArray(material) ? material.some(m => !m.transparent) : !material.transparent
}

export class DrawnOver {
  private readonly held = new Map<THREE.Object3D, { own: number; raised: number }>()

  /** `sheet`: the draw order of what the vehicle must be drawn over. */
  constructor(private readonly sheet: number) {}

  /** Once before each draw: parts that came since the last (another detail level, a Zorb's opening) are raised too. */
  raise(roots: Iterable<THREE.Object3D>): void {
    for (const root of roots) root.traverse(object => {
      const mesh = object as Drawn
      if (mesh.isMesh !== true || !isOpaque(mesh.material)) return
      const was = this.held.get(mesh)
      if (was && mesh.renderOrder === was.raised) return
      // New here, or given another order by its owner since: that one is its own now.
      const own = mesh.renderOrder, raised = this.sheet + ROOM + own
      mesh.renderOrder = raised
      this.held.set(mesh, { own, raised })
    })
  }

  /** Every part back to the order it had, those that have left the vehicle since included. */
  restore(): void {
    for (const [mesh, { own, raised }] of this.held) if (mesh.renderOrder === raised) mesh.renderOrder = own
    this.held.clear()
  }
}
