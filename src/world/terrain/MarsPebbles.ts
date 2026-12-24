/**
 * Mars pebbles and cobbles round the camera (issue 486, Phase 2; preview `terrain.marsPebbles`).
 *
 * Where the stones lie is `marsPebbleLayout.ts`; their shapes are `marsPebbleShapes.ts`. This file
 * streams the cells round the camera and draws them:
 *  - Two draws in all: a near shape (80 triangles) for cells within NEAR metres and a far one (20)
 *    out to the reach. Both blend four shape targets per stone, so one geometry draws every form.
 *  - Cells are planted on a time budget (PLANT_BUDGET_MS a frame) ahead of need, a ring wider than
 *    the reach, so a stone is ready before it can be seen; the whole set within reach is planted at
 *    once behind the covered entry. Planted cells are kept until the camera is well away.
 *  - When the camera's cell changes, the stones of the cells within reach are copied, nearest first
 *    and up to the level's budget, into fixed instance buffers allocated once for the largest
 *    budget, and only the written part is uploaded (StreamDrawUsage, as the ground cover does).
 *  - Every stone shrinks to nothing over the outer fifth of the reach and grows in over 0.45 s when
 *    its cell is first shown, so nothing pops at the edge or when a late cell arrives.
 *  - Seated on the ground the terrain draws: the layout sets each base into `heightAt`, which the
 *    clipmap matches within a centimetre out to the reach, and the vertex shader adds the clipmap's
 *    own micro relief at the stone's foot with the clipmap's uniforms, copied each frame.
 *  - Dark basalt with a dust mantle on upward faces in the ground's own colour at the stone's foot
 *    (`TerrainMaterial.groundColour`), worked out per vertex. They receive shadows; the near draw casts.
 *  - No collider: tyres pass through them, as through Phase 1's smaller rocks.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, color, float, max, mix, normalGeometry, positionGeometry, sin, smoothstep, uniform,
  vec2, vec3, vec4,
} from 'three/tsl'
import type { System } from '../../core/Game'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { params } from '../../../shared/params'
import {
  marsPebbleBudget, marsPebbleReach, marsPebbleShare, terrainMarsPebbleDensity, terrainMarsPebbleDust, terrainMarsPebbles,
  terrainMarsPebbleSize, terrainMarsRealism,
} from '../../../shared/previewParams'
import { applyCurve, markStaticCurveTree } from '../curve'
import { useRoughEnvironment } from './vegBlend'
import type { ClipmapField } from './clipmapField'
import { MORPH_START } from './clipmapGrid'
import { MICRO_FADE_START, MICRO_HEIGHT } from './clipmapMicro'
import type { TerrainMaterial } from './material'
import { LOOK_MARS, MARS_COLORS, marsRealismActive } from './marsRegolith'
import { plantMarsRocks } from './marsRockLayout'
import {
  PEBBLE_FLOATS, PEBBLE_MAX_PER_CELL, type PebbleField, createPebbleField, marsPebblesActive, plantPebbleCell,
} from './marsPebbleLayout'
import { buildPebbleGeometry } from './marsPebbleShapes'
import type { HeightSampler } from './sampler'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Cells whose centre is within this many metres of the camera use the near shape. */
export const PEBBLE_NEAR = 16
/** Planting time allowed a frame in play, milliseconds. */
export const PLANT_BUDGET_MS = 0.6
/** Room in the near draw: its cells cover little ground. */
export const NEAR_CAPACITY = 1200
/** Room in the far draw: the largest budget the registry allows. */
export const FAR_CAPACITY = marsPebbleBudget.def.max ?? 4000
/** Seconds a stone takes to grow in when its cell is first shown. */
const GROW_IN = 0.45
/** Extra cells planted beyond the reach, so a cell is ready before it is needed. */
const AHEAD = 2
/** Cells kept beyond the reach before they are dropped. */
const KEEP = 4

interface Cell { stones: Float32Array; count: number; birth: number }

/**
 * One draw: its mesh and one instanced interleaved buffer of the stones' sixteen floats, read as
 * four vec4 attributes, sized once. One vertex buffer for the stones and one for the shape keep
 * the pipeline at 2 of WebGPU's 8 vertex buffers (a separate buffer per attribute made 12).
 */
