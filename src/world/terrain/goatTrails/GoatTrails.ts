/**
 * Goat trails drawn on the hillside (#820): trodden soil and scree along the lines the goats walk
 * (lines.ts), lying on the ground as a thin draped ribbon. The grass is thinned along the same lines
 * by groundcover, which reads `map`, so the worn ground shows through. Where the ground is drawn as
 * snow a trail is trodden snow: the snow's own colour a little darker, sunk a little below it.
 *
 * A look only. The ribbon follows the collider's own triangles (HeightSampler.heightAt), lifted a
 * few centimetres and drawn with a depth offset, and fades out before the terrain's coarser rings
 * take over, where the drawn ground no longer matches the collider closely. It casts nothing and
 * changes no collider, so any world with goats gets its trails without a new link version.
 *
 * The material samples no texture (#772): soil, scree and the ragged worn edge are seeded noise.
 */
import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraViewMatrix, float, mix, normalWorld, normalize, positionWorld, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { fastNoise3 } from '../../../core/shaderF16'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { GoatBands } from '../../creatures/worldFauna/goatHabitat'
import { zoneSnowColour } from '../elevationZonesShader'
import type { HeightSampler } from '../sampler'
import { PALETTES } from '../palettes'
import { TRAIL_EDGE, TrailMap, goatTrailLines, trailLedges, type TrailLine } from './lines'

type N = any // TSL's arithmetic nodes are dynamically typed.

