/**
 * Force field shading shared by anything a vehicle projects: wings, canopies, shields.
 *
 * A field is light with no surface. This builds the parts every field has in common, as TSL
 * nodes a material adds to its own look:
 *
 * - `grazing`: off-angle opacity. A field seen face on is nearly clear and thickens toward
 *   edge on, as the canopy's rim does.
 * - `lattice`: the canopy's hexagonal lattice, projected on whichever axis the surface faces.
 * - `contact`: a glow where the field meets something solid (the ground, another vehicle, its
 *   own hull), from the depth the frame already holds. It costs one copy of the depth buffer
 *   per frame however many fields use it, and is left out below graphics tier 2.
 * - `absorb`: what the field does with a blow. `hit()` starts a flash at a point and a ring
 *   that runs out from it across the field; the lattice lights as the ring passes. Up to
 *   ABSORB_SLOTS at once, oldest replaced first.
 *
 * Everything is generated; there are no textures. See PATTERN.md rule 2.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, abs, cameraFar, cameraNear, clamp, dot, exp, float, fwidth, max, normalLocal, normalView, perspectiveDepthToViewZ,
  positionLocal, positionView, positionViewDirection, renderGroup, uniform, uniformArray,
} from 'three/tsl'
import { GatedViewportDepthTexture, midPassCopyNode } from '../../core/midPassCopy'
import type Node from 'three/src/nodes/core/Node.js'
import { hexCell } from './showroom'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, lo: number, invSpan: number): T.Node<'float'> => {
  const s = clamp((lo === 0 ? x : x.sub(lo)).mul(invSpan), 0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite = (x: N, hi: number, invSpan: number): T.Node<'float'> => {
  const s = clamp(float(hi).sub(x).mul(invSpan), 0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

/** Impacts a field shows at once. */
export const ABSORB_SLOTS = 4
/** How fast an absorbed blow's ring runs across the field (m/s), and how wide it is (m). */
const RING_SPEED = 7
const RING_WIDTH = .28
const INV_RING_WIDTH = 1 / RING_WIDTH
/** Beyond sqrt(12) * RING_WIDTH from the ring crest, ringArg > 12 (exp < 6.2e-6), so skip sqrt/exp. */
const MAX_RING_OFFSET = 0.98
/** Seconds for the ring and for the flash at the point of impact to fade to about a third. */
const RING_FADE = .45
const INV_RING_FADE = 1 / RING_FADE
const FLASH_FADE = .14
const INV_FLASH_FADE = 1 / FLASH_FADE
const MAX_FLASH_AGE = 12.0 * FLASH_FADE
/** Reach of that flash (m). */
const FLASH_REACH = 1.1
const INV_FLASH_REACH_SQ = 1 / (FLASH_REACH * FLASH_REACH)
/** Depth (m) behind the field over which the contact glow fades out. */
const CONTACT_DEPTH = .3

const clockStart = performance.now()
/** The fields' clock, in seconds. `hit()` stamps impacts with it and the shader reads it. */
export const fieldNow = (): number => (performance.now() - clockStart) * 0.001
let lastClockRenderId = -1
let lastClockValue = 0
const clock = uniform(0).setGroup(renderGroup).onRenderUpdate((frame) => {
  const rid = (frame as { renderId?: number } | undefined)?.renderId ?? -1
  if (rid >= 0 && rid === lastClockRenderId) return lastClockValue
  lastClockRenderId = rid
  return (lastClockValue = fieldNow())
})

export interface ForceFieldState {
  readonly impacts: readonly [T.Vector4, T.Vector4, T.Vector4, T.Vector4]
  readonly strengths: T.Vector4
  activeUntil: number
  next: number
}

const DEFAULT_FIELD_STATE: ForceFieldState = {
  impacts: [
    new T.Vector4(0, 0, 0, -1e3),
    new T.Vector4(0, 0, 0, -1e3),
    new T.Vector4(0, 0, 0, -1e3),
    new T.Vector4(0, 0, 0, -1e3),
  ],
  strengths: new T.Vector4(0, 0, 0, 0),
  activeUntil: -1e3,
  next: 0,
}

export function createForceFieldState(): ForceFieldState {
  return {
    impacts: [
      new T.Vector4(0, 0, 0, -1e3),
      new T.Vector4(0, 0, 0, -1e3),
      new T.Vector4(0, 0, 0, -1e3),
      new T.Vector4(0, 0, 0, -1e3),
    ],
    strengths: new T.Vector4(0, 0, 0, 0),
    activeUntil: -1e3,
    next: 0,
  }
}

