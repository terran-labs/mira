/**
 * Tropic lagoon cast (issue #863): the reef schools, drawn.
 *
 * Every fish of a species at one detail level is one instanced draw. A fish is a plain mesh
 * over instanced geometry, as the mantas and the crabs are, and the shader builds its world
 * position itself from the untransformed vertex and the fish's own place, heading and size
 * (the crab's notes in `terrain/SpaceCrabs.ts` say why an InstancedMesh is the wrong tool).
 *
 * One material serves every species and level: the geometries share a layout, so the whole
 * cast of schools is a single render pipeline, built while the meshes sit empty in the scene
 * under the loading cover.
 *
 * Reef fish share a close budget across species. Silver fish and fry keep their school
 * distance. The body's swimming bend is baked per vertex from the
 * modeller's nose-to-tail coordinate, so the shader needs no species constants.
 *
 * The fish are opaque: they write depth and need no place in the water's draw order.
 */
import * as THREE from 'three/webgpu'
import { Fn, attribute, cameraViewMatrix, cross, float, normalize, sin, uniform, vec3, vec4 } from 'three/tsl'
import { lampsAsPainted } from '../../../vehicles/effects/lampDarkGround'
import { scenery } from '../worldFauna/sculpt'
import type { SchoolPlan } from '../swim/plan'
import { newSwimPose, partAround, schoolCentreAt, schoolFishPose, type SwimBody } from '../swim/pose'

/** A species' three geometries (near, middle, far) and its length in metres. */
export interface ReefFishModel {
  levels: readonly [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry]
  length: number
}

/** Share of a fish's length its tail swings to each side. */
const TAIL_SWING = 0.11
/** Metres of water a fish keeps between itself and a hull it parts round. */
const HULL_MARGIN = 1.6
const TAU = Math.PI * 2

/** A school material's own light: set `glow.value` each frame (0 is none). */
export interface SchoolGlow { glow: { value: number } }

/**
 * The one material every school is drawn with. Given a `name`, it is a second material whose
 * fish give off their own colour as light, each twinkling on its tail's beat (the Mire's fry).
 */
export function createReefFishMaterial(mobile: boolean, name?: string): THREE.MeshStandardNodeMaterial & Partial<SchoolGlow> {
  const mat: THREE.MeshStandardNodeMaterial & Partial<SchoolGlow> = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 })
  mat.name = name ?? 'reef-schools'
  const at = attribute('fishAt', 'vec4') // (x, y, z, size)
  const pose = attribute('fishPose', 'vec4') // (heading x, heading z, climb, tail phase in turns)
  const local = attribute('position', 'vec3')
  const bend = attribute('fishBend', 'float') // metres of swing at this vertex, 0 at the nose
  const uv = attribute('uv', 'vec2')
  const u = uv.x
  const turn = attribute('fishTurn', 'float')
  const along = float(.5).sub(u)

  // The fish's own frame: forward along its track, right level, up square to both.
  const forward = normalize(vec3(pose.x, pose.z, pose.y))
  const right = normalize(vec3(pose.y.negate(), 0, pose.x))
  const up = cross(right, forward)
  mat.positionNode = Fn(() => {
    // A wave runs from the shoulders to the tail: each point swings a little after the one ahead.
    const swing = sin(pose.w.mul(TAU).sub(u.mul(4.2))).mul(bend)
    // The centre stays on its track. The nose and tail bend into the
    // same arc, with the tail beat carried on top of that bend.
    const wave = local.z.add(swing)
    const lz = mat.userData.reefTurn
      ? wave.add(turn.mul(local.x).mul(along)).add(local.z.mul(uv.y).mul(.27).mul(sin(pose.w.mul(TAU))))
      : wave
    const p = forward.mul(local.x).add(up.mul(local.y)).add(right.mul(lz))
    return at.xyz.add(p.mul(at.w))
  })()
  // The normal turned into the same frame, handed to the lighting in view space.
  const n = attribute('normal', 'vec3')
  const worldNormal = Fn(() => {
    // The slope of the arc is twice the signed distance along the fish.
    const nx = mat.userData.reefTurn ? n.x.sub(turn.mul(2).mul(along).mul(n.z)) : n.x
    return forward.mul(nx).add(up.mul(n.y)).add(right.mul(n.z))
  })().toVarying('vReefFishNormal')
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(worldNormal, float(0))).xyz)
  if (name) {
    const glow = uniform(0)
    mat.glow = glow
    const twinkle = sin(pose.w.mul(TAU)).mul(0.3).add(0.7)
    mat.emissiveNode = attribute('color', 'vec3').mul(glow).mul(twinkle)
  }
  return lampsAsPainted(scenery(mat, mobile)) // fish, not ground: as dark as they are painted
}

