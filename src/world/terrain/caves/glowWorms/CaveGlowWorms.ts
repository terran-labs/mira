/**
 * Cave glow worms (#1003): the colonies on the damp roofs of a world's caves.
 *
 * The owner, 24 December 2026: "Our caves should contain glow worms, but the glow worm should
 * look photorealistic. It looks like you removed them after I complained about the previous ones,
 * but the issue was their implementation, not their existence." His complaint about the previous
 * ones (#817, 23 December 2026): "Real and breathtaking, or nothing."
 *
 * plan.ts says where they live, material.ts how they are drawn. This system owns the meshes:
 *
 *  - Two materials for the world, built with it and warmed under the entry cover through one
 *    instance meshes of the same layout, so the first colony to appear compiles nothing.
 *  - A cavern's colony is planned a couple of milliseconds a frame while the player is still a
 *    long way off, and its buffers are made when the plan is done. At most COLONY_CAP are kept.
 *    One the player starts beside is planned under the entry cover. One that is finished with the
 *    player already near comes up over RISE_SECONDS: a roof of lights never switches on.
 *  - Cost is set by the level through three registry rows (core/quality.ts): the share of the
 *    lights drawn, whether silk is drawn, whether reflections are. Never by the level's number.
 *    A phone draws a thinner sky with less silk; it is never without glow worms.
 *  - Every mesh is transparent and above the water, and says so to the water's draw order.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../../shared/params'
import { wrapDelta } from '../../../../../shared/wrap'
import { retire } from '../../../../core/retire'
import type { System } from '../../../../core/Game'
import { headlightCones } from '../../../../vehicles/effects/cones'
import { headlightBrightness, headlightsEnabled } from '../../../../vehicles/effects/headlights'
import { markStaticCurveTree } from '../../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../../water/acrossSurface'
import type { GroundTiles } from '../../groundTiles'
import { cavernStands } from '../cavernStands'
import type { HeightSampler } from '../../sampler'
import { smoothstep } from '../../noise'
import { SPRING_MIRRORS, springSurfaces } from '../springBed'
import type { HangingRoot } from '../formations/types'
import { type CavernPlacement, centreline, chamberCentreS, floorAt, hasChamber, toWorld, tunnelEndS } from '../cavernShape'
import {
  GLOW_WORM_LOOK, GLOW_WORM_REACH, KIND_LIGHT, KIND_MIRROR, KIND_POOL, KIND_SILK,
  applyGlowWormLook, createGlowWormMaterial, createGlowWormWashMaterial, glowWormQuad, glowWormUniforms,
} from './material'
import { type GlowWormColony, NO_WATER, cavernHostsGlowWorms, planGlowWormSteps } from './plan'

const P = { group: 'Caves', scope: 'client' } as const
/** Whether caves hold glow worms. The same default on beta and production. */
export const caveGlowWorms = defineParam({ ...P, id: 'caves.glowWorms', label: 'Cave glow worms', default: true })
export const caveGlowWormBrightness = defineParam({
  ...P, id: 'caves.glowWormBrightness', label: 'Cave glow worms: brightness', default: 1, min: 0, max: 3, step: 0.05,
})
/** Set by the level (core/quality.ts): share of a colony's lights drawn, share of their silk, reflections. */
export const glowWormShare = defineParam({
  ...P, id: 'gfx.glowWormShare', label: 'Cave glow worms: share of lights drawn', default: 1, min: 0.05, max: 1, step: 0.05,
})
export const glowWormSilk = defineParam({
  ...P, id: 'gfx.glowWormSilk', label: 'Cave glow worms: share of silk drawn', default: 1, min: 0, max: 1, step: 0.05,
})
export const glowWormMirror = defineParam({
  ...P, id: 'gfx.glowWormMirror', label: 'Cave glow worms: reflections in water', default: 1, min: 0, max: 1, step: 1,
})