export function hitForceFieldState(state: ForceFieldState, point: T.Vector3, strength: number): void {
  if (!Number.isFinite(point.x + point.y + point.z + strength) || strength <= 0) return
  const now = fieldNow()
  const s = Math.min(1.5, Math.max(0, strength))
  const idx = state.next
  state.impacts[idx].set(point.x, point.y, point.z, now)
  if (idx === 0) state.strengths.x = s
  else if (idx === 1) state.strengths.y = s
  else if (idx === 2) state.strengths.z = s
  else state.strengths.w = s
  if (s > 0.001) state.activeUntil = Math.max(state.activeUntil, now + 3.0)
  state.next = (idx + 1) & 3
}

export interface ForceFieldOptions {
  /** Size of one lattice cell in metres; omit for no lattice. */
  cell?: number
  /** Glow where the field meets solid things. Reads the frame's depth: tier 2 and up. */
  contact?: boolean
  /** Read per-vehicle impact state from `object.userData.forceFieldState` so all vehicles share one material. */
  perObject?: boolean
}

export interface ForceField {
  /** 0 face on to 1 edge on. */
  readonly grazing: Node<'float'>
  /** 0 to 1 on the lattice lines; 0 without a lattice. */
  readonly lattice: Node<'float'>
  /** 0 to 1, strongest where the field touches something solid; 0 without `contact`. */
  readonly contact: Node<'float'>
  /** Light from absorbed blows, 0 with none: about 1 on a fresh ring, more at the flash. */
  readonly absorb: Node<'float'>
  /**
   * The field takes a blow at `point` (in the frame of the mesh that wears the material),
   * `strength` about 0.2 for a knock to 1 for a hard hit.
   */
  hit(point: T.Vector3, strength: number): void
}