class PebbleDraw {
  readonly mesh: THREE.Mesh
  readonly geometry: THREE.InstancedBufferGeometry
  /** Sixteen floats a stone, as marsPebbleLayout lays them out, with the tile shift and birth applied. */
  readonly data: Float32Array
  private readonly buffer: THREE.InstancedInterleavedBuffer
  count = 0
  constructor(shape: THREE.BufferGeometry, readonly capacity: number, material: THREE.Material, name: string, castShadow: boolean) {
    const g = new THREE.InstancedBufferGeometry()
    g.index = shape.index
    for (const [key, a] of Object.entries(shape.attributes)) g.setAttribute(key, a)
    this.data = new Float32Array(Math.max(1, capacity) * PEBBLE_FLOATS)
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, PEBBLE_FLOATS, 1).setUsage(THREE.StreamDrawUsage)
    for (let i = 0; i < 4; i++) g.setAttribute(`aStone${i}`, new THREE.InterleavedBufferAttribute(this.buffer, 4, i * 4))
    // One collapsed stone keeps the draw (and its pipeline) alive with nothing to show.
    g.instanceCount = 1
    this.geometry = g
    this.mesh = new THREE.Mesh(g, material)
    this.mesh.name = name
    this.mesh.frustumCulled = false
    this.mesh.castShadow = castShadow
    this.mesh.receiveShadow = true
    this.mesh.matrixAutoUpdate = false
    this.mesh.updateMatrix()
  }
  /** Copy one stone's sixteen floats into slot `this.count` with its tile image shift and birth. */
  push(src: Float32Array, o: number, dx: number, dz: number, birth: number): boolean {
    if (this.count >= this.capacity) return false
    const k = this.count++ * PEBBLE_FLOATS, d = this.data
    for (let i = 0; i < PEBBLE_FLOATS; i++) d[k + i] = src[o + i]
    d[k] += dx; d[k + 2] += dz; d[k + 15] = birth
    return true
  }
  /** Upload what was written; an empty draw keeps one stone of radius zero. */
  end(): void {
    if (this.count === 0) this.data[3] = 0
    // An empty draw is skipped; the covered preparation still draws its one collapsed stone.
    this.mesh.visible = this.count > 0
    const n = Math.max(1, this.count)
    this.geometry.instanceCount = n
    this.buffer.clearUpdateRanges()
    this.buffer.addUpdateRange(0, n * PEBBLE_FLOATS)
    this.buffer.needsUpdate = true
  }
  dispose(): void {
    this.geometry.dispose()
  }
}

export interface PebbleStats { active: boolean; cells: number; near: number; far: number; planted: number }

export class MarsPebbles implements System {
  readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly nearShape = buildPebbleGeometry(1)
  private readonly farShape = buildPebbleGeometry(0)
  readonly near: PebbleDraw
  readonly far: PebbleDraw
  private field: PebbleField | null = null
  private cells = new Map<number, Cell>()
  private wanted: number[] = []
  private readonly scratch = new Float32Array(PEBBLE_MAX_PER_CELL * PEBBLE_FLOATS)
  private offsets: Int32Array = new Int32Array(0)
  private offsetsFor = -1
  private camCi = NaN
  private camCj = NaN
  private dirty = true
  private clock = 0
  private disposed = false
  private readonly unsubscribe: () => void
  /** Stones planted since the world was built, for tests and the capture. */
  planted = 0

