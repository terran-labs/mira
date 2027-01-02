/**
 * Goat trails drawn on the hillside (#820): trodden soil and scree along the lines the goats walk
 * (lines.ts), lying on the ground as a thin draped ribbon. The grass is thinned along the same lines
 * by groundcover, which reads `map`, so the worn ground shows through. On bare granite and on a shelf's
 * tread there is nothing to wear away: hooves only rub the rock a little paler and smoother, here and
 * there. Where the ground is drawn as snow there is no line at all, only single hoof marks pressed into it.
 *
 * A look only. The ribbon follows the collider's own triangles (HeightSampler.heightAt), lifted a
 * few centimetres and drawn with a depth offset, and fades out before the terrain's coarser rings
 * take over, where the drawn ground no longer matches the collider closely. It casts nothing and
 * changes no collider, so any world with goats gets its trails without a new link version.
 *
 * The material samples no texture (#772): soil, scree and the ragged worn edge are seeded noise.
 */
import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraViewMatrix, float, hash, length, mix, normalWorld, normalize, positionWorld, smoothstep, step, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { goatMineral as mineral } from '../../../../shared/faunaParams'
import type { SaltVisit } from '../../creatures/worldFauna/goatSalt'
import type { MountainGoatsHandle } from '../../creatures/worldFauna/goats'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { drain, LateJob, type SliceStep } from '../../../core/sliced'
import { fastNoise3, shaderF16Enabled } from '../../../core/shaderF16'
import { EXIT_ROOM, comingOut } from '../../comingOut'
import { worldPeople } from '../../people'
import { seaLevel } from '../../seaLevel'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { GoatBands } from '../../creatures/worldFauna/goatHabitat'
import { zoneSnowColour } from '../elevationZonesShader'
import type { HeightSampler } from '../sampler'
import { PALETTES } from '../palettes'
import { pbrRocksActive } from '../pbrTerrainPacks'
import { ROCK_NOISE } from '../rockCover'
import { seamShift, shadeAt } from '../seamShift'
import { hardGroundSteps } from './hardGround'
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

/** A goat's hoof marks come down this far apart along a thread, metres, left and right in turn. */
const PACE = 0.42

interface Chunk { mesh: T.Mesh; cx: number; cz: number }

/** The snow the ground is drawn with, so the trails match it. */
export interface TrailSnow {
  /** Share of snow drawn at a place, 0 to 1. */
  at(x: number, z: number): number
  /** Toward the sun: snow is bright where it faces it and blue where it does not. Read every frame. */
  readonly sun: T.Vector3
}

/** Run a broken tread around the buried foot, with faint threads back to each
 * animal's actual place on the circuit. The centre is beneath the granite. */
export function mineralLines(site: SaltVisit, width: number): TrailLine[] {
  const { x, z, hx, hz } = site
  const rim: number[] = [], along: number[] = []
  for (let i = 0; i <= 40; i++) {
    const t = i * Math.PI / 20
    const a = Math.cos(t), b = Math.sin(t), irregular = 1 + .06 * Math.sin(5 * t) + .035 * Math.cos(9 * t)
    const u = mineral.halfLength * a * (1 + .22 * b * b) * irregular
    const v = mineral.halfWidth * b * (1 + .25 * a * a) * irregular
    rim.push(x + hx * u - hz * v, z + hz * u + hx * v)
    along.push(.74 + .16 * Math.cos(7 * t) + .09 * Math.sin(3 * t) + .1 * Math.sin(11 * t))
  }
  const lines: TrailLine[] = [{ centre: { x, z }, pts: new Float32Array(rim), wear: mineral.soilWear, half: mineral.soilWidth, along: new Float32Array(along) }]
  for (const { from, at } of site.walks) {
    const pts = new Float32Array(16)
    // Include the last half step to the forefeet, even when the billy only turns.
    for (let i = 0; i < 8; i++) {
      pts[2 * i] = from.x + (at.x + .35 * at.hx - from.x) * i / 7
      pts[2 * i + 1] = from.z + (at.z + .35 * at.hz - from.z) * i / 7
    }
    lines.push({ pts, wear: mineral.threadWear, half: width * .78 })
  }
  return lines
}

