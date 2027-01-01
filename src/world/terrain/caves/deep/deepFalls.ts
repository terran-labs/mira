/**
 * The water that falls in a great cave (#1999). It comes out of a low slot in the wall (`THROAT`, cut by deepRock.ts), runs over the
 * slot's bed and leaves its edge in a few strands, each with a speed of its own, so they part on the way down. One broad sheet of
 * forty metres stood in the hall like a cloth. The sheet and the mist at its foot are the rivers' own.
 */
import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { worldGravity } from '../../../../../shared/params'
import { qualityLevel } from '../../../../core/quality'
import { applyCurve } from '../../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import { buildFallSheet, createFallMaterial } from '../../../water/falls'
import { type Fall, WaterfallMist } from '../../../water/mist'
import { waterRiverMaxSpeed } from '../../../water/params'
import { type CavernPlacement, toWorld } from '../cavernShape'
import type { DeepFall, DeepPlan } from './deepPlan'
import { THROAT, deepCavity } from './deepRock'

/** A strand of a fall: where its middle lies across the fall and how wide it is, as shares of the fall's width, and how far short of the foot it comes down, metres. */
const STRANDS: readonly (readonly [number, number, number])[] = [[-0.06, 0.62, 0], [0.37, 0.24, 1.3], [-0.43, 0.15, 0.7]]
/** Steps of the water on the slot's bed, from its back to the edge, and how much of its width it has at the back, where the slot is narrower. */
const BED_STEPS = 5, NARROWS = 0.6

/** Where the slot's bed ends over the hall, metres behind the fall's foot, `a` metres along it. */
export function edgeAt(plan: DeepPlan, seed: number, f: DeepFall, a: number): number {
  for (let b = 1; b < THROAT.deep; b += 0.25) if (deepCavity(plan, seed, f.s + a * f.dirS + b * f.dirT, f.t + a * f.dirT - b * f.dirS, f.lip - THROAT.bed - 0.3) > 0) return b
  return THROAT.deep - 1
}

/** The strands of a fall in metres from the cave's middle, one after the other in one mesh, and the fall as the mist sees it. */
export function fallMesh(c: CavernPlacement, f: DeepFall): { geometry: THREE.BufferGeometry; fall: Fall } | null {
  const at = { x: 0, z: 0 }, parts: THREE.BufferGeometry[] = []
  const place = (a: number, b: number, y: number) => { toWorld(c, f.s + a * f.dirS + b * f.dirT, f.t + a * f.dirT - b * f.dirS, at); return { x: at.x - c.centreX, y, z: at.z - c.centreZ } }
  const middle = edgeAt(c.deep!, c.seed, f, 0)
  for (const [across, wide, short] of STRANDS) {
    const a = across * f.width, width = wide * f.width, edge = edgeAt(c.deep!, c.seed, f, a), lip = place(a, edge, f.lip), foot = place(a, short, f.foot)
    const sheet = buildFallSheet({ heightAt: () => f.foot - 1 }, lip, foot, width, worldGravity.value, waterRiverMaxSpeed.value, true)
    if (!sheet) continue
    parts.push(upstream(sheet, lip, place(NARROWS * a, THROAT.deep - 0.5, f.lip), THROAT.deep - 0.5 - edge))
    sheet.dispose()
  }
  if (!parts.length) return null
  const geometry = mergeGeometries(parts)
  for (const p of parts) p.dispose()
  geometry.name = 'great-fall'
  geometry.computeVertexNormals()
  const lip = place(0, middle, f.lip), foot = place(0, 0, f.foot), run = Math.max(0.01, Math.hypot(foot.x - lip.x, foot.z - lip.z))
  return { geometry, fall: { x: foot.x + c.centreX, y: f.foot, z: foot.z + c.centreZ, height: f.lip - f.foot, width: f.width, run, dirX: (foot.x - lip.x) / run, dirZ: (foot.z - lip.z) / run } }
}

