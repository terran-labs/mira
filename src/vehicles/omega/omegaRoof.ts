/**
 * The Omega's sky roof (issue 451): four framed panels of tinted glass over the cabin, front
 * left, front right, rear left and rear right, that come off. `setRoofOpen(0)` is a closed SUV;
 * `setRoofOpen(1)` has all four lifted off their rails and stowed, the cabin open to the sky.
 *
 * Each panel is one piece and one draw: a pane of tinted glass with its own dark border and latch,
 * all in the one glass material. The rails it sits in are the body's.
 */
import * as T from 'three/webgpu'
import { Batch, craftMaterial, disposeCraft } from './craftKit'
import { DROP_GLASS, glassX, omegaGlassPose, omegaRoofCrown, omegaRoofPanelPose, ROOF_BAY_Z, roofSealRetraction } from './omegaGlb'
import { releaseVehicleGeometry } from '../skins/geometryLifetime'

export type RoofPanelId = 'front-left' | 'front-right' | 'rear-left' | 'rear-right'
export const ROOF_PANELS: readonly RoofPanelId[] = ['front-left', 'front-right', 'rear-left', 'rear-right']

export interface RoofOpening {
  /** The opening's middle in the vehicle's frame, and its half width (x) and half length (z), metres. */
  centre: readonly [number, number, number]
  halfWidth: number
  halfLength: number
  /** Where the panels are stowed: the middle of the cargo floor. */
  stow: readonly [number, number, number]
}

const smooth = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u) }

/** A panel's place for an opening amount: offset from closed, its tilt, and how much of it is left to see (0 stowed away). */
export function roofPanelPose(index: number, open: number, opening: RoofOpening, out = { x: 0, y: 0, z: 0, tilt: 0, roll: 0, shown: 1 }): typeof out {
  const t = Math.max(0, Math.min(1, Number.isFinite(open) ? open : 0))
  const front = index < 2
  // The front pair and its central bar travel together; the rear pair follows.
  const own = Math.max(0, Math.min(1, t * 1.45 - (front ? 0 : index * 0.15)))
  const lift = smooth(own / 0.45), carry = smooth((own - 0.35) / 0.65)
  const left = index % 2 === 0
  const homeX = (left ? -1 : 1) * opening.halfWidth * 0.5, homeZ = (front ? -1 : 1) * opening.halfLength * 0.5
  // Up off the rails and out to its own side, then back and down onto the stack in the cargo bay.
  out.x = front ? 0 : (left ? -1 : 1) * 0.22 * lift * (1 - carry) + (opening.stow[0] - opening.centre[0] - homeX) * carry + 0
  out.y = 0.34 * lift * (1 - carry) + (opening.stow[1] + (front ? 0 : index) * 0.045 - opening.centre[1]) * carry
  out.z = (opening.stow[2] - opening.centre[2] - homeZ) * carry
  // (+ 0: a product with a closed roof's 0 can be -0.)
  out.tilt = (front ? -1 : 1) * 0.16 * lift * (1 - carry) + 0
  out.roll = front ? 0 : (left ? 1 : -1) * 0.2 * lift * (1 - carry) + 0
  out.shown = own >= 1 ? 0 : 1
  return out
}

export class OmegaRoof {
  readonly object = new T.Group()
  readonly panels: readonly T.Group[]
  private amount = 0
  private readonly pose = { x: 0, y: 0, z: 0, tilt: 0, roll: 0, shown: 1 }

  constructor(private readonly opening: RoofOpening) {
    this.object.name = 'omega-roof'
    // Dark automotive glass, not the canopy's honeycomb (see omegaBody.ts).
    const pane = craftMaterial('trim', 0x030508, { roughness: 0.04, metalness: 0.16, opacity: 0.86, doubleSided: true }); pane.name = 'roof-glass'
    pane.depthWrite = false; pane.forceSinglePass = true; pane.userData.glass = true; pane.userData.leanFog = 'fx'
    const frame = pane
    const w = opening.halfWidth - 0.02, l = opening.halfLength - 0.02, rail = 0.04
    const panels: T.Group[] = []
    for (const [index, id] of ROOF_PANELS.entries()) {
      const group = new T.Group()
      group.name = `omega-roof:${id}`
      const b = new Batch()
      // A frame of four rails, and the pane inside it, a little lower than the frame's top.
      b.box(frame, [w, 0.035, rail], [0, 0, -l / 2 + rail / 2]); b.box(frame, [w, 0.035, rail], [0, 0, l / 2 - rail / 2])
      b.box(frame, [rail, 0.035, l - rail * 2], [-w / 2 + rail / 2, 0, 0]); b.box(frame, [rail, 0.035, l - rail * 2], [w / 2 - rail / 2, 0, 0])
      b.box(pane, [w - rail * 2, 0.012, l - rail * 2], [0, -0.004, 0])
      // A recessed latch at the outer edge, so each panel reads as a thing that comes off.
      b.box(frame, [0.09, 0.02, 0.03], [(index % 2 === 0 ? -1 : 1) * (w / 2 - rail - 0.06), 0.012, 0])
      if (index < 2) {
        // Keep the fallback's bar in the two synchronized pane draws.
        // A narrow centre seam keeps the fallback panel bounds independent.
        const halfBarWidth = 0.042, centreRelief = 0.0004
        const inset = opening.halfWidth * 0.5 - halfBarWidth * 0.5 - centreRelief
        b.box(frame, [halfBarWidth, 0.034, l], [index === 0 ? inset : -inset, 0, 0])
      }
      b.build(group, group.name)
      group.userData.panel = id
      this.object.add(group)
      panels.push(group)
    }
    this.panels = panels
    this.setRoofOpen(0)
  }