interface Level {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial>
  at: THREE.InstancedBufferAttribute
  pose: THREE.InstancedBufferAttribute
  turn?: THREE.InstancedBufferAttribute
  count: number
}

const REEF_BUDGET = 40_000, CLOSE_FISH = 16, KEEP = .72
interface ReefSlot {
  levels: Level[]
  triangles: number[]
  index: number
  distance: number
  detail: number
}

function levelMesh(source: THREE.BufferGeometry, length: number, capacity: number, material: THREE.MeshStandardNodeMaterial, name: string): Level {
  const g = new THREE.InstancedBufferGeometry()
  g.setIndex(source.getIndex())
  for (const key of ['position', 'normal', 'color', 'uv']) g.setAttribute(key, source.getAttribute(key))
  // The swing grows with the square of the way down the body: a stiff head, a loose tail.
  const uv = source.getAttribute('uv')
  const swing = new Float32Array(uv.count)
  for (let i = 0; i < uv.count; i++) { const u = uv.getX(i); swing[i] = TAIL_SWING * length * u * u }
  g.setAttribute('fishBend', new THREE.BufferAttribute(swing, 1))
  const at = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.StreamDrawUsage)
  const pose = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.StreamDrawUsage)
  g.setAttribute('fishAt', at)
  g.setAttribute('fishPose', pose)
  // Set before the shared material is compiled under cover. The silver
  // schools and fry keep their original instance buffers and shader.
  const turn = source.userData.reefTurn
    ? new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.StreamDrawUsage)
    : undefined
  if (turn) {
    material.userData.reefTurn = true
    g.setAttribute('fishTurn', turn)
  }
  g.instanceCount = 0
  const mesh = new THREE.Mesh(g, material)
  mesh.name = name
  // Its vertices are placed by the shader: the mesh's own bounds say nothing about where it is.
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  return { mesh, at, pose, turn, count: 0 }
}

export interface ReefSchoolView {
  /** Camera position. */
  x: number; y: number; z: number
  /** Side of the wrapping world. */
  size: number
  /** fauna.range: scales every drawing distance; nothing is drawn at 0. */
  reach: number
}

/** Draws every school of every species from their plans and the room clock. */
export class ReefSchools {
  readonly meshes: THREE.Mesh[] = []
  /** Fish drawn in the last update, for the record. */
  drawn = 0
  private readonly levels: Level[][] = []
  /**
   * One empty, named object at the middle of every school (`Silver school 0`), kept there each
   * update, with `userData.centre` the same live point: a species is one draw for all its schools,
   * so without these there is nothing by a school's name for a camera or a mark to follow.
   */
  private readonly marks: THREE.Object3D[][] = []
  private readonly pose = newSwimPose()
  private readonly centre = { x: 0, z: 0 }
  private readonly spot = { x: 0, y: 0, z: 0 }
  private readonly slots: ReefSlot[][][] = []
  private readonly visible: ReefSlot[] = []
  private readonly ranked: ReefSlot[] = []
  private readonly lastEye = new THREE.Vector3()
  private lastPick = -Infinity
  private lastReach = 0