export class GoatTrails {
  private readonly worn = new Set<SaltVisit>()
  readonly group = new T.Group()
  /** The lines as a lookup for the grass, or undefined while there are none to draw. */
  map: TrailMap | undefined
  private chunks: Chunk[] = []
  private chunkCenters: { cx: number; cz: number }[] = []
  private ribbons?: LateJob
  private lastCamera?: T.Camera
  private inViewSince = Number.NaN
  private disposed = false
  /** A stroke changes the ribbon vertices. Keep the meshes for the next set of chunks. */
  private readonly spare: T.Mesh[] = []
  private bands: GoatBands | undefined
  private built = ''
  private readonly material: T.MeshStandardNodeMaterial
  private readonly strength = uniform(1)
  private readonly reach = uniform(110)
  private readonly soilDark: N = uniform(new T.Color())
  private readonly soilLight: N = uniform(new T.Color())
  private readonly scree: N = uniform(new T.Color())
  private readonly rubbedRock: N = uniform(new T.Color())
  private readonly sun: N

  constructor(scene: T.Scene, private readonly sampler: HeightSampler, private readonly snow: TrailSnow) {
    this.sun = uniform(snow.sun)
    this.group.name = 'Goat trails'
    scene.add(this.group)
    this.material = this.makeMaterial()
    // Always drawn and never seen, so the entry's precompile builds this material's pipeline even
    // when no trail is near the camera ("build nothing in view").
    const sample = warmMesh(this.material, true, true)
    sample.receiveShadow = true
    this.group.add(sample)
  }