const P = { group: 'Terrain', scope: 'client' as const }
/** How strongly the goats' trails show, 0 for none. Grass along them thins with it. */
export const goatTrailStrength = defineParam<number>({
  ...P, id: 'terrain.goatTrails', label: 'Goat trails', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * Half width of a trail's tread, metres. A goat trail is a boot's width, 0.3 to 0.5 m across, a
 * single thread that splits into two or three thin parallel threads where the band's followers walk
 * beside the nanny (coordinator review of the first frames, 23 December 2026: 0.9 m read as a road).
 * The followers' threads are narrower.
 */
export const goatTrailWidth = defineParam<number>({
  ...P, id: 'terrain.goatTrailWidth', label: 'Goat trail half width (m)', default: 0.2, min: 0.1, max: 0.6, step: 0.025,
})
/** Trails fade out between these distances from the camera, metres. */
export const goatTrailReach = defineParam<number>({
  ...P, id: 'terrain.goatTrailReach', label: 'Goat trails seen to (m)', default: 110, min: 30, max: 200, step: 5,
})

/** Lift above the collider's surface, metres, under the depth offset. */
const LIFT = 0.04
/** Side of a chunk of ribbon, metres: one mesh each, culled and placed by itself. */
const CHUNK = 96

interface Chunk { mesh: T.Mesh; cx: number; cz: number }

/** The snow the ground is drawn with, so the trails match it. */
export interface TrailSnow {
  /** Share of snow drawn at a place, 0 to 1. */
  at(x: number, z: number): number
  /** Toward the sun: snow is bright where it faces it and blue where it does not. Read every frame. */
  readonly sun: T.Vector3
}

export class GoatTrails {
  readonly group = new T.Group()
  /** The lines as a lookup for the grass, or undefined while there are none to draw. */
  map: TrailMap | undefined
  private chunks: Chunk[] = []
  private bands: GoatBands | undefined
  private built = ''
  private readonly material: T.MeshStandardNodeMaterial
  private readonly strength = uniform(1)
  private readonly reach = uniform(110)
  private readonly soilDark: N = uniform(new T.Color())
  private readonly soilLight: N = uniform(new T.Color())
  private readonly scree: N = uniform(new T.Color())
  private readonly sun: N

  constructor(scene: T.Scene, private readonly sampler: HeightSampler, private readonly snow: TrailSnow) {
    this.sun = uniform(snow.sun)
    this.group.name = 'Goat trails'
    scene.add(this.group)
    this.material = this.makeMaterial()
    // Always drawn and never seen, so the entry's precompile builds this material's pipeline even
    // when no trail is near the camera ("build nothing in view").
    this.group.add(warmMesh(this.material, true, true))
  }

  private makeMaterial(): T.MeshStandardNodeMaterial {
    const m = new T.MeshStandardNodeMaterial({
      name: 'goat trail', transparent: true, depthWrite: false, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    })
    const t: N = attribute('trail', 'vec3') // across (m, signed), wear, half width
    const side: N = attribute('side', 'vec2') // the direction across the trail, x and z
    const snow: N = float(attribute('snow', 'float')).clamp(0, 1).toVar()
    const p: N = positionWorld
    // At the scale the ground's own snow is mottled by, so trodden snow carries the same pattern.
    const coarse: N = fastNoise3(p.mul(0.7)).toVar()
    const fine: N = fastNoise3(p.mul(3.1)).toVar()
    // Grass-blade scale (about 5 cm): the worn edge frays into the turf instead of a painted line.
    const blade: N = fastNoise3(p.mul(21)).toVar()
    const pebble: N = fastNoise3(p.mul(12.5)).toVar()
    // The tread's edge wanders and breaks into the grass; the core is packed hardest.
    const edge: N = t.z.add(fine.mul(0.06)).add(blade.mul(0.1).mul(float(1).sub(snow)))
    const across: N = t.x.abs()
    const tread: N = float(1).sub(smoothstep(edge.sub(0.04), edge.add(TRAIL_EDGE), across)).toVar()
    const core: N = float(1).sub(smoothstep(t.z.mul(0.2), t.z.mul(0.9), across))
    const toEye: N = p.sub(cameraPosition).length()
    const near: N = float(1).sub(smoothstep(this.reach.mul(0.7), this.reach, toEye))
    const wear: N = t.y.min(1)
    m.opacityNode = tread.mul(wear.mul(0.8).add(0.12).min(0.92)).mul(this.strength).mul(near)
      .mul(smoothstep(-0.55, -0.2, fine.add(wear.mul(0.6))))
    // Bare earth, varying only slowly along the thread: no repeating pattern at the tread's scale.
    const soil: N = mix(this.soilDark, this.soilLight, coarse.mul(0.35).add(0.45).add(core.mul(0.15)).clamp(0, 1))
    // Stretches of stony tread every ten metres or so, between stretches of soil (coordinator, 23 Dec:
    // the bed was one flat mud colour end to end).
    const stony: N = smoothstep(0.1, 0.55, fastNoise3(p.mul(0.11)))
    // Loose stones, toned to the local rock, never bright dots; more of them on the stony stretches.
    const stones: N = smoothstep(float(0.66).sub(stony.mul(0.16)), 0.76, pebble.add(fine.mul(0.12)).add(float(1).sub(core).mul(0.08)))
      .mul(float(1).sub(snow))
    const ground: N = mix(soil, this.scree.mul(0.8), stony.mul(0.35))
    const bare: N = mix(ground, this.scree.mul(fine.mul(0.15).add(0.9)), stones.mul(0.6))
    // On snow the tread is snow trodden down: the ground's own snow a shade darker, never soil. Threads that lie on
    // one another close in on this one shade, so four of them are no darker than one.
    const nearby: N = float(1).sub(smoothstep(15, 40, toEye))
    const bank: N = smoothstep(0.35, 0.75, across.div(t.z)).mul(float(1).sub(smoothstep(0.9, 1.6, across.div(t.z))))
    // It lies a little lower than the snow beside it: its banks lean in toward the middle.
    const inward: N = vec3(side.x, 0, side.y).mul(t.x.sign().negate())
    const normal: N = normalize(mix(normalWorld, inward, bank.mul(snow).mul(nearby).mul(wear).mul(0.35))).toVar()
    m.normalNode = normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
    const trodden: N = zoneSnowColour(vec4(1, 0, 0, 0), normal, this.sun, coarse, coarse).mul(mix(0.9, 0.82, core))
    m.colorNode = mix(bare, trodden, snow)
    m.roughnessNode = float(0.96).sub(stones.mul(0.08))
    m.metalnessNode = float(0)
    return m
  }

  /** The snow lies somewhere else: the trails ask again where they cross it. */
  snowMoved(): void { this.built = '' }

  /** Follow the goats' current bands, rebuilding the ribbon when they or the trail settings change. */
  update(goats: GoatBands | undefined, camera: T.Camera): void {
    const strength = goatTrailStrength.value
    this.strength.value = strength
    this.reach.value = goatTrailReach.value
    const key = `${goatTrailWidth.value}|${strength > 0}`
    if (goats !== this.bands || key !== this.built) {
      this.bands = goats
      this.built = key
      this.rebuild()
    }
    const data = this.sampler.data, size = data.size
    const eye = camera.getWorldPosition(scratch)
    const far = goatTrailReach.value + CHUNK
    for (const c of this.chunks) {
      const x = nearestImage(c.cx, eye.x, size), z = nearestImage(c.cz, eye.z, size)
      c.mesh.position.set(x - c.cx, 0, z - c.cz)
      c.mesh.visible = strength > 0 && Math.hypot(x - eye.x, z - eye.z) < far
    }
  }

  private rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const palette = PALETTES[data.settings.look] ?? PALETTES[2]
    // Trodden earth is the hillside's own soil laid bare, not a road's: the ground and rock colours,
    // darkened, with only a little of the road's warmth (the first frames read as painted rust).
    // Third frames: with more rock than road it went cold blue-grey and read as paving; earth is warm.
    const soil = new T.Color(palette.groundDark).lerp(new T.Color(palette.rockDark), 0.25).lerp(new T.Color(palette.roadDark), 0.5).multiplyScalar(0.8)
    this.soilDark.value.copy(soil)
    this.soilLight.value.copy(soil).lerp(new T.Color(palette.rockLight), 0.22)
    // Stones are the hillside's own rock, half way between its dark and light tones.
    this.scree.value.setHex(palette.rockDark).lerp(new T.Color(palette.rockLight), 0.5)
    if (!this.bands || !(goatTrailStrength.value > 0)) return
    const ground = (x: number, z: number) => this.sampler.heightAt(x, z)
    const lines = goatTrailLines(this.bands, trailLedges(data), ground, data.size, { half: goatTrailWidth.value, trees: data.trees })
    if (!lines.length) return
    this.map = new TrailMap(lines, data.size)
    const byChunk = new Map<string, TrailLine[]>()
    for (const line of lines) {
      const cx = Math.floor(line.pts[0] / CHUNK), cz = Math.floor(line.pts[1] / CHUNK), k = `${cx},${cz}`
      let list = byChunk.get(k)
      if (!list) byChunk.set(k, list = [])
      list.push(line)
    }
    for (const [k, list] of byChunk) {
      const [cx, cz] = k.split(',').map(Number)
      const mesh = new T.Mesh(ribbon(list, ground, undefined, undefined, true, this.snow.at), this.material)
      mesh.name = 'goat trail'
      mesh.receiveShadow = true
      mesh.castShadow = false
      mesh.frustumCulled = true
      registerAcrossWater(mesh, 'above')
      this.group.add(mesh)
      this.chunks.push({ mesh, cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK })
    }
  }

  private clear(): void {
    for (const c of this.chunks) {
      unregisterAcrossWater(c.mesh)
      c.mesh.geometry.dispose()
      this.group.remove(c.mesh)
    }
    this.chunks = []
    this.map = undefined
  }

  /** Triangles drawn, for the performance standard and tests. */
  triangles(): number {
    let n = 0
    for (const c of this.chunks) n += (c.mesh.geometry.index?.count ?? 0) / 3
    return n
  }

  dispose(): void {
    this.clear()
    for (const child of [...this.group.children]) if (child instanceof T.Mesh) child.geometry.dispose()
    this.material.dispose()
    this.group.removeFromParent()
  }
}

const scratch = new T.Vector3()

/** One zero-area, fully transparent triangle with the ribbon's attributes: a pipeline warmer. */
export function warmMesh(material: T.Material, withSide = false, withSnow = false): T.Mesh {
  const g = new T.BufferGeometry()
  if (withSide) g.setAttribute('side', new T.Float32BufferAttribute([1, 0, 1, 0, 1, 0], 2))
  if (withSnow) g.setAttribute('snow', new T.Float32BufferAttribute([0, 0, 0], 1))
  g.setAttribute('position', new T.Float32BufferAttribute([0, -1e4, 0, 0, -1e4, 0, 0, -1e4, 0], 3))
  g.setAttribute('normal', new T.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  g.setAttribute('trail', new T.Float32BufferAttribute([0, 0, 0.1, 0, 0, 0.1, 0, 0, 0.1], 3))
  const mesh = new T.Mesh(g, material)
  mesh.name = `${material.name} warm`
  mesh.userData.waterSortExempt = 'a triangle of no area, far below the world, there only to build the pipeline: it draws nothing'
  mesh.frustumCulled = false
  return mesh
}

/**
 * Three vertices across each line point (edge, middle, edge), each on the collider's surface.
 * `margin` is how far past a line's half width the ribbon reaches for its soft edge.
 */
export function ribbon(lines: readonly TrailLine[], ground: (x: number, z: number) => number, margin = TRAIL_EDGE + 0.2, lift = LIFT,
  /** Also store each vertex's across direction (x, z), for materials that shade the two sides apart. */
  withSide = false,
  /** Also store the share of snow drawn at each point of a line, for a material that turns to snow with it. */
  snowAt?: (x: number, z: number) => number): T.BufferGeometry {
  const pos: number[] = [], nrm: number[] = [], trail: number[] = [], index: number[] = [], side: number[] = [], snow: number[] = []
  const e = 0.75
  for (const line of lines) {
    const p = line.pts, count = p.length / 2, reach = line.half + margin
    const base = pos.length / 3
    for (let i = 0; i < count; i++) {
      const a = Math.max(0, i - 1), b = Math.min(count - 1, i + 1)
      let tx = p[2 * b] - p[2 * a], tz = p[2 * b + 1] - p[2 * a + 1]
      const inv = 1 / (Math.hypot(tx, tz) || 1)
      tx *= inv; tz *= inv
      if (snowAt) { const share = snowAt(p[2 * i], p[2 * i + 1]); snow.push(share, share, share) }
      for (let s = -1; s <= 1; s++) {
        const x = p[2 * i] - tz * reach * s, z = p[2 * i + 1] + tx * reach * s
        pos.push(x, ground(x, z) + lift, z)
        const gx = (ground(x + e, z) - ground(x - e, z)) / (2 * e), gz = (ground(x, z + e) - ground(x, z - e)) / (2 * e)
        const ni = 1 / Math.sqrt(gx * gx + 1 + gz * gz)
        nrm.push(-gx * ni, ni, -gz * ni)
        // Ends taper so a line that stops does not end in a square cut.
        const end = Math.min(1, Math.min(i, count - 1 - i) / 3 + 0.25)
        trail.push(reach * s, line.wear * end * (line.along?.[i] ?? 1), line.half)
        if (withSide) side.push(-tz, tx)
      }
      if (i) {
        const o = base + (i - 1) * 3
        for (let s = 0; s < 2; s++) index.push(o + s, o + s + 1, o + s + 3, o + s + 1, o + s + 4, o + s + 3)
      }
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3))
  g.setAttribute('trail', new T.Float32BufferAttribute(trail, 3))
  if (withSide) g.setAttribute('side', new T.Float32BufferAttribute(side, 2))
  if (snowAt) g.setAttribute('snow', new T.Float32BufferAttribute(snow, 1))
  g.setIndex(index)
  g.computeBoundingSphere()
  return g
}