  constructor(
    private readonly parent: THREE.Object3D,
    private readonly plans: readonly SchoolPlan[],
    models: readonly ReefFishModel[],
    readonly material: THREE.MeshStandardNodeMaterial,
    /** What each species' schools are called, one per plan: school `i` is `<name> <i>`. */
    names: readonly string[] = [],
  ) {
    plans.forEach((plan, s) => {
      const capacity = Math.max(1, plan.schools.reduce((n, school) => n + school.fish.length, 0))
      const model = models[s]
      const levels = model.levels.map((g, l) => levelMesh(g, model.length, capacity, material, `Reef school ${s} level ${l}`))
      this.levels.push(levels)
      if (levels[0].turn) {
        const triangles = model.levels.map(g => g.index!.count / 3)
        this.slots[s] = plan.schools.map(school => school.fish.map(() =>
          ({ levels, triangles, index: 0, distance: 0, detail: 2 })))
      }
      for (const level of levels) { parent.add(level.mesh); this.meshes.push(level.mesh) }
      this.marks.push(plan.schools.map((_, i) => {
        const mark = new THREE.Object3D()
        mark.name = `${names[s] ?? `Reef school ${s} shoal`} ${i}`
        mark.userData.centre = mark.position
        parent.add(mark)
        return mark
      }))
    })
  }

  /**
   * Place every fish for room time `t`. `near` and `far` are the distances a school changes
   * level at and is dropped beyond; `bodies` are the hulls and divers the fish part round.
   */
  update(t: number, view: ReefSchoolView, bodies: readonly SwimBody[], near = 22, mid = 55, far = 130): void {
    this.drawn = 0
    let count = 0, changed = false
    for (let s = 0; s < this.plans.length; s++) {
      const plan = this.plans[s], levels = this.levels[s]
      for (const level of levels) level.count = 0
      for (let i = 0; i < plan.schools.length; i++) {
        const school = plan.schools[i]
        schoolCentreAt(school, t, this.centre)
        // The school's image nearest the camera, across the world's seam.
        const ox = Math.round((view.x - this.centre.x) / view.size) * view.size
        const oz = Math.round((view.z - this.centre.z) / view.size) * view.size
        const dx = this.centre.x + ox - view.x, dy = school.y - view.y, dz = this.centre.z + oz - view.z
        const d2 = dx * dx + dy * dy + dz * dz
        // Placed even when out of range or not drawn, so anything that follows it can find it.
        this.marks[s][i].position.set(this.centre.x + ox, school.y, this.centre.z + oz)
        if (!(view.reach > 0) || d2 > (far * view.reach) ** 2) continue
        // Stage the reef in its far buffers. The split below reads them in
        // order, so compaction never writes over a fish waiting to be read.
        const slots = this.slots[s]?.[i]
        const level = levels[slots || d2 > (mid * view.reach) ** 2 ? 2 : d2 > (near * view.reach) ** 2 ? 1 : 0]
        const parting = d2 < (mid * view.reach) ** 2 && bodies.length > 0
        for (let f = 0; f < school.fish.length; f++) {
          const fish = school.fish[f], pose = schoolFishPose(school, plan.sea, f, t, this.pose)
          this.spot.x = pose.x + ox; this.spot.y = pose.y; this.spot.z = pose.z + oz
          if (parting) {
            partAround(this.spot, bodies, HULL_MARGIN)
            // Parting never lifts a fish out of the water or pushes it into the bed.
            const top = plan.sea - 0.3, floor = Math.min(top, school.floor + 0.3)
            if (this.spot.y > top) this.spot.y = top
            else if (this.spot.y < floor) this.spot.y = floor
          }
          if (slots) {
            const slot = slots[f]
            slot.index = level.count
            if (this.visible[count] !== slot) changed = true
            this.visible[count++] = slot
          }
          const k = level.count++ * 4
          if (level.turn) level.turn.setX(k / 4, Math.max(-.52, Math.min(.52, 5 * pose.roll)))
          const at = level.at.array as Float32Array, ps = level.pose.array as Float32Array
          at[k] = this.spot.x; at[k + 1] = this.spot.y; at[k + 2] = this.spot.z; at[k + 3] = fish.scale
          ps[k] = pose.hx; ps[k + 1] = pose.hz; ps[k + 2] = Math.tan(pose.pitch)
          // Tail beat: quicker in a faster school, each on its own phase. Not by the fish's own speed: on a clock that counts from 1970 any change of rate throws the beat anywhere.
          const beat = fish.phase + t * (2.2 + 1.6 * Math.min(1.5, school.speed))
          ps[k + 3] = beat - Math.floor(beat)
        }
      }
    }
    if (this.slots.length) {
      changed ||= count !== this.visible.length
      this.visible.length = count
      if (changed || Math.abs(t-this.lastPick) >= .08 || this.lastReach !== view.reach || this.lastEye.distanceToSquared(view) > 4) {
        this.pickDetail(view, mid)
        this.lastPick = t
        this.lastReach = view.reach
        this.lastEye.set(view.x,view.y,view.z)
      }
      for (const levels of this.levels) levels[2].count = 0
      for (const slot of this.visible) {
        const from = slot.levels[2], to = slot.levels[slot.detail]
        const i = to.count++
        if (from === to && i === slot.index) continue
        to.at.copyAt(i,from.at,slot.index)
        to.pose.copyAt(i,from.pose,slot.index)
        to.turn!.copyAt(i,from.turn!,slot.index)
      }
    }
    for (const levels of this.levels) {
      for (const level of levels) {
        const g = level.mesh.geometry
        if (level.count === 0 && g.instanceCount === 0) continue
        g.instanceCount = level.count
        this.drawn += level.count
        if (!level.count) continue
        for (const a of [level.at, level.pose]) { a.clearUpdateRanges(); a.addUpdateRange(0, level.count * 4); a.needsUpdate = true }
        if (level.turn) {
          level.turn.clearUpdateRanges()
          level.turn.addUpdateRange(0, level.count)
          level.turn.needsUpdate = true
        }
      }
    }
  }