  private makeMaterial(): T.MeshStandardNodeMaterial {
    const m = new T.MeshStandardNodeMaterial({
      // Flat ribbons have no second layer to blend behind the first.
      name: 'goat trail', transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
    })
    const t: N = attribute('trail', 'vec3') // across (m, signed), wear, half width
    const side: N = attribute('side', 'vec2') // the direction across the trail, x and z
    const lies: N = attribute('lies', 'vec3') // snow share, metres along the line, hardness (negative for the packed edge)
    // Asked for once a metre, so the soil is gone before the snow is full: none may lie on the white.
    const snow: N = smoothstep(0, 0.6, lies.x).toVar()
    const p: N = positionWorld
    // At the scale the ground's own snow is mottled by, so a hoof mark carries the same pattern.
    const coarse: N = fastNoise3(p.mul(ROCK_NOISE.fine)).toVar()
    const fine: N = fastNoise3(p.mul(3.1)).toVar()
    // Grass-blade scale (about 5 cm): the worn edge frays into the turf instead of a painted line.
    const blade: N = fastNoise3(p.mul(21)).toVar()
    const pebble: N = fastNoise3(p.mul(12.5)).toVar()
    // The tread's edge wanders and breaks into the grass; the core is packed hardest.
    const edge: N = t.z.add(fine.mul(0.06)).add(blade.mul(0.1))
    const across: N = t.x.abs()
    const tread: N = float(1).sub(smoothstep(edge.sub(0.04), edge.add(TRAIL_EDGE), across)).toVar()
    const core: N = float(1).sub(smoothstep(t.z.mul(0.2), t.z.mul(0.9), across))
    const toEye: N = p.sub(cameraPosition).length()
    const near: N = float(1).sub(smoothstep(this.reach.mul(0.7), this.reach, toEye))
    // Only closed treads carry the extra two in the wear channel. Their
    // inner edge is under the rib, with bare earth out to the ragged verge.
    const ring: N = step(1.5, t.y)
    const wear: N = t.y.sub(ring.mul(2)).min(1)
    // On the closed tread the negative hardness channel measures the
    // packed verge from this row. Threshold the meadow's fine field and
    // smaller clumps so the gaps show the actual turf beneath the ribbon.
    const verge: N = lies.z.add(1).sub(t.x).div(mineral.turfBlend).clamp(0, 1).toVar()
    const grass: N = coarse.mul(.24).add(fine.mul(.34)).add(pebble.mul(.62)).add(blade.mul(.52))
    const cell: N = shadeAt(p).xz.mul(112).floor().mod(4093).add(4093)
    const grit: N = hash(cell.x.add(cell.y.mul(257))).sub(.5)
      .mul(float(1).sub(smoothstep(8, 22, toEye))).toVar()
    const patch: N = grass.add(grit.mul(.42)).add(.49).clamp(.04, .96)
    const packed: N = smoothstep(-.04, .04, patch.sub(verge))
    const rock: N = smoothstep(0.35, 0.8, lies.z.add(fine.mul(0.15))).toVar()
    const track: N = tread.mul(wear.mul(0.8).add(0.12).min(0.92)).mul(smoothstep(-0.55, -0.2, fine.add(wear.mul(0.6))))
    const worn: N = mix(track, packed, ring)
      .mul(float(1).sub(snow)).mul(float(1).sub(rock)).toVar()
    const long: N = fastNoise3(p.mul(0.11)).toVar()
    // On rock: a rubbed streak with no edge of its own, in broken stretches a few metres long.
    const rubbed: N = float(1).sub(smoothstep(0, t.z.add(TRAIL_EDGE), across)).mul(wear).mul(rock).mul(float(1).sub(snow))
      .mul(smoothstep(-0.05, 0.5, long.mul(0.9).add(coarse.mul(0.6)).add(fine.mul(0.25)))).mul(0.34).toVar()
    // Bare earth, varying only slowly along the thread: no repeating pattern at the tread's scale.
    const soil: N = mix(this.soilDark, this.soilLight, coarse.mul(0.35).add(0.45).add(core.mul(0.15)).clamp(0, 1))
    // Stretches of stony tread every ten metres or so, between stretches of soil (coordinator, 23 Dec:
    // the bed was one flat mud colour end to end).
    const stony: N = smoothstep(0.1, 0.55, long)
    // Loose stones, toned to the local rock, never bright dots; more of them on the stony stretches.
    const stones: N = smoothstep(float(0.66).sub(stony.mul(0.16)), 0.76, pebble.add(fine.mul(0.12)).add(float(1).sub(core).mul(0.08)))
    const ground: N = mix(soil, this.scree.mul(0.8), stony.mul(0.35))
    const bare: N = mix(ground, this.scree.mul(fine.mul(0.15).add(0.9)), stones.mul(0.6))
    // On snow: one cloven mark a pace, left and right of the line in turn, no two set down alike. A worn line, however
    // pale, read as a dark band painted across clean snow under every goat (24 December 2026).
    const pace: N = lies.y.div(PACE).floor().toVar()
    const odds: N = hash(pace).toVar(), more: N = hash(pace.add(911)).toVar()
    const dx: N = t.x.sub(pace.mod(2).sub(0.5).mul(0.13)).sub(odds.sub(0.5).mul(0.05)).toVar()
    const dz: N = lies.y.sub(pace.add(0.5).mul(PACE)).sub(more.sub(0.5).mul(0.14)).toVar()
    const toes: N = float(1).sub(smoothstep(0.6, 1.25, length(vec2(dx.abs().sub(0.016).div(0.017), dz.div(0.036)))))
    const dish: N = length(vec2(dx.div(0.06), dz.div(0.07))).toVar()
    const dent: N = float(1).sub(smoothstep(0.4, 1.2, dish))
    // The followers leave fewer than the leader, and none is seen from far off.
    const imprint: N = toes.max(dent.mul(0.4)).mul(step(odds.mul(7.3).fract(), wear.mul(0.9).add(0.3)))
      .mul(float(1).sub(smoothstep(16, 34, toEye))).toVar()
    const print: N = imprint.mul(snow).toVar()
    const earth: N = mix(bare, this.soilLight, .55).mul(vec3(...mineral.drySoil))
      .mul(float(1).sub(wear.mul(.12)).add(pebble.mul(.23)).add(blade.mul(.28)).add(grit.mul(.7))
        .add(verge.mul(.53)).sub(imprint.mul(.42)).max(.12))
    // Its walls lean in toward its middle, so it is lit as a hollow in the snow.
    const inward: N = vec3(side.x, 0, side.y).mul(dx).add(vec3(side.y, 0, side.x.negate()).mul(dz)).negate().div(length(vec2(dx, dz)).max(0.004))
    const normal: N = normalize(mix(normalWorld, inward, print.mul(smoothstep(0.2, 0.8, dish)).mul(0.4))).toVar()
    m.normalNode = normalize(cameraViewMatrix.mul(vec4(normal, 0)).xyz)
    const pressed: N = zoneSnowColour(vec4(1, 0, 0, 0), normal, this.sun, coarse, coarse).mul(vec3(0.74, 0.78, 0.84))
    const mark: N = print.mul(0.8)
    const polish: N = rubbed.div(worn.add(rubbed).max(0.001)).toVar(), shown: N = worn.add(rubbed).add(mark).toVar()
    m.opacityNode = shown.mul(this.strength).mul(near)
    m.colorNode = mix(mix(mix(bare, earth, ring), this.rubbedRock, polish), pressed, mark.div(shown.max(0.001)))
    m.roughnessNode = mix(float(0.96).sub(stones.mul(0.08)), float(0.7), polish)
    m.metalnessNode = float(0)
    return m
  }

