/** Water in the great cave (#1999). A single crest follows the uneven sill. The two
 * sides spread towards deeper water as the current breaks into spray. */
import * as THREE from 'three/webgpu'
import { attribute, float, mix, smoothstep, time, uv, vec3 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { worldGravity } from '../../../../../shared/params'
import { qualityLevel } from '../../../../core/quality'
import { fastNoise3 } from '../../../../core/shaderF16'
import { applyCurve } from '../../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import { ballisticSheetHeight } from '../../../water/falls'
import { type Fall, WaterfallMist } from '../../../water/mist'
import { type CavernPlacement, toWorld } from '../cavernShape'
import type { DeepFall, DeepPlan } from './deepPlan'
import { THROAT, deepCavity } from './deepRock'

const ACROSS = 16, BED_STEPS = 5, AIR_STEPS = 32

/** Where the slot's bed ends over the hall, metres behind the fall's foot, `a` metres along it. */
export function edgeAt(plan: DeepPlan, seed: number, f: DeepFall, a: number): number {
  for (let b = 1; b < THROAT.deep; b += 0.25) if (deepCavity(plan, seed, f.s + a * f.dirS + b * f.dirT, f.t + a * f.dirT - b * f.dirS, f.lip - THROAT.bed - 0.3) > 0) return b
  return THROAT.deep - 1
}

/** Rows in flight time give the crest the most detail. The bed shares its last
 * row with the drop, including the clock used to carry foam over the edge. */
export function fallMesh(c: CavernPlacement, f: DeepFall): { geometry: THREE.BufferGeometry; fall: Fall } | null {
  const drop = f.lip - f.foot, gravity = worldGravity.value
  if (!c.deep || f.liquid !== 'water' || !(drop > 0 && gravity > 0 && f.width > 0)) return null
  const duration = Math.sqrt(2 * drop / gravity), stride = ACROSS + 1
  const count = stride * (BED_STEPS + AIR_STEPS + 1)
  const positions = new Float32Array(3 * count), uvs = new Float32Array(2 * count), flight = new Float32Array(count)
  const indices = new Uint16Array(6 * ACROSS * (BED_STEPS + AIR_STEPS))
  const at = { x: 0, z: 0 }
  let run = 0, index = 0
  for (let i = 0; i <= ACROSS; i++) {
    const u = i / ACROSS, side = 2 * u - 1, lip = side * f.width * 0.41
    const edge = edgeAt(c.deep, c.seed, f, lip)
    if (i === ACROSS / 2) run = edge
    // The pool curves back towards the hall on both sides. Throw the wings
    // further out so that the spray still falls inside its shore.
    const push = f.width * (0.31 * side * side + 0.035 * Math.sin(13 * side))
    const speed = (edge + push) / duration
    for (let j = -BED_STEPS; j <= AIR_STEPS; j++) {
      const v = (j + BED_STEPS) * stride + i
      const back = Math.max(0, -j / BED_STEPS), t = Math.max(0, j / AIR_STEPS)
      const upstream = (THROAT.deep - 0.5 - edge) * back
      const a = lip * (1 - 0.34 * back + 0.69 * t * t)
      const b = edge + upstream - (edge + push) * t
      toWorld(c, f.s + a * f.dirS + b * f.dirT, f.t + a * f.dirT - b * f.dirS, at)
      positions[3 * v] = at.x - c.centreX
      positions[3 * v + 1] = ballisticSheetHeight(f.lip, gravity, t * duration) + 0.1 * back
      positions[3 * v + 2] = at.z - c.centreZ
      uvs[2 * v] = u
      uvs[2 * v + 1] = t * duration - upstream / speed
      flight[v] = t
      if (i < ACROSS && j < AIR_STEPS) {
        indices[index++] = v
        indices[index++] = v + stride
        indices[index++] = v + 1
        indices[index++] = v + 1
        indices[index++] = v + stride
        indices[index++] = v + stride + 1
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = 'great-fall'
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('flight', new THREE.BufferAttribute(flight, 1))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  toWorld(c, f.s, f.t, at)
  const dirX = -f.dirT * c.dirX - f.dirS * c.dirZ, dirZ = -f.dirT * c.dirZ + f.dirS * c.dirX
  return { geometry, fall: { ...at, y: f.foot, height: drop, width: f.width, run, dirX, dirZ } }
}

/** A river fades to zero where its upstream ribbon overlaps the fall. Here
 * the bed and drop are one surface, so only the outer banks fade at the lip. */
function caveWaterMaterial(): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true })
  m.userData.leanFog = 'fx'
  const t = attribute<'float'>('flight', 'float').toVarying('vFlight')
  const air = smoothstep(0.05, 0.94, t).toVar()
  const age = uv().y.sub(time)
  const drift = fastNoise3(vec3(uv().x.mul(5), age.mul(2.4), time.mul(0.38))).toVar()
  const u = uv().x.add(drift.mul(air).mul(0.09)).toVar()
  const fold = fastNoise3(vec3(u.mul(14), age.mul(3.2), time.mul(0.58))).toVar()
  const spray = fastNoise3(vec3(u.mul(43), age.mul(13), time.mul(1.25))).toVar()
  const crest = float(1).sub(smoothstep(0.01, 0.35, uv().y.abs())).toVar()
  const bubbles = fold.add(spray.mul(0.58)).add(drift.mul(0.38)).toVar()
  const foam = smoothstep(-0.22, 0.67, bubbles.add(air.mul(0.32)).add(crest.mul(0.25))).toVar()
  const bank = u.min(float(1).sub(u)).add(spray.mul(air).mul(0.065))
  const rim = smoothstep(0.006, 0.125, bank).mul(smoothstep(0, 0.055, uv().x.min(float(1).sub(uv().x))))
  const lace = smoothstep(-0.56, 0.2, bubbles.add(bank.mul(0.55)))
  m.opacityNode = rim.mul(mix(float(0.88), lace, air)).mul(foam.mul(0.38).add(0.61))
  m.colorNode = mix(vec3(0.11, 0.46, 0.55), vec3(0.63, 0.94, 0.97), foam)
  m.roughnessNode = mix(float(0.32), float(0.81), foam)
  return m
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
  private readonly sheet = new THREE.Mesh(new THREE.BufferGeometry(), caveWaterMaterial())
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