export function forceField(options: ForceFieldOptions = {}): ForceField {
  const grazing: N = float(1).sub(clamp(abs(dot(normalView, positionViewDirection)), 0, 1)).toVar()

  let lattice: N = float(0)
  if (options.cell) {
    const invCell = 1 / options.cell
    const maxFootprintSq = (0.7 * options.cell) * (0.7 * options.cell)
    const minFootprintSq = (0.3 * options.cell) * (0.3 * options.cell)
    // Fade the lines out before they are finer than a pixel, so the field does not shimmer.
    // Check squared footprint before sqrt/smoothstep so distant fields skip sqrt + triplanar hexCell,
    // nearby fields (fp <= 0.3*cell) skip sqrt + fade Hermite, and flat surfaces skip unused axes.
    const fw = fwidth(positionLocal)
    lattice = Fn(() => {
      const out = float(0).toVar()
      const fpSq = dot(fw, fw).toVar()
      If(fpSq.lessThan(maxFootprintSq), () => {
        const lf = float(1).toVar()
        If(fpSq.greaterThan(minFootprintSq), () => {
          lf.assign(invHermite(fpSq.sqrt().mul(invCell), 0.7, 2.5))
        })
        If(lf.greaterThan(0.001), () => {
          const n = abs(normalLocal).toVar(), n2 = n.mul(n).toVar(), w4 = n2.mul(n2).toVar(), w = w4.mul(float(1).div(max(w4.x.add(w4.y).add(w4.z), float(1e-5)))).toVar()
          const p = positionLocal.mul(invCell).toVar()
          const edge = float(0).toVar()
          If(w.x.greaterThan(0.001), () => { edge.addAssign(hexCell(p.zy).x.mul(w.x)) })
          If(w.y.greaterThan(0.001), () => { edge.addAssign(hexCell(p.xz).x.mul(w.y)) })
          If(w.z.greaterThan(0.001), () => { edge.addAssign(hexCell(p.xy).x.mul(w.z)) })
          // Inside hex cell interiors (edge >= 0.07, ~85% of wing/canopy area), line opacity is 0.
          If(edge.lessThan(0.07), () => {
            out.assign(invHermite(edge, 0.07, 1 / 0.07).mul(lf))
          })
        })
      })
      return out
    })().toVar()
  }

  let contact: N = float(0)
  if (options.contact) {
    // Distance along the view from this fragment to whatever solid lies behind it. The depth is
    // a copy taken in the middle of the scene pass: not made where that is not yet proven (phones,
    // tablets, Safari: core/midPassCopy.ts), and skipped via uniform branch there, in the same graph.
    const depthTex = new GatedViewportDepthTexture()
    contact = Fn(() => {
      const c = float(0).toVar()
      If(midPassCopyNode.greaterThan(0.5), () => {
        const behind = positionView.z.sub(perspectiveDepthToViewZ(depthTex, cameraNear, cameraFar)).toVar()
        // Skip both Hermite ramps and squaring on the 95%+ of field pixels away from solid intersections;
        // inside the band, [-0.05, 0] and [0, CONTACT_DEPTH] never overlap so branch at 0.
        If(behind.greaterThan(-0.05).and(behind.lessThan(CONTACT_DEPTH)), () => {
          If(behind.greaterThanEqual(0), () => {
            const near: N = invHermite(behind, CONTACT_DEPTH, 1 / CONTACT_DEPTH).toVar()
            c.assign(near.mul(near))
          }).Else(() => {
            c.assign(hermite(behind, -0.05, 20))
          })
        })
      })
      return c
    })().toVar()
  }

  // Each impact: xyz the point, w when it happened; strength alongside. Far past, so idle.
  const perObject = Boolean(options.perObject)
  const readState = (object: T.Object3D | null | undefined) =>
    (object?.userData?.forceFieldState as ForceFieldState | undefined) ?? DEFAULT_FIELD_STATE
  const impacts = perObject ? null : Array.from({ length: ABSORB_SLOTS }, () => new T.Vector4(0, 0, 0, -1e3))
  const strengths = perObject ? null : Array.from({ length: ABSORB_SLOTS }, () => 0)
  const impactNodes = perObject
    ? [0, 1, 2, 3].map(i => uniform(DEFAULT_FIELD_STATE.impacts[i]).onObjectUpdate(({ object }) => readState(object).impacts[i]))
    : uniformArray(impacts!)
  const strengthVecU = perObject
    ? uniform(DEFAULT_FIELD_STATE.strengths).onObjectUpdate(({ object }) => readState(object).strengths)
    : null
  const strengthNodes = perObject ? null : uniformArray(strengths!)
  const activeUntil = perObject
    ? uniform(-1e3).onObjectUpdate(({ object }) => readState(object).activeUntil)
    : uniform(-1e3)
  const strengthComps = ['x', 'y', 'z', 'w'] as const
  // Single uniform gate skips all 4 impact-slot reads and branches when the field is idle (99%+ of frames).
  const absorb: N = Fn(() => {
    const sum = float(0).toVar()
    If(clock.lessThan(activeUntil), () => {
      for (let i = 0; i < ABSORB_SLOTS; i++) {
        const strength: N = perObject ? (strengthVecU as N)[strengthComps[i]] : (strengthNodes as N).element(i)
        const impact: N = perObject ? (impactNodes as N[])[i] : (impactNodes as N).element(i)
        const age: N = clock.sub(impact.w).toVar()
        If(strength.greaterThan(0.001).and(age.greaterThanEqual(0)).and(age.lessThan(3.0)), () => {
          const dImpact: N = positionLocal.sub(impact.xyz)
          const reachSq: N = dot(dImpact, dImpact).toVar()
          const ringRadius: N = age.mul(RING_SPEED).toVar()
          const ringOuter: N = ringRadius.add(MAX_RING_OFFSET).toVar()
          const ringInner: N = ringRadius.sub(MAX_RING_OFFSET).toVar()
          // exp(-12) < 6.2e-6: skip sqrt/exp outside the ring outer sphere and inside the expanding ring hollow,
          // and evaluate flash from reachSq directly only within its 12-e-fold radius squared (14.52 m^2).
          const hitLight = float(0).toVar()
          const inRingBand: N = reachSq.lessThan(ringOuter.mul(ringOuter))
            .and(ringInner.lessThanEqual(0).or(reachSq.greaterThan(ringInner.mul(ringInner))))
          If(inRingBand, () => {
            const dr: N = reachSq.sqrt().sub(ringRadius).mul(INV_RING_WIDTH).toVar()
            const ringArg: N = dr.mul(dr).add(age.mul(INV_RING_FADE)).toVar()
            If(ringArg.lessThan(12.0), () => { hitLight.addAssign(exp(ringArg.negate())) })
          })
          If(age.lessThan(MAX_FLASH_AGE).and(reachSq.lessThan(14.52)), () => {
            const flashArg: N = reachSq.mul(INV_FLASH_REACH_SQ).add(age.mul(INV_FLASH_FADE)).toVar()
            If(flashArg.lessThan(12.0), () => { hitLight.addAssign(exp(flashArg.negate()).mul(1.8)) })
          })
          sum.addAssign(hitLight.mul(strength))
        })
      }
    })
    return sum
  })().toVar()

  let next = 0
  return {
    grazing, lattice, contact, absorb,
    hit(point, strength) {
      if (perObject || !Number.isFinite(point.x + point.y + point.z + strength) || strength <= 0) return
      const now = fieldNow()
      const s = Math.min(1.5, Math.max(0, strength))
      impacts![next].set(point.x, point.y, point.z, now)
      strengths![next] = s
      if (s > 0.001) activeUntil.value = Math.max(activeUntil.value, now + 3.0)
      next = (next + 1) & 3
    },
  }
}