/** Colonies kept built at once. */
export const COLONY_CAP = 3
/** A cavern's colony is planned once the camera is within this of its edge (m). */
const PLAN_AHEAD = GLOW_WORM_REACH + 60
/** With COLONY_CAP built, another is planned only if it is this much nearer than the farthest of them (m), which it replaces. */
const CLEARLY_NEARER = 20
/** A cavern whose edge is within this of the player at the start is planned before play (m). */
const START_NEAR = 60
/** Milliseconds a frame spent planning, in play and under the entry cover. */
const PLAN_BUDGET_MS = 2
const PLAN_COVERED_MS = 8
/** Seconds a colony takes to come up when it is finished in sight of the player. */
const RISE_SECONDS = 2.5
/** Seconds for a colony to go dim under a disturbance, and to come back. */
const DIM_SECONDS = 3.5
const RETURN_SECONDS = 45
/**
 * The speeds at which an engine starts to trouble a colony and troubles it fully (m/s). A vehicle
 * feeling its way through a cave does not: the roof over a careful driver stays lit.
 */
const NOISE_FROM = 9
const NOISE_FULL = 24
/** How far a lamp's beam alone troubles the lights it falls on, 0..1. */
const LAMP_TROUBLE = 0.6

interface Colony {
  cavern: CavernPlacement
  group: THREE.Group
  lights: THREE.Mesh
  washes: THREE.Mesh | null
  silk: THREE.Mesh | null
  mirrors: THREE.Mesh | null
  count: number
  silkCount: number
  /** Reflections drawn, and the number of lights that was worked out for. */
  mirrorCount: number
  mirrorsFor: number
  plan: GlowWormColony
  /** 0 when it appears, 1 once it is whole (see RISE_SECONDS). */
  rise: number
}

function instanced(material: THREE.Material, name: string, n: number, fill: (i: number, pos: Float32Array, nrm: Float32Array, dat: Float32Array) => void): THREE.Mesh {
  const quad = glowWormQuad()
  const g = new THREE.InstancedBufferGeometry()
  g.name = name
  g.setAttribute('position', new THREE.BufferAttribute(quad.position, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(quad.uv, 2))
  g.setIndex(new THREE.BufferAttribute(quad.index, 1))
  const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), dat = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) fill(i, pos, nrm, dat)
  g.setAttribute('gwPos', new THREE.InstancedBufferAttribute(pos, 3))
  g.setAttribute('gwNrm', new THREE.InstancedBufferAttribute(nrm, 3))
  g.setAttribute('gwData', new THREE.InstancedBufferAttribute(dat, 4))
  g.instanceCount = n
  const mesh = new THREE.Mesh(g, material)
  mesh.name = name
  mesh.castShadow = false
  mesh.receiveShadow = false
  // Its quads are placed in the vertex stage, some of them on the water far from the roof.
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  return mesh
}

/** The rock a colony lights, as a mesh of its own over the drawn rock. */
function litRock(material: THREE.Material, name: string, lit: GlowWormColony['lit']): THREE.Mesh {
  const g = new THREE.BufferGeometry()
  g.name = name
  g.setAttribute('position', new THREE.BufferAttribute(lit.positions, 3))
  g.setAttribute('gwGlow', new THREE.BufferAttribute(lit.glow, 1))
  g.setIndex(new THREE.BufferAttribute(lit.indices, 1))
  const mesh = new THREE.Mesh(g, material)
  mesh.name = name
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  return mesh
}