  /** Called after the ordinary trails and each late seam are both ready.
   * Use the nearest ribbon's draw and the same map the grass already reads.
   * The treads carry soil even on a rocky shelf, hence no hardGround mask. */
  wearSeams(goats?: MountainGoatsHandle) {
    if (!this.map || !goats || this.worn.size === goats.seams.size || !this.bands || (this.ribbons && !this.ribbons.done)) return
    for (const group of this.bands.plan.groups) {
      const site = goats.mineral(group)
      if (!site || this.worn.has(site)) continue
      const lines = mineralLines(site, goatTrailWidth.value)
      this.map.append(lines)
      this.worn.add(site)
      const ground = (x: number, z: number) => this.sampler.heightAt(x, z)
      // The closed line is outside the visible toe of the rock. Measure
      // that inset along each radius and allow more wear by the forefeet.
      const packedEdge = (x: number, z: number) => {
        const dx = x - site.x, dz = z - site.z, r = Math.hypot(dx, dz) || 1
        let inset = 0
        while (inset < .46) {
          const px = x - inset * dx / r, pz = z - inset * dz / r
          if (site.rock.height(px, pz) > ground(px, pz) + .014) break
          inset += .035
        }
        let nearest = Infinity
        for (const { at } of site.walks) {
          nearest = Math.min(nearest, Math.hypot(x - at.x - .35 * at.hx, z - at.z - .35 * at.hz))
        }
        const reach = mineral.hoofReach * (1 - T.MathUtils.smoothstep(nearest, .16, .92))
        return -(1 + mineral.bareEdge + reach - inset)
      }
      const patch = ribbon(lines, ground, undefined, .014, true, this.snow.at, () => 0, packedEdge)
      let nearest: Chunk | undefined, best = CHUNK * 1.25
      for (const c of this.chunks) {
        const d = Math.hypot(c.cx - site.x, c.cz - site.z)
        if (d < best) { nearest = c; best = d }
      }
      if (nearest) {
        const old = nearest.mesh.geometry
        nearest.mesh.geometry = mergeGeometries([old, patch])
        old.dispose()
        patch.dispose()
      } else {
        this.addChunk(patch, site.x, site.z)
        if (this.lastCamera) this.place(this.lastCamera)
      }
    }
  }

  /** The snow lies somewhere else: the trails ask again where they cross it. */
  snowMoved(): void { this.built = '' }