  private pickDetail(view: ReefSchoolView, mid: number) {
    // Reserve a distant body for every fish before spending on detail.
    // A swimmer keeps its place until a newcomer is clearly closer, as
    // in the dolphin pod. At rest the interval around 8 m is 7.4 to 8.7 m.
    let left = REEF_BUDGET
    this.ranked.length = 0
    for (const slot of this.visible) {
      const p = slot.levels[2].at, i = slot.index
      const d2 = (p.getX(i)-view.x)**2 + (p.getY(i)-view.y)**2 + (p.getZ(i)-view.z)**2
      left -= slot.triangles[2]
      slot.distance = slot.detail === 0 ? KEEP*d2 : d2
      slot.detail = 2
      if (d2 <= (mid*view.reach)**2) this.ranked.push(slot)
    }
    this.ranked.sort((a,b) => a.distance-b.distance)
    const close = 8**2 * Math.sqrt(KEEP) * Math.min(1,view.reach)**2
    for (let i=0;i<this.ranked.length;i++) {
      const slot = this.ranked[i]
      const detail = i<CLOSE_FISH && slot.distance<close ? 0 : 1
      const cost = slot.triangles[detail]-slot.triangles[2]
      if (cost>left) break
      slot.detail = detail
      left -= cost
    }
  }

  /** Triangles in one fish at each level, per species, for the record and the budget test. */
  triangles(): number[][] {
    return this.levels.map(levels => levels.map(l => (l.mesh.geometry.getIndex()?.count ?? 0) / 3))
  }

  dispose(): void {
    for (const levels of this.levels) for (const level of levels) {
      this.parent.remove(level.mesh)
      // The vertex data belongs to the model; only this draw's own buffers are freed with it.
      level.mesh.geometry.dispose()
    }
    for (const marks of this.marks) for (const mark of marks) this.parent.remove(mark)
    this.marks.length = 0
    this.meshes.length = 0
  }
}