export class CaveGlowWorms implements System {
  private readonly group = new THREE.Group()
  private material: THREE.MeshBasicNodeMaterial | null = null
  private washMaterial: THREE.MeshBasicNodeMaterial | null = null
  private warm: THREE.Mesh[] = []
  private hosts: CavernPlacement[] = []
  private readonly colonies = new Map<CavernPlacement, Colony>()
  private readonly empty = new Set<CavernPlacement>()
  private planning: { cavern: CavernPlacement; steps: Generator<undefined, GlowWormColony | null, unknown> } | null = null
  private level = 0
  private readonly spot = new THREE.Vector3(NaN, NaN, NaN)
  private readonly ahead = new THREE.Vector3()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    /** Resting water level at a world point, or -Infinity. */
    private readonly waterAt: (x: number, z: number) => number = () => -Infinity,
    /** The camera's exposure now. */
    private readonly exposureNow: () => number = () => 1,
    /** The player's own vehicle: where it is, and its speed (m/s). Null where there is none. */
    private readonly vehicle: () => { x: number; z: number; speed: number } | null = () => null,
    private readonly hangingRoots: (c: CavernPlacement) => readonly HangingRoot[] | undefined = () => [],
  ) {
    this.group.name = 'cave-glow-worms'
    this.group.matrixAutoUpdate = false
    scene.add(this.group)
    this.rebuild()
  }

  /** Colonies built now, for diagnostics, tools and tests. `rock` is the triangles of rock lit by them, `rise` how far each has come up. */
  get built(): readonly { cavern: CavernPlacement; lights: number; drawn: number; silk: number; mirrors: number; rock: number; rise: number }[] {
    return [...this.colonies.values()].map(c => ({
      cavern: c.cavern, lights: c.count, rise: c.rise,
      drawn: (c.lights.geometry as THREE.InstancedBufferGeometry).instanceCount,
      silk: c.silk && c.silk.visible ? (c.silk.geometry as THREE.InstancedBufferGeometry).instanceCount : 0,
      mirrors: c.mirrors && c.mirrors.visible ? (c.mirrors.geometry as THREE.InstancedBufferGeometry).instanceCount : 0,
      rock: c.washes ? c.washes.geometry.index!.count / 3 : 0,
    }))
  }

  /**
   * For capture tools: where each built colony's lights are in the world. The middle of the
   * lights drawn at this level, the densest knot of those with silk, and the water under them.
   */
  survey(): { cavern: CavernPlacement; site: number; lights: number; middle: [number, number, number]; knot: [number, number, number]; water: number | null }[] {
    return [...this.colonies.values()].map(c => {
      const p = c.plan.positions, d = c.plan.data
      const n = Math.max(1, Math.min(c.count, (c.lights.geometry as THREE.InstancedBufferGeometry).instanceCount))
      const threaded = c.silk?.visible ? Math.max(1, Math.min(n, (c.silk.geometry as THREE.InstancedBufferGeometry).instanceCount)) : n
      const ox = c.group.position.x, oz = c.group.position.z
      let mx = 0, my = 0, mz = 0, water: number | null = null
      for (let i = 0; i < n; i++) {
        mx += p[i * 3]; my += p[i * 3 + 1]; mz += p[i * 3 + 2]
        if (d[i * 4 + 3] > NO_WATER / 2) water = d[i * 4 + 3]
      }
      // The densest knot: the light with the most neighbours within a metre, from a sample.
      let best = 0, bestN = -1
      for (let i = 0; i < threaded; i += Math.max(1, Math.floor(threaded / 160))) {
        let near = 0
        for (let j = 0; j < threaded; j++) {
          const dx = p[i * 3] - p[j * 3], dy = p[i * 3 + 1] - p[j * 3 + 1], dz = p[i * 3 + 2] - p[j * 3 + 2]
          if (dx * dx + dy * dy + dz * dz < 1) near++
        }
        if (near > bestN) { bestN = near; best = i }
      }
      return {
        cavern: c.cavern, site: this.hosts.indexOf(c.cavern), lights: c.count, water,
        middle: [ox + mx / n, my / n, oz + mz / n],
        knot: [ox + p[best * 3], p[best * 3 + 1], oz + p[best * 3 + 2]],
      }
    })
  }

  /**
   * For capture tools: every cavern that can hold a colony, with places to stand taken from the
   * cave's own shape. Each place is a point on the floor of the passage's centreline.
   */
  sites(): { index: number; mid: number[]; back: number[]; door: number[]; mouth: number[]; park: number[]; dir: number[]; height: number; water: number | null; world: number }[] {
    const w = { x: 0, z: 0 }
    return this.hosts.map((c, index) => {
      const chamber = hasChamber(c)
      const deep = c.through && c.exitPortal !== undefined ? (c.portal + c.exitPortal) / 2 : chamber ? chamberCentreS(c) : tunnelEndS(c) - 3
      const at = (sv: number): number[] => { toWorld(c, sv, centreline(c, sv), w); return [w.x, floorAt(c, sv), w.z] }
      const mid = at(deep)
      const level = this.waterAt(mid[0], mid[2])
      return {
        index, mid, dir: [c.dirX, c.dirZ],
        back: at(Math.max(c.portal + 9, deep - (chamber ? c.chamberLong : 6) - 4)),
        door: at(c.portal + 3), mouth: at(c.portal - 5), park: at(c.portal - 18),
        height: chamber ? c.chamberHeight : c.tunnelHeight,
        water: Number.isFinite(level) && level > mid[1] + 0.05 ? level : null,
        world: this.sampler.data.size,
      }
    })
  }

  /** Caverns of this world that can hold a colony. */
  get hostCount(): number { return this.hosts.length }

  /** `changed`: where a reshape moved the ground (null: another world). A colony over ground that did not move stays lit (#542). */
  rebuild(changed: GroundTiles | null = null): void {
    const data = this.sampler.data
    const hosts = (data.caverns ?? []).filter(c => cavernHostsGlowWorms(data, c))
    // The world made again has its caverns made again too: what stands is known by its new one from here on.
    const now = new Map<CavernPlacement, CavernPlacement>()
    if (changed) for (const c of hosts) {
      const was = this.hosts.find(h => h.centreX === c.centreX && h.centreZ === c.centreZ)
      if (was && cavernStands(was, c, data, changed)) now.set(was, c)
    }
    const standing = [...this.colonies.values()], dark = [...this.empty], planning = this.planning
    this.colonies.clear()
    this.empty.clear()
    for (const colony of standing) {
      const cavern = now.get(colony.cavern)
      if (!cavern) { this.drop(colony); continue }
      colony.cavern = cavern
      this.colonies.set(cavern, colony)
    }
    for (const c of dark) { const cavern = now.get(c); if (cavern) this.empty.add(cavern) }
    const planned = planning && now.get(planning.cavern)
    this.planning = planning && planned ? { cavern: planned, steps: planning.steps } : null
    this.hosts = hosts
    // The material exists from the world's first moment on any world that can use it, so the
    // covered warm-up compiles it; a world with no host builds nothing at all.
    if (this.hosts.length && !this.material) {
      this.material = createGlowWormMaterial()
      this.washMaterial = createGlowWormWashMaterial()
    }
  }

  private clear(): void {
    this.planning = null
    for (const colony of this.colonies.values()) this.drop(colony)
    this.colonies.clear()
    this.empty.clear()
    this.hosts = []
  }

  private drop(colony: Colony): void {
    for (const mesh of [colony.lights, colony.washes, colony.silk, colony.mirrors]) {
      if (!mesh) continue
      unregisterAcrossWater(mesh)
      mesh.geometry.dispose()
    }
    this.group.remove(colony.group)
    retire(colony.group)
  }

  /** One instance meshes with the colonies' exact layout, for the covered warm-up. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.material || !this.washMaterial) return
    if (!this.warm.length) {
      const light = instanced(this.material, 'cave-glow-worm-warm', 1, (_i, _p, nrm) => { nrm[1] = -1 })
      const rock = litRock(this.washMaterial, 'cave-glow-worm-wash-warm', { positions: new Float32Array(9), glow: new Float32Array(3), indices: new Uint32Array([0, 1, 2]) })
      for (const mesh of [light, rock]) {
        mesh.visible = false
        this.warm.push(mesh)
      }
    }
    for (const mesh of this.warm) {
      if (mesh.parent !== this.group) this.group.add(mesh)
      yield mesh
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  /** Metres from a point to a cavern's edge, over the ground, the short way round the world. */
  private edgeFrom(x: number, z: number, c: CavernPlacement): number {
    const size = this.sampler.data.size
    const dx = size > 0 ? wrapDelta(x, c.centreX, size) : c.centreX - x
    const dz = size > 0 ? wrapDelta(z, c.centreZ, size) : c.centreZ - z
    return Math.hypot(dx, dz) - c.clearRadius
  }

  /** A player who starts in or beside a cave finds its colony there, whole: it is planned under the entry cover. */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    const at = this.vehicle() ?? this.camera?.position
    if (!caveGlowWorms.value || !this.material || !at || !Number.isFinite(at.x + at.z)) return
    let near: CavernPlacement | null = null, nearD = START_NEAR
    for (const c of this.hosts) {
      const d = this.edgeFrom(at.x, at.z, c)
      if (d < nearD) { near = c; nearD = d }
    }
    if (!near || this.colonies.has(near) || this.empty.has(near)) return
    // Never wait for another system inside the covered loop. The next update can retry.
    if (this.planning?.cavern !== near) this.startPlan(near, false)
    // A world rebuilt meanwhile drops the plan, and this with it.
    while (this.planning?.cavern === near) {
      this.stepPlan(PLAN_COVERED_MS)
      await yieldFrame('Lighting caverns')
    }
    const colony = this.colonies.get(near)
    if (colony) this.raise(colony, 1)
  }

  update(dt = 0): void {
    const cam = this.camera?.position
    this.group.visible = Boolean(caveGlowWorms.value && this.material && this.hosts.length)
    if (!caveGlowWorms.value || !this.material || !this.hosts.length || !cam || !Number.isFinite(cam.x + cam.y + cam.z)) return
    const step = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0
    applyGlowWormLook(caveGlowWormBrightness.value)
    glowWormUniforms.exposure.value = 1 / Math.max(0.02, this.exposureNow())

    const size = this.sampler.data.size
    let nearest: CavernPlacement | null = null, nearestD = Infinity, farthestD = -Infinity
    for (const c of this.hosts) {
      const dx = size > 0 ? wrapDelta(cam.x, c.centreX, size) : c.centreX - cam.x
      const dz = size > 0 ? wrapDelta(cam.z, c.centreZ, size) : c.centreZ - cam.z
      const d = Math.hypot(dx, dz) - c.clearRadius
      const colony = this.colonies.get(c)
      if (colony) {
        const show = d < GLOW_WORM_REACH
        colony.group.visible = show
        farthestD = Math.max(farthestD, d)
        if (colony.rise < 1) this.raise(colony, show ? colony.rise + step / RISE_SECONDS : 1)
        if (show) {
          const x = cam.x + dx, z = cam.z + dz
          if (colony.group.position.x !== x || colony.group.position.z !== z) {
            colony.group.position.set(x, 0, z)
            colony.group.updateMatrix()
            colony.group.updateMatrixWorld(true)
          }
          if (colony.plan.waitingForRoots && !this.planning) this.startPlan(c, false)
          this.applyLevel(colony)
        }
      } else if (d < PLAN_AHEAD && d < nearestD && !this.empty.has(c)) {
        nearest = c
        nearestD = d
      }
    }
    // Past the cap a colony is only ever swapped for one clearly nearer. Without that, four caves
    // close together would push each other out and be planned again for ever.
    if (nearest && !this.planning && (this.colonies.size < COLONY_CAP || nearestD < farthestD - CLEARLY_NEARER)) {
      this.startPlan(nearest, nearestD < GLOW_WORM_REACH)
    }
    this.stepPlan(PLAN_BUDGET_MS)
    this.disturb(step, cam)
  }

  /** Bring a colony up to a share of its light, all of its meshes together. */
  private raise(colony: Colony, rise: number): void {
    colony.rise = Math.min(1, rise)
    for (const mesh of [colony.lights, colony.washes, colony.silk, colony.mirrors]) {
      if (mesh) mesh.userData.glowWormRise = colony.rise * colony.rise * (3 - 2 * colony.rise)
    }
  }

  private readonly mirrorView = new THREE.Matrix4()
  private readonly mirrorHit = new THREE.Vector3()

  // The narrow pool sees a different part of the roof at each bend.
  // Spend the quad budget on rays that hit visible water. The phone's
  // roof density already limits the direct lights, so don't thin twice.
  private reflectSpring(colony: Colony, geometry: THREE.InstancedBufferGeometry): number {
    const { cavern, plan, group } = colony
    const pool = cavern.mineralPool, depth = springSurfaces.get(cavern)?.depth, eye = this.camera
    if (!eye || !pool || !depth || !plan.springLights || !glowWormMirror.value) return 0
    const above = eye.position.y - pool.surface
    if (above <= 0.05) return 0
    const ex = eye.position.x - group.position.x, ez = eye.position.z - group.position.z
    const view = this.mirrorView.multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse)
    const pos = geometry.getAttribute('gwPos'), normal = geometry.getAttribute('gwNrm'), data = geometry.getAttribute('gwData')
    let count = 0
    for (const i of plan.springLights) {
      const x = plan.positions[3*i], y = plan.positions[3*i+1], z = plan.positions[3*i+2]
      const t = above / (above + y - pool.surface)
      const hx = ex + (x - ex) * t, hz = ez + (z - ez) * t
      const hit = this.mirrorHit.set(hx + group.position.x, pool.surface, hz + group.position.z).applyMatrix4(view)
      if (Math.abs(hit.x) > 1.04 || Math.abs(hit.y) > 1.04 || Math.abs(hit.z) > 1) continue
      const edge = smoothstep(0, 0.05, depth(hx, hz))
      if (!edge) continue
      const dx = hx + cavern.centreX - pool.fallX, dz = hz + cavern.centreZ - pool.fallZ
      // The normal slot holds ripple amplitude instead of the sea cave lip.
      pos.setXYZ(count, x, y, z)
      normal.setXYZ(count, 0.001 + 0.004 / (1 + 0.25 * (dx*dx + dz*dz)), 0, 0)
      data.setXYZW(count, plan.data[4*i], plan.data[4*i+1] * edge, KIND_POOL, pool.surface)
      if (++count === SPRING_MIRRORS) break
    }
    if (count) pos.needsUpdate = normal.needsUpdate = data.needsUpdate = true
    return count
  }

  /** The level's rows, applied to a colony: counts and visibility only, nothing is rebuilt. */
  private applyLevel(colony: Colony): void {
    const share = Math.min(1, Math.max(0.05, Number(glowWormShare.value)))
    const drawn = Math.max(1, Math.round(colony.count * share))
    const lights = colony.lights.geometry as THREE.InstancedBufferGeometry
    if (lights.instanceCount !== drawn) lights.instanceCount = drawn
    // Silk and sea reflections are of the lights that are drawn, and of no others.
    if (colony.silk) {
      const silkShare = Math.min(1, Math.max(0, Number(glowWormSilk.value)))
      colony.silk.visible = silkShare > 0
      const silk = colony.silk.geometry as THREE.InstancedBufferGeometry
      const threads = Math.max(1, Math.min(drawn, Math.round(colony.silkCount * silkShare)))
      if (silk.instanceCount !== threads) silk.instanceCount = threads
    }
    if (colony.mirrors) {
      const mirrors = colony.mirrors.geometry as THREE.InstancedBufferGeometry
      if (colony.plan.springLights) {
        colony.mirrorCount = this.reflectSpring(colony, mirrors)
        mirrors.instanceCount = colony.mirrorCount
      } else if (colony.mirrorsFor !== drawn) {
        const over = colony.plan.overWater
        let n = 0
        while (n < over.length && over[n] < drawn) n++
        colony.mirrorsFor = drawn
        colony.mirrorCount = n
        mirrors.instanceCount = Math.max(1, n)
      }
      colony.mirrors.visible = Number(glowWormMirror.value) > 0.5 && colony.mirrorCount > 0
    }
  }

  private startPlan(cavern: CavernPlacement, inReach: boolean): void {
    const roots = this.hangingRoots(cavern)
    if (!roots && !inReach) return
    const previous = this.colonies.get(cavern)
    if (previous && !roots?.length) {
      previous.plan.waitingForRoots = false
      return
    }
    this.planning = { cavern, steps: planGlowWormSteps(this.sampler.data, cavern, GLOW_WORM_LOOK, this.waterAt, roots ?? null) }
  }

  private stepPlan(budgetMs: number): void {
    const job = this.planning
    if (!job) return
    const until = performance.now() + budgetMs
    for (;;) {
      const step = job.steps.next()
      if (step.done) {
        this.planning = null
        // Keep a provisional colony lit until the replacement is complete.
        const previous = this.colonies.get(job.cavern)
        if (previous) {
          this.drop(previous)
          this.colonies.delete(job.cavern)
        }
        if (step.value) this.attach(job.cavern, step.value, previous?.rise ?? 0)
        else this.empty.add(job.cavern)
        return
      }
      if (performance.now() >= until) return
    }
  }

  private attach(cavern: CavernPlacement, plan: GlowWormColony, rise: number): void {
    const material = this.material!
    const group = new THREE.Group()
    group.name = 'cave-glow-worm-colony'
    group.matrixAutoUpdate = false
    const copy = (kind: number, aux: (i: number) => number) => (to: number, pos: Float32Array, nrm: Float32Array, dat: Float32Array, from = to): void => {
      pos.set(plan.positions.subarray(from * 3, from * 3 + 3), to * 3)
      nrm.set(plan.normals.subarray(from * 3, from * 3 + 3), to * 3)
      dat[to * 4] = plan.data[from * 4]
      dat[to * 4 + 1] = plan.data[from * 4 + 1]
      dat[to * 4 + 2] = kind
      dat[to * 4 + 3] = aux(from)
    }
    const lights = instanced(material, 'cave-glow-worm-lights', plan.count, copy(KIND_LIGHT, () => 0))
    const washes = plan.lit.indices.length > 0 ? litRock(this.washMaterial!, 'cave-glow-worm-wash', plan.lit) : null
    // Silk for a share of the lights: the shuffle already made any prefix an even sample.
    const silkCount = Math.round(plan.count * GLOW_WORM_LOOK.silkShare)
    const silkCopy = copy(KIND_SILK, i => plan.data[i * 4 + 2])
    const silk = silkCount > 0 ? instanced(material, 'cave-glow-worm-silk', silkCount, silkCopy) : null
    const mirrorCopy = copy(KIND_MIRROR, i => plan.data[i * 4 + 3])
    const mirrors = plan.springLights?.length
      ? instanced(material, 'cave-glow-worm-mirrors', SPRING_MIRRORS, () => {})
      : plan.overWater.length > 0
        ? instanced(material, 'cave-glow-worm-mirrors', plan.overWater.length, (i, pos, nrm, dat) => {
          mirrorCopy(i, pos, nrm, dat, plan.overWater[i])
          // A reflection has no use for the rock's normal; it carries the lip it is seen under.
          nrm.set(plan.lips.subarray(i * 3, i * 3 + 3), i * 3)
        })
        : null
    // The wash lies on the rock and is drawn first; the lights and their silk over it.
    if (washes) washes.renderOrder = 1
    lights.renderOrder = 2
    if (silk) silk.renderOrder = 2
    if (mirrors) {
      mirrors.renderOrder = 2
      if (plan.springLights) mirrors.visible = false
    }
    for (const mesh of [washes, lights, silk, mirrors]) {
      if (!mesh) continue
      group.add(mesh)
      registerAcrossWater(mesh, 'above')
    }
    group.position.set(cavern.centreX, 0, cavern.centreZ)
    group.updateMatrix()
    this.group.add(group)
    group.updateMatrixWorld(true)
    markStaticCurveTree(this.group)
    const colony: Colony = { cavern, group, lights, washes, silk, mirrors, count: plan.count, silkCount, mirrorCount: plan.overWater.length, mirrorsFor: -1, plan, rise: 0 }
    this.raise(colony, rise)
    this.colonies.set(cavern, colony)
    const at = this.camera?.position
    if (this.colonies.size > COLONY_CAP && at) {
      let farthest = colony, farthestD = -Infinity
      for (const c of this.colonies.values()) {
        const d = this.edgeFrom(at.x, at.z, c.cavern)
        if (d > farthestD) { farthest = c; farthestD = d }
      }
      this.drop(farthest)
      this.colonies.delete(farthest.cavern)
    }
  }

  /**
   * Light and noise near a colony dim it; quiet and dark bring it back. The camera rides with the
   * vehicle, so its place is where the disturbance is. The noise is the vehicle's own speed: the
   * camera swings round it far faster than it drives, and looking up at the roof makes no sound.
   */
  private disturb(step: number, cam: THREE.Vector3): void {
    const speed = this.vehicle()?.speed ?? 0
    // Deep in a cave the lamps are on at any hour (art guide, #715), unless the player has none.
    // Below a phone's Cinematic they are beams with no spot lights (headlights.ts), and still lamps.
    const lamps = (headlightsEnabled.value || headlightCones.value > 0) && headlightBrightness.value > 0 ? 1 : 0
    const noise = Number.isFinite(speed) ? Math.min(1, Math.max(0, (speed - NOISE_FROM) / (NOISE_FULL - NOISE_FROM))) : 0
    const rate = noise > this.level ? 1 / DIM_SECONDS : 1 / RETURN_SECONDS
    this.level += (noise - this.level) * Math.min(1, step * rate * 3)
    // Where it is follows the camera at once while it grows, and lags as it fades, so the roof
    // behind a passing vehicle stays dim a while.
    if (!Number.isFinite(this.spot.x) || noise >= this.level) this.spot.copy(cam)
    else this.spot.lerp(cam, Math.min(1, step * 0.5))
    glowWormUniforms.disturb.value.set(this.spot.x, this.spot.y, this.spot.z, this.level)
    // The beam turns with the view over the ground, and the roof answers it slowly: a quick look
    // round does not put a colony out.
    const beam = glowWormUniforms.beam.value
    this.camera!.getWorldDirection(this.ahead)
    const flat = Math.hypot(this.ahead.x, this.ahead.z)
    if (flat > 0.05) {
      const k = Math.min(1, step * 0.4)
      const bx = beam.x + (this.ahead.x / flat - beam.x) * k, bz = beam.y + (this.ahead.z / flat - beam.y) * k
      const bl = Math.hypot(bx, bz) || 1
      beam.x = bx / bl
      beam.y = bz / bl
    }
    beam.z += (lamps * LAMP_TROUBLE - beam.z) * Math.min(1, step / DIM_SECONDS * 3)
    glowWormUniforms.extra.value.w = lamps
  }

  dispose(): void {
    this.clear()
    for (const mesh of this.warm) { mesh.geometry.dispose(); retire(mesh) }
    this.warm = []
    this.material?.dispose()
    this.washMaterial?.dispose()
    this.material = null
    this.washMaterial = null
    this.scene.remove(this.group)
  }
}