  private nearTrail(camera: T.Camera | undefined, margin = 0, arrival?: { x: number; z: number }): boolean {
    if (!camera || !this.chunkCenters.length) return false
    const size = this.sampler.data.size
    const far = goatTrailReach.value + CHUNK + margin, exit = comingOut()
    if (exit) return this.chunkCenters.some(({ cx, cz }) => wrapDistance(cx, cz, exit.x, exit.z, size) < far)
    const eye = camera.getWorldPosition(scratch)
    const eyePlaced = eye.x !== 0 || eye.y !== 0 || eye.z !== 0
    const driver = worldPeople()[0]
    const resumes = [...((globalThis as { mira?: { game?: { pendingResumes?: () => Iterable<{ p: number[] }> } } }).mira?.game?.pendingResumes?.() ?? [])]
    if (!arrival && !eyePlaced && !driver && resumes.length === 0) return false
    for (const { cx, cz } of this.chunkCenters) {
      if (arrival && wrapDistance(cx, cz, arrival.x, arrival.z, size) < far) return true
      if (eyePlaced && wrapDistance(cx, cz, eye.x, eye.z, size) < far) return true
      if (driver && wrapDistance(cx, cz, driver.x, driver.z, size) < far) return true
      for (const { p } of resumes) {
        if (wrapDistance(cx, cz, p[0], p[2], size) < far) return true
      }
    }
    return false
  }

  private settledNow(explicit?: boolean): boolean {
    if (explicit !== undefined) return explicit
    const live = (globalThis as { mira?: { game?: { landingSettled?: boolean } } }).mira?.game?.landingSettled
    if (live !== undefined) return live
    return Number.isFinite(this.inViewSince) && performance.now() - this.inViewSince >= 1000
  }

  /** Follow the goats' current bands, rebuilding the ribbon when they or the trail settings change. */
  update(goats: GoatBands | undefined, camera: T.Camera, inView = true, settled?: boolean): void {
    this.lastCamera = camera
    const strength = goatTrailStrength.value
    this.strength.value = strength
    this.reach.value = goatTrailReach.value
    const key = `${goatTrailWidth.value}|${strength > 0}|${pbrRocksActive()}`
    if (goats !== this.bands || key !== this.built) {
      this.bands = goats
      this.built = key
      this.rebuild(camera, !inView)
      return
    }
    if (this.ribbons && !this.ribbons.done) {
      // Unseen goat trails wait until landing settles, then build sequentially in short pieces; approaching builds immediately (#1512).
      if (inView) {
        if (!Number.isFinite(this.inViewSince)) this.inViewSince = performance.now()
        if (this.nearTrail(camera, 60)) this.ribbons.now()
        else if (this.settledNow(settled)) {
          void this.ribbons.queued(2, () => !this.disposed && this.settledNow(settled))
        }
      }
      return
    }
    this.place(camera)
  }

  private place(camera: T.Camera): void {
    const data = this.sampler.data, size = data.size
    const eye = camera.getWorldPosition(scratch)
    const far = goatTrailReach.value + CHUNK
    for (const c of this.chunks) {
      const x = nearestImage(c.cx, eye.x, size), z = nearestImage(c.cz, eye.z, size)
      c.mesh.position.set(x - c.cx, 0, z - c.cz)
      c.mesh.visible = this.strength.value > 0 && Math.hypot(x - eye.x, z - eye.z) < far
    }
  }

  warm(next: (label: string) => Promise<void>) {
    if (!this.ribbons || this.ribbons.done) return
    const eye = this.lastCamera?.getWorldPosition(scratch)
    const eyePlaced = !!eye && (eye.x !== 0 || eye.y !== 0 || eye.z !== 0)
    if (eyePlaced && !this.nearTrail(this.lastCamera, 0)) return
    return this.ribbons.covered(next, 'Goat trails', 2)
  }

  finishEntry(arrival?: { x: number; z: number }, goats?: MountainGoatsHandle): void { drain(this.entrySteps(arrival, goats)) }

  /** `finishEntry` in pieces, for a crossing: its exit counts then, and not where the camera stands. */
  *entrySteps(arrival?: { x: number; z: number }, goats?: MountainGoatsHandle): Generator<SliceStep, void> {
    if (!this.ribbons || this.ribbons.done) return
    const eye = this.lastCamera?.getWorldPosition(scratch)
    const eyePlaced = !!eye && (eye.x !== 0 || eye.y !== 0 || eye.z !== 0)
    // A restored vehicle or a link can land beyond the warm-up camera. The salt
    // patch needs the ordinary ribbon even if that ribbon lies out of sight.
    if ((eyePlaced || comingOut()) && !goats?.seams.size && !this.nearTrail(this.lastCamera, comingOut() ? EXIT_ROOM : 0, arrival)) return
    yield* this.ribbons.steps()
  }