  private readonly uClock = uniform(0)
  private readonly uReach = uniform(50)
  private readonly uDust = uniform(1)
  private readonly uMicroOn = uniform(0)
  private readonly uMicroGain = uniform(0)
  private readonly uFinest = uniform(1)
  private readonly uMorph = uniform(MORPH_START)
  private readonly uEye = uniform(new THREE.Vector2())
  private readonly uSea = uniform(0)
  private readonly uProfile = uniform(new THREE.Vector4())
  private readonly uHarmonics = uniform(new THREE.Vector2())

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly look: TerrainMaterial | null = null,
    private readonly clipField: () => ClipmapField | null = () => null,
  ) {
    this.group.name = 'mars-pebbles'
    // For the capture script: the system behind the group.
    this.group.userData.pebbles = this
    this.group.matrixAutoUpdate = false
    this.material = this.createMaterial()
    // The near stones cast into the existing shadow pass: their contact shadow. The far ones do not.
    this.near = new PebbleDraw(this.nearShape, NEAR_CAPACITY, this.material, 'mars-pebbles-near', true)
    this.far = new PebbleDraw(this.farShape, FAR_CAPACITY, this.material, 'mars-pebbles-far', false)
    this.group.add(this.near.mesh, this.far.mesh)
    this.scene.add(this.group)
    markStaticCurveTree(this.group)
    this.rebuild()
    const replant = new Set([terrainMarsPebbles.def.id, terrainMarsPebbleDensity.def.id, terrainMarsPebbleSize.def.id, terrainMarsRealism.def.id])
    const refill = new Set([marsPebbleReach.def.id, marsPebbleShare.def.id, marsPebbleBudget.def.id])
    this.unsubscribe = params.onChange(id => {
      if (replant.has(id)) this.rebuild()
      else if (refill.has(id)) this.dirty = true
    })
  }

  private createMaterial(): THREE.MeshStandardNodeMaterial {
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 })
    mat.name = 'Mars pebbles'
    if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
    useRoughEnvironment(mat)
    const s0 = attribute('aStone0', 'vec4') as N, s1 = attribute('aStone1', 'vec4') as N
    const s2 = attribute('aStone2', 'vec4') as N, s3 = attribute('aStone3', 'vec4') as N
    const origin = s0.xyz.toVar()
    const r = s0.w, yaw = s1.x, wb = s1.y, ww = s1.z, wp = s1.w
    const nx = s2.x, nz = s2.y, tint = s2.z, k = s2.w, e = s3.x, microW = s3.y, birth = s3.w
    const wr = max(float(0), float(1).sub(wb).sub(ww).sub(wp))
    const localP = (positionGeometry as N).mul(wr)
      .add((attribute('aBlockP', 'vec3') as N).mul(wb))
      .add((attribute('aWedgeP', 'vec3') as N).mul(ww))
      .add((attribute('aPlateP', 'vec3') as N).mul(wp)).toVar()
    const localN = (normalGeometry as N).mul(wr)
      .add((attribute('aBlockN', 'vec3') as N).mul(wb))
      .add((attribute('aWedgeN', 'vec3') as N).mul(ww))
      .add((attribute('aPlateN', 'vec3') as N).mul(wp)).toVar()

    // Shrink to nothing over the outer fifth of the reach, and grow in when first shown.
    const dist = (origin.xz as N).sub((cameraPosition as N).xz).length()
    const fade = float(1).sub(smoothstep(this.uReach.mul(0.8), this.uReach, dist))
      .mul(smoothstep(float(0), float(GROW_IN), this.uClock.sub(birth))).toVar()

    // The transform of marsPebbleLayout.pebbleToWorld: scale, yaw about up, tilt up onto the normal.
    const cy = yaw.cos(), sy = yaw.sin()
    const ny = float(1).sub(nx.mul(nx)).sub(nz.mul(nz)).max(0).sqrt().toVar()
    const sn = vec2(nx, nz).length().toVar()
    const axis = vec2(nz, nx.negate()).div(sn.max(1e-6)).toVar()
    const orient = (v: N): N => {
      const yx = v.x.mul(cy).add(v.z.mul(sy)), yz = v.x.negate().mul(sy).add(v.z.mul(cy))
      const dot = axis.x.mul(yx).add(axis.y.mul(yz))
      const crossX = axis.y.negate().mul(v.y), crossY = axis.y.mul(yx).sub(axis.x.mul(yz)), crossZ = axis.x.mul(v.y)
      const omc = float(1).sub(ny)
      return vec3(
        yx.mul(ny).add(crossX.mul(sn)).add(axis.x.mul(dot).mul(omc)),
        v.y.mul(ny).add(crossY.mul(sn)),
        yz.mul(ny).add(crossZ.mul(sn)).add(axis.y.mul(dot).mul(omc)),
      )
    }
    const scaled = vec3(localP.x.mul(r).mul(e), localP.y.mul(r).mul(k), localP.z.mul(r).div(e)).mul(fade)
    const offset = orient(scaled)

    // The clipmap's micro relief at the foot (clipmap.ts vertexInto), so the stone rides the ground it is drawn on.
    const micro = Fn(() => {
      const m = float(0).toVar()
      If(this.uMicroOn.greaterThan(0.5).and(microW.greaterThan(0.001)), () => {
        const cheb = max(origin.x.sub(this.uEye.x).abs(), origin.z.sub(this.uEye.y).abs()).div(this.uFinest)
        const range = float(1).sub(smoothstep(this.uMorph.sub(MORPH_START - MICRO_FADE_START), this.uMorph, cheb))
        const shore = smoothstep(float(1), float(4), origin.y.sub(this.uSea))
        const p = this.uProfile
        const bend = sin(origin.x.mul(p.z).add(origin.z.mul(p.w)))
        const phase = origin.x.mul(p.x).add(origin.z.mul(p.y)).add(bend.mul(1.5))
        const second = this.uHarmonics.x, cross = this.uHarmonics.y
        const wave = float(1).sub(second).sub(cross).mul(sin(phase)).add(second.mul(sin(phase.mul(2)))).add(cross.mul(bend))
        m.assign(this.uMicroGain.mul(MICRO_HEIGHT).mul(range).mul(shore).mul(microW).mul(wave))
      })
      return m
    })()
    mat.positionNode = origin.add(offset).add(vec3(0, micro, 0))

    // Normal: inverse of the scale, then the same turn.
    const nLocal = vec3(localN.x.div(e), localN.y.div(k), localN.z.mul(e)).normalize()
    const nWorld = orient(nLocal).normalize().toVar()
    mat.normalNode = (cameraViewMatrix as N).mul(vec4(nWorld, 0)).xyz.toVarying('vPebbleNormal').normalize()

    // Colour and roughness, per vertex: dark basalt, a dust mantle in the ground's own colour on
    // upward faces, a darker foot where it meets the soil, wind polish on the bare sides.
    const soil = (this.look
      ? this.look.groundColour(origin, float(1), float(0))
      : color(MARS_COLORS.dustMantle)) as N
    // Grey-brown basalt light enough that the sunlit side and the shade side part clearly; a
    // pale dust cap on top, between the ground beside it and settled fine dust; a dark ring at
    // the foot where the stone meets the soil, so it reads as sitting on the ground.
    const basalt = mix(color(0x4a3c34), color(0x7a6454), tint)
    const dust = mix(soil, color(MARS_COLORS.dustMantle), float(0.35)).mul(1.08)
    const up = smoothstep(float(0.4), float(0.85), nWorld.y)
    const dustMask = up.mul(this.uDust).mul(tint.mul(0.25).add(0.65)).toVar()
    const foot = smoothstep(float(-0.05), float(0.4), localP.y).mul(0.5).add(0.5)
    const col = mix(basalt, dust, dustMask.mul(0.9)).mul(foot).toVarying('vPebbleColour')
    const rough = mix(float(0.58), float(0.92), dustMask).toVarying('vPebbleRough')
    mat.colorNode = skipInNormalsPrePass(col, vec3(0.5))
    mat.roughnessNode = skipInNormalsPrePass(rough, float(1))
    applyCurve(mat)
    return mat
  }

  /**
   * The height the vertex shader adds at a stone's foot for the clipmap's micro relief, from the
   * same uniforms: the seat plus this is where the stone is drawn.
   */
  microAt(x: number, z: number, weight: number): number {
    if (this.uMicroOn.value < 0.5 || weight <= 0.001) return 0
    const sm = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t) }
    const cheb = Math.max(Math.abs(x - this.uEye.value.x), Math.abs(z - this.uEye.value.y)) / this.uFinest.value
    const range = 1 - sm(this.uMorph.value - (MORPH_START - MICRO_FADE_START), this.uMorph.value, cheb)
    const shore = sm(1, 4, this.sampler.heightAt(x, z) - this.uSea.value)
    const p = this.uProfile.value, second = this.uHarmonics.value.x, cross = this.uHarmonics.value.y
    const bend = Math.sin(x * p.z + z * p.w), phase = x * p.x + z * p.y + 1.5 * bend
    const wave = (1 - second - cross) * Math.sin(phase) + second * Math.sin(2 * phase) + cross * bend
    return this.uMicroGain.value * MICRO_HEIGHT * range * shore * weight * wave
  }

  /** Whether stones are drawn on this world at all. */
  get active(): boolean { return this.field !== null }

  stats(): PebbleStats {
    return { active: this.active, cells: this.cells.size, near: this.near.count, far: this.far.count, planted: this.planted }
  }

  rebuild(): void {
    if (this.disposed) return
    this.cells.clear()
    this.wanted = []
    this.planted = 0
    this.camCi = this.camCj = NaN
    this.dirty = true
    const data = this.sampler.data
    this.field = null
    if (marsPebblesActive(data.settings.look, terrainMarsPebbles.value)) {
      // Phase 1's boulders, so the stones gather round the same ones (none while its preview is off).
      const rocks = marsRealismActive(data.settings.look, terrainMarsRealism.value) ? plantMarsRocks(data, this.sampler) : []
      const field = this.clipField()
      const atlas = field ? { data: field.atlas.image.data as ArrayLike<number>, n: data.resolution - 1 } : null
      this.field = createPebbleField(data, this.sampler, rocks, atlas)
    }
    // Shown on Mars even with the setting off, so the covered preparation reaches its draws.
    this.group.visible = Math.round(data.settings.look) === LOOK_MARS
    this.near.count = this.far.count = 0
    this.near.end(); this.far.end()
  }

  private key(ci: number, cj: number): number {
    const n = this.field!.cellsPerSide
    return (((ci % n) + n) % n) * n + (((cj % n) + n) % n)
  }

  /** Cell offsets within `radius` cells, nearest first, as (di, dj) pairs. */
  private ringOffsets(radius: number): Int32Array {
    if (radius === this.offsetsFor) return this.offsets
    const list: [number, number, number][] = []
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) {
      const d = i * i + j * j
      if (d <= (radius + 0.5) * (radius + 0.5)) list.push([i, j, d])
    }
    list.sort((a, b) => a[2] - b[2])
    this.offsets = Int32Array.from(list.flatMap(([i, j]) => [i, j]))
    this.offsetsFor = radius
    return this.offsets
  }

  private plant(ci: number, cj: number): void {
    const key = this.key(ci, cj)
    if (this.cells.has(key)) return
    const field = this.field!
    const n = plantPebbleCell(field, ci, cj, { density: terrainMarsPebbleDensity.value, size: terrainMarsPebbleSize.value }, this.scratch)
    this.cells.set(key, { stones: this.scratch.slice(0, n * PEBBLE_FLOATS), count: n, birth: this.clock })
    this.planted += n
    // Only a cell that can already be seen asks for the draws to be written again.
    const { ci: ci0, cj: cj0, cells } = this.where()
    if (n > 0 && Math.abs(ci - ci0) <= cells && Math.abs(cj - cj0) <= cells) this.dirty = true
  }

  /** The camera's cell and the reach in cells. */
  private where(): { ci: number; cj: number; cells: number } {
    const f = this.field!, half = f.data.size * 0.5
    const p = this.camera.position
    return {
      ci: Math.floor((p.x + half) / f.cell), cj: Math.floor((p.z + half) / f.cell),
      cells: Math.ceil(Math.max(0, marsPebbleReach.value) / f.cell) + 1,
    }
  }

  /** Copy the shown cells' stones into the draws, nearest first, up to the budget. */
  private fill(): void {
    const f = this.field!
    const { ci, cj, cells } = this.where()
    const half = f.data.size * 0.5, n = f.cellsPerSide
    const share = Math.max(0, Math.min(1, marsPebbleShare.value))
    const budget = Math.max(0, Math.min(FAR_CAPACITY, Math.round(marsPebbleBudget.value)))
    const reach = Math.max(0, marsPebbleReach.value)
    const p = this.camera.position
    const offs = this.ringOffsets(cells)
    this.near.count = this.far.count = 0
    let total = 0
    for (let q = 0; q < offs.length && total < budget && reach > 0; q += 2) {
      const ui = ci + offs[q], uj = cj + offs[q + 1]
      const cx = -half + (ui + 0.5) * f.cell, cz = -half + (uj + 0.5) * f.cell
      const d = Math.hypot(cx - p.x, cz - p.z)
      if (d - f.cell * 0.71 > reach) continue
      const cell = this.cells.get(this.key(ui, uj))
      if (!cell) continue
      const wi = ((ui % n) + n) % n, wj = ((uj % n) + n) % n
      const dx = (ui - wi) * f.cell, dz = (uj - wj) * f.cell
      const draw = d < PEBBLE_NEAR ? this.near : this.far
      for (let s = 0; s < cell.count && total < budget; s++) {
        const o = s * PEBBLE_FLOATS
        if (cell.stones[o + 14] >= share) continue
        if (draw.push(cell.stones, o, dx, dz, cell.birth)) total++
        else if (draw === this.near && this.far.push(cell.stones, o, dx, dz, cell.birth)) total++
      }
    }
    this.near.end()
    this.far.end()
    this.camCi = ci
    this.camCj = cj
    this.dirty = false
  }

  /** The cells to plant, nearest first, and drop those well out of reach. */
  private plan(): void {
    const { ci, cj, cells } = this.where()
    const ahead = this.ringOffsets(cells + AHEAD)
    this.wanted = []
    for (let q = ahead.length - 2; q >= 0; q -= 2) {
      const ui = ci + ahead[q], uj = cj + ahead[q + 1]
      if (!this.cells.has(this.key(ui, uj))) this.wanted.push(ui, uj)
    }
    const n = this.field!.cellsPerSide, keep = cells + KEEP
    for (const key of this.cells.keys()) {
      const ki = Math.floor(key / n), kj = key % n
      let di = Math.abs(ki - (((ci % n) + n) % n)), dj = Math.abs(kj - (((cj % n) + n) % n))
      di = Math.min(di, n - di); dj = Math.min(dj, n - dj)
      if (di > keep || dj > keep) this.cells.delete(key)
    }
  }

  /** Plant from the plan until `budgetMs` has gone; Infinity plants all of it. */
  private plantFor(budgetMs: number): void {
    const start = performance.now()
    while (this.wanted.length) {
      const uj = this.wanted.pop()!, ui = this.wanted.pop()!
      this.plant(ui, uj)
      if (performance.now() - start > budgetMs) break
    }
  }

  private syncUniforms(): void {
    this.uClock.value = this.clock
    this.uReach.value = Math.max(0.01, marsPebbleReach.value)
    this.uDust.value = terrainMarsPebbleDust.value
    const field = this.clipField()
    if (field) {
      this.uMicroGain.value = field.microGain.value
      this.uFinest.value = field.finest.value
      this.uMicroOn.value = field.microGain.value > 0 && field.finest.value < field.cell.value ? 1 : 0
      this.uMorph.value = field.morphBand.value.x
      this.uEye.value.copy(field.eye.value)
      this.uSea.value = field.sea.value
      this.uProfile.value.copy(field.profile.value)
      this.uHarmonics.value.copy(field.harmonics.value)
    } else this.uMicroOn.value = 0
  }

  /** Behind the covered entry: plant everything within reach at once, so play opens with every stone in place. */
  prepareCoveredDraw(): void {
    if (this.disposed || !this.field || !Number.isFinite(this.camera.position.x + this.camera.position.z)) return
    this.plan()
    this.plantFor(Infinity)
    this.fill()
    // Already grown: nothing grows in on the first frame.
    for (const cell of this.cells.values()) cell.birth = Math.min(cell.birth, this.clock - GROW_IN)
    this.fill()
    this.syncUniforms()
  }

  /** On Mars, with the setting on or off, so turning it on in play builds nothing in view. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (Math.round(this.sampler.data.settings.look) !== LOOK_MARS) return
    yield this.near.mesh
    yield this.far.mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    if (this.disposed || !this.field) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0
    this.clock += safeDt
    const p = this.camera.position
    if (!Number.isFinite(p.x + p.z)) return
    const { ci, cj } = this.where()
    if (ci !== this.camCi || cj !== this.camCj) { this.plan(); this.dirty = true }
    if (this.wanted.length) this.plantFor(PLANT_BUDGET_MS)
    if (this.dirty) this.fill()
    this.syncUniforms()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe()
    this.cells.clear()
    this.near.dispose()
    this.far.dispose()
    retire(this.near.mesh, this.far.mesh)
    this.nearShape.dispose()
    this.farShape.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