/** The sheet with the water before it: a level strip from `from` to its edge. Its flow goes on through the edge without a seam. */
function upstream(sheet: THREE.BufferGeometry, lip: THREE.Vector3Like, from: THREE.Vector3Like, length: number): THREE.BufferGeometry {
  const P = sheet.getAttribute('position'), launch = sheet.getAttribute('fallBallistics').getX(0), more = BED_STEPS * 2, out = new THREE.BufferGeometry()
  for (const name of ['position', 'flight', 'uv', 'fallBallistics']) {
    const was = sheet.getAttribute(name), size = was.itemSize, all = new Float32Array((was.count + more) * size)
    all.set(was.array as Float32Array, more * size)
    for (let k = 0; k < BED_STEPS; k++) for (const side of [0, 1]) {
      const v = 2 * k + side, back = 1 - k / BED_STEPS
      for (let j = 0; j < size; j++) all[v * size + j] = was.getComponent(side, j)
      if (name === 'position') {
        all[v * size] += (from.x - lip.x + (NARROWS - 1) * (all[v * size] - lip.x)) * back
        all[v * size + 2] += (from.z - lip.z + (NARROWS - 1) * (all[v * size + 2] - lip.z)) * back
        all[v * size + 1] = P.getY(0) + 0.1 * back
      }
      if (name === 'uv') all[v * size + 1] = -length * back / launch
    }
    out.setAttribute(name, new THREE.BufferAttribute(all, size))
  }
  const index: number[] = []
  for (let a = 0; a + 2 < P.count + more; a += 2) index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
  out.setIndex(index)
  return out
}

/** How far the falling water of a great cave is heard, metres: from the ledge of the first look, over a hundred metres away, it is a third of its full sound. `UNDER`: how deep under the land a listener hears all of it. */
const HEARD = 180, UNDER = 6

/**
 * How near water falling in a great cave is, 0 to 1, for the sound of it. It is heard along the gallery before it is seen, over its
 * whole height, and not on the hill above: rock lies between. `land` is the height of the ground over the listener.
 */
export function fallNearness(caves: readonly CavernPlacement[], p: THREE.Vector3Like, size: number, land: number): number {
  const under = Math.min(1, (land - p.y) / UNDER)
  if (!(under > 0)) return 0
  let best = HEARD * HEARD
  for (const c of caves) for (const f of c.deep?.falls ?? []) {
    if (f.liquid !== 'water') continue
    toWorld(c, f.s, f.t, heard)
    const dx = p.x - heard.x, dz = p.z - heard.z, x = dx - size * Math.round(dx / size), z = dz - size * Math.round(dz / size)
    const y = p.y - Math.max(f.foot, Math.min(f.lip, p.y))
    best = Math.min(best, x * x + y * y + z * z)
  }
  return under * (1 - Math.sqrt(best) / HEARD)
}
const heard = { x: 0, z: 0 }

/** The fall of a world's great cave. Its meshes and shaders are kept when the cave is built again. */
export class DeepFalls {
  private readonly sheet = new THREE.Mesh(new THREE.BufferGeometry(), createFallMaterial())
  private readonly mist: WaterfallMist
  private shown = false

  constructor(private readonly parent: THREE.Object3D) {
    this.mist = new WaterfallMist(parent)
    // Set before the first draw: put in later, it would build the shader anew in view.
    applyCurve(this.sheet.material)
    this.sheet.name = 'great-fall'
    this.sheet.visible = false
    registerAcrossWater(this.sheet, 'above')
  }

  /** Make the water of `c`. What has to be prepared before it is seen comes back. */
  set(c: CavernPlacement, size: number): THREE.Mesh[] {
    const made = (c.deep?.falls ?? []).filter(f => f.liquid === 'water').map(f => fallMesh(c, f)).filter(m => m !== null)
    if (!made.length) return []
    this.sheet.geometry.dispose()
    this.sheet.geometry = made.length > 1 ? mergeGeometries(made.map(m => m.geometry)) : made[0].geometry
    if (this.sheet.parent !== this.parent) this.parent.add(this.sheet)
    this.mist.set(made.map(m => m.fall), size, qualityLevel.value, worldGravity.value)
    const spray = this.mist.coveredMesh
    if (spray) spray.visible = false
    return spray ? [this.sheet, spray] : [this.sheet]
  }

  /** At the cave's image, and only while its rock is drawn. */
  place(shown: boolean, x: number, z: number): void {
    this.shown = shown
    this.sheet.visible = shown
    if (!shown) { if (this.mist.coveredMesh) this.mist.coveredMesh.visible = false; return }
    this.sheet.position.set(x, 0, z)
  }

  update(dt: number, eye: THREE.Vector3Like): void { if (this.shown) this.mist.update(dt, eye.x, eye.z, eye.y) }

  clear(): void { this.place(false, 0, 0); this.sheet.removeFromParent() }

  dispose(): void {
    this.clear()
    this.mist.dispose()
    unregisterAcrossWater(this.sheet)
    this.sheet.geometry.dispose()
    this.sheet.material.dispose()
  }
}