  /** 0 closed, 1 fully open. Anything between is the panels on their way. */
  setRoofOpen(open: number): void {
    this.amount = Math.max(0, Math.min(1, Number.isFinite(open) ? open : 0))
    const o = this.opening
    for (const [index, panel] of this.panels.entries()) {
      const pose = roofPanelPose(index, this.amount, o, this.pose)
      const homeX = (index % 2 === 0 ? -1 : 1) * o.halfWidth * 0.5, homeZ = (index < 2 ? -1 : 1) * o.halfLength * 0.5
      panel.position.set(o.centre[0] + homeX + pose.x, o.centre[1] + pose.y, o.centre[2] + homeZ + pose.z)
      panel.rotation.set(pose.tilt, 0, pose.roll)
      panel.visible = pose.shown > 0
    }
  }

  get open(): number { return this.amount }

  /**
   * Show every panel in its closed place, whatever the roof is set to, so a covered warm-up draws
   * (and so compiles) all of them. Returns a function that puts the roof back as it was.
   */
  exposeAllForWarm(): () => void {
    const was = this.amount
    this.setRoofOpen(0)
    for (const panel of this.panels) panel.visible = true
    return () => this.setRoofOpen(was)
  }

  dispose(): { geometries: number; materials: number } { return disposeCraft(this.object) }
}

/** Close trim has its own draw and follows the glass pivots. Distant panels
 * and side glass share the cached shell draw until the first movement. */
export function packedRoofMotion(root: T.Group, is6x6: boolean, panelHomes?: T.Vector3[]): (open: number) => void {
  // Capture before showroom discards the untextured UVs. A later truck can
  // mount the same packed geometry after its markers have been stripped.
  const apply = collectRoofMotion(root, is6x6, panelHomes)
  return open => {
    for (const change of apply) change(open)
  }
}

interface RoofVertex {
  index: number
  x: number
  y: number
  z: number
  ny: number
  nz: number
  foldedY: number
}

const roofBays = new WeakMap<T.BufferGeometry, RoofVertex[][]>()

function roofVertices(geometry: T.BufferGeometry): RoofVertex[][] {
  let bays = roofBays.get(geometry)
  if (bays) return bays
  bays = [[], [], []]
  const { uv, position, normal } = geometry.attributes
  if (uv && position && normal) for (let index = 0; index < uv.count; index++) {
    const marker = uv.getX(index)
    if (marker !== 2 && marker !== 3 && marker !== 4) continue
    bays[marker - 2].push({
      index, x: position.getX(index), y: position.getY(index), z: position.getZ(index),
      ny: normal.getY(index), nz: normal.getZ(index), foldedY: uv.getY(index),
    })
  }
  roofBays.set(geometry, bays)
  return bays
}

function collectRoofMotion(root: T.Group, is6x6: boolean, panelHomes?: T.Vector3[]) {
  const apply: ((open: number) => void)[] = []
  root.traverse(o => {
    if (!(o instanceof T.Mesh)) return
    const bays = roofVertices(o.geometry)
    if (bays.every(vertices => !vertices.length)) return
    const pivots = ROOF_BAY_Z.map((z, i) => panelHomes?.[i * 2] ?? { y: omegaRoofCrown(z, is6x6) - 0.016, z })
    let owned = !!panelHomes, previous = 0
    const pose = { dy: 0, dz: 0, tilt: 0 }
    apply.push(open => {
      if (open === previous) return
      previous = open
      if (!owned) {
        const source = o.geometry
        o.geometry = source.clone()
        releaseVehicleGeometry(source)
        owned = true
      }
      const { position, normal } = o.geometry.attributes
      if (bays[2].length) {
        const drop = omegaGlassPose(open).drop / DROP_GLASS
        for (const v of bays[2]) {
          const height = T.MathUtils.lerp(v.y, 0.453, drop)
          position.setXY(v.index, T.MathUtils.lerp(v.x, Math.sign(v.x) * glassX(0.453), drop), height)
        }
      }
      for (const [index, pivot] of pivots.entries()) {
        const fold = roofSealRetraction(open, index)
        omegaRoofPanelPose(index * 2, open, is6x6, pose)
        const c = Math.cos(pose.tilt), s = Math.sin(pose.tilt)
        for (const v of bays[index]) {
          // Nest the deep side section under the pane before it passes the
          // next pillar. The spine and distant covers only drop and slide.
          let height = v.y
          if (v.foldedY) {
            const tuck = 0.85 * fold
            position.setX(v.index, T.MathUtils.lerp(v.x, Math.sign(v.x) * 0.7, tuck))
            height = T.MathUtils.lerp(v.y, v.foldedY, tuck)
          }
          const y = height - pivot.y, z = v.z - pivot.z
          position.setY(v.index, open === 0 ? v.y : pivot.y + pose.dy + c * y - s * z)
          position.setZ(v.index, open === 0 ? v.z : pivot.z + pose.dz + s * y + c * z)
          normal.setY(v.index, open === 0 ? v.ny : c * v.ny - s * v.nz)
          normal.setZ(v.index, open === 0 ? v.nz : s * v.ny + c * v.nz)
        }
      }
      position.needsUpdate = true
      normal.needsUpdate = true
      if (panelHomes || o.geometry.boundingSphere === null) o.geometry.computeBoundingSphere()
    })
  })
  return apply
}
