/**
 * Large land plants bent on their springs, for their materials' vertex stages (issue 710, slice 3).
 *
 * A plant on the jointed spring (plantChain.ts, SpringFlora) has a body only near a vehicle, and is
 * bent only while something pushes it, so a handful are bent at any moment across every land
 * material. Each bent plant publishes one slot: its lean, its neck, its root and a key (its mesh's
 * patch number and its instance). A material whose mesh carries a patch number looks its instances
 * up here and bends them on the curve the colliders follow; an instance with no slot is drawn
 * exactly as placed.
 *
 * Uniforms only, by design: the reef found (slice 1 review) that a further read of the instance
 * matrix in a crowded material set up vertex inputs of its own and drew black and white blocks.
 * Here the root comes from the CPU in the slot, so nothing reads the instance matrix, and no vertex
 * input is added to any material. A plant past the sixteenth bent at the same moment is drawn
 * upright while its colliders bend.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, cos, float, instanceIndex, max, modelPosition, positionGeometry, positionLocal, positionPrevious, renderGroup, sin, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { curveOntoSpring } from './mushroomBendNode'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const LAND_CHAIN_SLOTS = 16
/** (lean x, lean z, neck metres, key); key -1 when free. */
const leans = Array.from({ length: LAND_CHAIN_SLOTS }, () => new THREE.Vector4(0, 0, 0, -1))
/** (root x, y, z in world metres, neck of the unit shape). */
const roots = Array.from({ length: LAND_CHAIN_SLOTS }, () => new THREE.Vector4(0, 0, 0, 1))
// Only the fern material needs these. The tips follow the stalk with a
// short delay, estimated from its angular velocity in the fixed step.
const rates = Array.from({ length: LAND_CHAIN_SLOTS }, () => new THREE.Vector2())
const ratesU = (uniformArray(rates, 'vec2') as N).setGroup(renderGroup)
const slotOf = new Map<number, number>()
const leansU = (uniformArray(leans, 'vec4') as N).setGroup(renderGroup)
const rootsU = (uniformArray(roots, 'vec4') as N).setGroup(renderGroup)
let nextPatch = 0

/** A number for one mesh's instances in the slots. Up to 4096 instances a mesh. */
export function landChainPatch(): number {
  return nextPatch++
}

/** The key of instance `slot` of the mesh numbered `patch`. */
export const landChainKey = (patch: number, slot: number): number => patch * 4096 + slot

/**
 * Publish a plant's lean (radians) for its key, with its neck in metres and as drawn unscaled, and
 * its root in world metres; or free its slot when it stands upright.
 */
export function setLandChainLean(key: number, x: number, z: number, neck: number, unitNeck: number, root: { x: number; y: number; z: number },
  rate?: { vx: number; vz: number }): void {
  let slot = slotOf.get(key)
  if (!(x * x + z * z > 1e-10) || !Number.isFinite(x + z + neck + unitNeck + root.x + root.y + root.z)) {
    if (slot !== undefined) { leans[slot].set(0, 0, 0, -1); slotOf.delete(key) }
    return
  }
  if (slot === undefined) {
    slot = leans.findIndex(v => v.w < 0)
    if (slot < 0) return
    slotOf.set(key, slot)
  }
  leans[slot].set(x, z, neck, key)
  if (rate) rates[slot].set(rate.vx, rate.vz)
  else rates[slot].set(0, 0)
  roots[slot].set(root.x, root.y, root.z, Math.max(1e-3, unitNeck))
}

// All three growers publish the same root-relative bend, including across the seam.
export function showStemBend(patch: number, slot: number, tilt: THREE.Quaternion, neck: number, scale: number,
  root: { x: number; y: number; z: number }, motion?: { vx: number; vz: number }) {
  const sinHalf = Math.hypot(tilt.x, tilt.z)
  if (sinHalf <= 1e-5 || neck <= 0) return
  const k = 2 * Math.atan2(sinHalf, tilt.w) / sinHalf
  setLandChainLean(landChainKey(patch, slot), -tilt.z * k, tilt.x * k, neck * scale, neck, root, motion)
}

/** Free every slot whose key belongs to `patch` (a mesh rebuilt or removed). */
export function clearLandChainPatch(patch: number): void {
  for (const [key, slot] of slotOf) {
    if (Math.floor(key / 4096) === patch) { leans[slot].set(0, 0, 0, -1); slotOf.delete(key) }
  }
}

/** For tests: the lean published for a key, or undefined. */
export function landChainLeanOf(key: number): THREE.Vector4 | undefined {
  const slot = slotOf.get(key)
  return slot === undefined ? undefined : leans[slot]
}

/**
 * The bent position of a vertex of a material whose meshes carry `userData.chainPatch`: as placed,
 * unless its instance has a slot, when it is swung onto the spring's curve (curveOntoSpring). Set
 * `material.stationaryPositionHistory` to `stationaryHistory(material)` alongside, so an upright
 * plant keeps its temporal history and only a bending one rejects it.
 */
export function landChainPosition(frond?: N, placed: N = positionLocal, localY: N = positionGeometry.y): N {
  const patch = (uniform(-1) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.chainPatch as number | undefined) ?? -1)
  return Fn((_: unknown[], builder: N) => {
    const p = placed.toVar()
    If(patch.greaterThanEqual(0), () => {
      const key = patch.mul(4096).add(float(instanceIndex)).toVar()
      const found = vec4(0, 0, 0, -1).toVar(), root = vec4(0, 0, 0, 1).toVar()
      const rate = frond ? vec3(0, 0, 0).toVar() : undefined
      Loop(LAND_CHAIN_SLOTS, ({ i }: { i: N }) => {
        const lean = leansU.element(i)
        If(lean.w.equal(key), () => {
          found.assign(lean)
          root.assign(rootsU.element(i))
          if (rate) {
            const speed = ratesU.element(i)
            rate.assign(vec3(speed.x, 0, speed.y))
          }
        })
      })
      If(found.z.greaterThan(0), () => {
        const angle = found.xy.length().toVar()
        const dir = found.xy.div(max(angle, 1e-6)).toVar()
        // The neck's tip direction at the instance's height scale (neck metres over the unit neck).
        const column = vec3(dir.x.mul(sin(angle)), cos(angle), dir.y.mul(sin(angle))).mul(found.z.div(root.w))
        curveOntoSpring(p, localY.div(root.w).clamp(0, 1), root.w, true, { column, root: root.xyz.sub(modelPosition), tilted: false })
        if (rate) {
          // Leave the attachment still. Tips trail by about 60 ms.
          p.subAssign(rate.mul(frond).mul(found.z).mul(.06))
        }
      })
    })
    // The motion vectors see the plant where it is drawn now, as the reef's and mushrooms' do.
    if (builder.needsPreviousData()) positionPrevious.addAssign(p.sub(positionLocal))
    return p
  })()
}

/** Every vertex is placed by `landChainPosition`: its history holds while it does not move (fx/post/CurvedVelocity.ts). */
export const stationaryHistory = (): N => float(1).greaterThan(0)