  private rebuild(camera: T.Camera, defer: boolean): void {
    this.clear()
    this.inViewSince = Number.NaN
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
    this.rubbedRock.value.setHex(palette.rockLight).lerp(new T.Color(0xffffff), 0.2)
    if (!this.bands || !(goatTrailStrength.value > 0)) return
    const ground = (x: number, z: number) => this.sampler.heightAt(x, z)
    const lines = goatTrailLines(this.bands, trailLedges(data), ground, data.size, { half: goatTrailWidth.value, trees: data.trees })
    // Grass reads this map at planting. Only the drawing can wait for the shaders.
    this.map = new TrailMap(lines, data.size)
    const seen = new Set<string>()
    for (const line of lines) {
      const cx = Math.floor(line.pts[0] / CHUNK), cz = Math.floor(line.pts[1] / CHUNK), k = `${cx},${cz}`
      if (!seen.has(k)) { seen.add(k); this.chunkCenters.push({ cx: (cx + 0.5) * CHUNK, cz: (cz + 0.5) * CHUNK }) }
    }
    this.ribbons = new LateJob(this.draw(lines, ground, camera))
    if (!defer) this.ribbons.now()
  }

  private *draw(lines: TrailLine[], ground: (x: number, z: number) => number, camera: T.Camera): Generator<SliceStep, void> {
    const data = this.sampler.data
    const hard = yield* hardGroundSteps(data, ground, seaLevel(), { pbr: pbrRocksActive(), useF16: shaderF16Enabled.value, shift: seamShift.value })
    const byChunk = new Map<string, TrailLine[]>()
    for (const line of lines) {
      const cx = Math.floor(line.pts[0] / CHUNK), cz = Math.floor(line.pts[1] / CHUNK), k = `${cx},${cz}`
      let list = byChunk.get(k)
      if (!list) byChunk.set(k, list = [])
      list.push(line)
    }
    for (const [k, list] of byChunk) {
      const [cx, cz] = k.split(',').map(Number)
      const geometry = yield* ribbonSteps(list, ground, undefined, undefined, true, this.snow.at, hard)
      this.addChunk(geometry, (cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK)
      yield
    }
    this.place(camera)
  }

  private addChunk(geometry: T.BufferGeometry, cx: number, cz: number) {
    const mesh = this.spare.pop() ?? new T.Mesh(geometry, this.material)
    mesh.geometry = geometry
    mesh.name = 'goat trail'
    mesh.visible = false
    mesh.receiveShadow = true
    mesh.castShadow = false
    mesh.frustumCulled = true
    registerAcrossWater(mesh, 'above')
    this.group.add(mesh)
    this.chunks.push({ mesh, cx, cz })
  }

  private clear(): void {
    this.worn.clear()
    this.ribbons?.drop()
    this.ribbons = undefined
    this.chunkCenters = []
    for (const c of this.chunks) {
      unregisterAcrossWater(c.mesh)
      c.mesh.geometry.dispose()
      this.group.remove(c.mesh)
      this.spare.push(c.mesh)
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
    this.disposed = true
    this.clear()
    this.spare.length = 0
    for (const child of [...this.group.children]) if (child instanceof T.Mesh) child.geometry.dispose()
    this.material.dispose()
    this.group.removeFromParent()
  }
}

const scratch = new T.Vector3()

/** One zero-area, fully transparent triangle with the ribbon's attributes: a pipeline warmer. */
export function warmMesh(material: T.Material, withSide = false, withLies = false): T.Mesh {
  const g = new T.BufferGeometry()
  if (withSide) g.setAttribute('side', new T.Float32BufferAttribute([1, 0, 1, 0, 1, 0], 2))
  if (withLies) g.setAttribute('lies', new T.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3))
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
function* ribbonSteps(lines: readonly TrailLine[], ground: (x: number, z: number) => number, margin = TRAIL_EDGE + 0.2, lift = LIFT,
  withSide = false,
  snowAt?: (x: number, z: number) => number,
  hardAt: (x: number, z: number) => number = () => 0,
  packedEdge?: (x: number, z: number) => number): Generator<SliceStep, T.BufferGeometry> {
  const pos: number[] = [], nrm: number[] = [], trail: number[] = [], index: number[] = [], side: number[] = [], lies: number[] = []
  const e = 0.75
  let stepped = 0
  for (const line of lines) {
    const p = line.pts, count = p.length / 2, reach = line.half + margin
    const base = pos.length / 3
    // Every thread counts its paces from a place of its own, so two that lie together do not step alike.
    let run = (base / 3) * 1.37
    for (let i = 0; i < count; i++) {
      const a = Math.max(0, i - 1), b = Math.min(count - 1, i + 1)
      let tx = p[2 * b] - p[2 * a], tz = p[2 * b + 1] - p[2 * a + 1]
      // On a tight, uneven rim the normals to adjacent segments can cross
      // inside the strip. Radii keep both edges in the same angular order.
      if (line.centre) {
        tx = line.centre.z - p[2 * i + 1]
        tz = p[2 * i] - line.centre.x
      }
      const inv = 1 / (Math.hypot(tx, tz) || 1)
      tx *= inv; tz *= inv
      if (snowAt) {
        if (i) run += Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1])
        const share = snowAt(p[2 * i], p[2 * i + 1])
        const hard = (line.centre && packedEdge ? packedEdge : hardAt)(p[2 * i], p[2 * i + 1])
        lies.push(share, run, hard, share, run, hard, share, run, hard)
      }
      for (let s = -1; s <= 1; s++) {
        const x = p[2 * i] - tz * reach * s, z = p[2 * i + 1] + tx * reach * s
        pos.push(x, ground(x, z) + lift, z)
        const gx = (ground(x + e, z) - ground(x - e, z)) / (2 * e), gz = (ground(x, z + e) - ground(x, z - e)) / (2 * e)
        const ni = 1 / Math.sqrt(gx * gx + 1 + gz * gz)
        nrm.push(-gx * ni, ni, -gz * ni)
        // Ends taper so a line that stops does not end in a square cut.
        const end = line.centre ? 1 : Math.min(1, Math.min(i, count - 1 - i) / 3 + 0.25)
        trail.push(reach * s, (line.centre ? 2 : 0) + line.wear * end * (line.along?.[i] ?? 1), line.half)
        if (withSide) side.push(-tz, tx)
      }
      if (i) {
        const o = base + (i - 1) * 3
        for (let s = 0; s < 2; s++) index.push(o + s, o + s + 1, o + s + 3, o + s + 1, o + s + 4, o + s + 3)
      }
    }
    stepped += count
    if (stepped >= 96) { stepped = 0; yield }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3))
  g.setAttribute('trail', new T.Float32BufferAttribute(trail, 3))
  if (withSide) g.setAttribute('side', new T.Float32BufferAttribute(side, 2))
  if (snowAt) g.setAttribute('lies', new T.Float32BufferAttribute(lies, 3))
  g.setIndex(index)
  g.computeBoundingSphere()
  return g
}

export function ribbon(lines: readonly TrailLine[], ground: (x: number, z: number) => number, margin = TRAIL_EDGE + 0.2, lift = LIFT,
  /** Also store each vertex's across direction (x, z), for materials that shade the two sides apart. */
  withSide = false,
  /** Also store the share of snow drawn at each point of a line, and how far along it the point is, for hoof marks. */
  snowAt?: (x: number, z: number) => number,
  /** And how hard the ground is there, stored with it. */
  hardAt: (x: number, z: number) => number = () => 0,
  packedEdge?: (x: number, z: number) => number): T.BufferGeometry {
  return drain(ribbonSteps(lines, ground, margin, lift, withSide, snowAt, hardAt, packedEdge))
}
