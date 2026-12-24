/**
 * How high the land's shadow stands in the drawn sky (#881), for the sky's march (sky/atmoNodes.ts).
 *
 * The ground has its own shadow map (terrainShade.ts). It lights a flat world: one sun height
 * everywhere, and a ray that climbs by the sun's pitch and a small allowance for the ground falling
 * away. The sky cannot use it. A sky ray is looked at against the land as it is DRAWN, on a sphere
 * round the camera (curve.ts), and there the straight line to the sun climbs much faster: with the
 * sun 34 degrees up, 400 m from a ridge, 766 m where the flat rule has 375 m. The flat rule's shadow
 * stood hundreds of metres too tall and drew a dark wedge across open sky beside a visible sun.
 *
 * The rule this keeps: if the sun and a patch of sky are both in view with nothing but sky between
 * them, no land shades any point on that line of sight.
 *
 * On the drawn sphere, of radius R, every line to the sun is parallel to one axis through the
 * planet's centre. Call a point's angle from that axis `a` and its distance from the centre r. Along
 * a line to the sun r sin(a) never changes and the line stays in one half plane through the axis. So
 * in each half plane the shadow is a running maximum: walking away from the sun, a point is shaded
 * when some land already passed had a greater r sin(a). There is no approximation in it, no sun
 * height and no bearing to get wrong, and each cell costs one height and one comparison. The top at
 * a place is the line from land already passed, never its own ground: sunlit ground shades none of
 * the air over it, or a camera at driving height would sit in the soft edge of a shadow nobody casts.
 *
 * Behind the camera the sun drops toward the horizon and past it, and there the planet shades itself.
 * That is the terminator's to draw (planetaryAtmo.ts), so past the camera the sun is held at the
 * height the camera sees. This only ever leaves out shade.
 *
 * The result is kept on the world's flat tile, as the sky reads it: height of the shadow's top,
 * metres. The mist reads it too (#890): `ceiling` joins it to the ground's own shadow in the last
 * few metres over the land. It depends on where the camera stands, so it is worked out again as the
 * camera moves or the sun turns, a part a frame, and the shader glides from one to the next.
 * tests/world/sky-shade-881.test.ts holds it against the drawn land.
 */
import * as THREE from 'three/webgpu'
import { float, max, min, mix, renderGroup, texture, uniform } from 'three/tsl'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { curveFactor } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { BLEND_MS_LEAST, BLEND_MS_MOST, type ShadeWork, type TerrainShade, resweepStep } from './terrainShade'

/** Cells across the tile, for the sky. A cell is under the shade's own softness on a 2 km world (atmoNodes SHAFT_SOFT). */
export const SKY_SHADE_CELLS = 128
/** Half planes round the sun's axis, and steps along each. */
const ROWS = 256, ALONG = 160
/** Rows of each kind done in one frame: a sweep takes ROWS / PLANES_A_FRAME + SKY_SHADE_CELLS / CELL_ROWS_A_FRAME frames. */
const PLANES_A_FRAME = 32, CELL_ROWS_A_FRAME = 32
/** The camera must move this far, metres along the ground, before the shade is worked out again. */
export const SKY_SHADE_MOVE = 16
/** A camera that goes this far, metres, from one frame to the next has cut, not moved: nothing to glide from. */
const SKY_SHADE_CUT = 200
/** No shadow is lower than this, metres: what no land shades. */
const NO_SHADE = -500
/** A flat world, as a sphere this large: its lines to the sun are parallel to well under a cell. */
const FLAT_RADIUS = 1e6

type Dir = { x: number; y: number; z: number }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** Mist this close over the land, metres, keeps the shadow drawn on the land under it (#890). */
export const MIST_GROUND = 12
/**
 * The top of the land's shadow in mist, metres: the drawn sky's, `air`, except in the last MIST_GROUND
 * over the land, `ground`, where the shadow the land itself wears, `flat`, reaches up into the mist lying
 * on it. The two differ under a high sun; without this, lit mist would lie on dark ground.
 */
export const mistShadeTop = (air: number, flat: number, ground: number): number => Math.max(air, Math.min(flat, ground + MIST_GROUND))

/** One working out of the sky's shade, in parts. `begin`, then `step` until it returns true. */
export function createSkyShadeSweep(cells = SKY_SHADE_CELLS) {
  const top = new Float32Array(cells * cells), table = new Float32Array(ROWS * ALONG)
  /** Sine and cosine of each step's angle from the sun, the same along every half plane. */
  const sines = new Float64Array(ALONG), cosines = new Float64Array(ALONG)
  let ground: Float32Array = top, gridCells = 1, size = 1, camX = 0, camZ = 0
  let R = 1, reach = 1, atCamera = 0, whole = true, spread = Math.PI, from = 0, alongStep = 1
  const s = { x: 0, y: 1, z: 0 }, e1 = { x: 1, y: 0, z: 0 }, e2 = { x: 0, y: 0, z: 1 }
  let row = 0, highest = NO_SHADE

  /** The land's height at a place on the wrapping tile. */
  const land = (x: number, z: number): number => {
    const u = (x / size + 0.5) * gridCells - 0.5, v = (z / size + 0.5) * gridCells - 0.5
    const iu = Math.floor(u), iv = Math.floor(v), fu = u - iu, fv = v - iv
    const i0 = iu - gridCells * Math.floor(iu / gridCells), j0 = iv - gridCells * Math.floor(iv / gridCells)
    const i1 = i0 + 1 === gridCells ? 0 : i0 + 1, j1 = j0 + 1 === gridCells ? 0 : j0 + 1
    const a = ground[j0 * gridCells + i0], b = ground[j0 * gridCells + i1], c = ground[j1 * gridCells + i0], d = ground[j1 * gridCells + i1]
    return (a + (b - a) * fu) * (1 - fv) + (c + (d - c) * fu) * fv
  }

  /** The shadow's top along one half plane, from the sun's side outward. */
  const plane = (j: number) => {
    const beta = whole ? (j / ROWS) * 2 * Math.PI - Math.PI : ((j / (ROWS - 1)) * 2 - 1) * spread
    const cb = Math.cos(beta), sb = Math.sin(beta)
    const ex = cb * e1.x + sb * e2.x, ey = cb * e1.y + sb * e2.y, ez = cb * e1.z + sb * e2.z
    const cosE = Math.max(1e-4, Math.sin(atCamera))
    let most = 0, blockR = 0, blockA = 0
    for (let i = 0; i < ALONG; i++) {
      const a = from + i * alongStep, sa = sines[i], ca = cosines[i]
      const nx = ca * s.x + sa * ex, ny = ca * s.y + sa * ey, nz = ca * s.z + sa * ez
      const across = Math.sqrt(nx * nx + nz * nz), t = Math.atan2(across, ny)
      let r = 0
      // The land is drawn within half a tile of the camera; past that there is only the smooth sphere.
      if (t <= reach) { const k = across > 1e-9 ? R * t / across : R; r = R + land(camX + nx * k, camZ + nz * k) }
      let shade: number
      if (a <= atCamera) {
        const rs = r * sa
        shade = sa > 1e-6 ? most / sa : 0
        if (rs >= most) { most = rs; blockR = r; blockA = a }
      } else {
        // The sun held at the camera's height: the line from here climbs at that height, over ground that curves away.
        const turn = Math.PI / 2 - atCamera + a - blockA
        shade = turn < Math.PI / 2 ? blockR * Math.cos(turn) / cosE : 0
        if (r >= shade) { blockR = r; blockA = a }
      }
      table[j * ALONG + i] = Math.max(NO_SHADE, shade - R)
    }
  }

  /** One row of the tile, read back from the half planes. */
  const tileRow = (j: number) => {
    const half = size / 2, cell = size / cells
    let dz = (j + 0.5) * cell - half - camZ
    dz -= size * Math.round(dz / size)
    for (let i = 0; i < cells; i++) {
      let dx = (i + 0.5) * cell - half - camX
      dx -= size * Math.round(dx / size)
      const d = Math.sqrt(dx * dx + dz * dz), t = Math.min(Math.PI, d / R), k = d > 1e-9 ? Math.sin(t) / d : 0
      const nx = dx * k, ny = Math.cos(t), nz = dz * k
      const x = nx * e1.x + ny * e1.y + nz * e1.z, y = nx * e2.x + ny * e2.y + nz * e2.z
      const a = Math.atan2(Math.sqrt(x * x + y * y), nx * s.x + ny * s.y + nz * s.z), beta = Math.atan2(y, x)
      const u = Math.min(ALONG - 1.001, Math.max(0, (a - from) / alongStep))
      const v = whole ? ((beta + Math.PI) / (2 * Math.PI)) * ROWS : Math.min(ROWS - 1.001, Math.max(0, (beta / spread + 1) / 2 * (ROWS - 1)))
      const iu = Math.floor(u), fu = u - iu, fv = v - Math.floor(v)
      const j0 = (Math.floor(v) % ROWS) * ALONG + iu, j1 = ((Math.floor(v) + 1) % ROWS) * ALONG + iu
      const h = (table[j0] + (table[j0 + 1] - table[j0]) * fu) * (1 - fv) + (table[j1] + (table[j1 + 1] - table[j1]) * fu) * fv
      top[j * cells + i] = h
      if (h > highest) highest = h
    }
  }

  return {
    /** Shadow top at each cell's centre, metres, once done. */
    top,
    get highest() { return highest },
    /** `light` is toward the sun, `heights` the land at cell centres (terrainShade sampleShadeGround), `invRadius` 1 / the drawn radius. */
    begin(heights: Float32Array, heightCells: number, worldSize: number, light: Dir, x: number, z: number, invRadius: number) {
      ground = heights; gridCells = heightCells; size = worldSize; camX = x; camZ = z
      R = invRadius > 1 / FLAT_RADIUS ? 1 / invRadius : FLAT_RADIUS
      const l = Math.hypot(light.x, light.y, light.z) || 1
      s.x = light.x / l; s.y = light.y / l; s.z = light.z / l
      const flat = Math.hypot(s.x, s.z)
      atCamera = Math.atan2(flat, s.y)
      // The camera stands in the half plane beta 0. Under a sun straight overhead any will do.
      if (flat > 1e-6) { e1.x = -s.x * s.y / flat; e1.y = flat; e1.z = -s.z * s.y / flat } else { e1.x = 1; e1.y = 0; e1.z = 0 }
      e2.x = s.y * e1.z - s.z * e1.y; e2.y = s.z * e1.x - s.x * e1.z; e2.z = s.x * e1.y - s.y * e1.x
      reach = Math.min(3, size / 2 / R)
      // Only the half planes and angles the drawn land lies in: all of them once it reaches round the axis.
      whole = reach >= Math.min(atCamera, Math.PI - atCamera)
      spread = whole ? Math.PI : Math.asin(Math.min(1, Math.sin(reach) / Math.sin(atCamera)))
      from = Math.max(0, atCamera - reach)
      alongStep = (Math.min(Math.PI, atCamera + reach) - from) / (ALONG - 1)
      for (let i = 0; i < ALONG; i++) { sines[i] = Math.sin(from + i * alongStep); cosines[i] = Math.cos(from + i * alongStep) }
      row = 0; highest = NO_SHADE
    },
    /** One frame's part of the work. True when it is done. */
    step(): boolean {
      if (row < ROWS) { for (const end = Math.min(ROWS, row + PLANES_A_FRAME); row < end; row++) plane(row); return false }
      for (const end = Math.min(ROWS + cells, row + CELL_ROWS_A_FRAME); row < end; row++) tileRow(row - ROWS)
      return row >= ROWS + cells
    },
  }
}

export interface SkyShade {
  /** Red: the shadow's top at the working out before. Green: at the latest. Blue: the land, or the sea over it. Metres, on the flat tile. */
  readonly texture: THREE.DataTexture
  /** Where between the two the shadow is now, 0 to 1. */
  readonly blend: number
  /** The highest shadow in either. */
  readonly highest: number
  /** The same, for a shader. */
  readonly highestU: N
  /** The shadow's top in mist over a point of the flat world now (mistShadeTop); `flat` is the ground map's there. One texture read. */
  ceiling(world: N, flat: N): N
  /** The height of the land, or the sea over it, under a point of the flat world. One texture read. */
  land(world: N): N
  /** Set by lit mist each frame it is drawn, so the shade is kept up where the sky does not read it. Cleared by Environment. */
  wanted: boolean
  /** Times worked out so far, and what it has cost on the main thread. */
  readonly sweeps: number
  readonly work: Readonly<ShadeWork>
  /** Once a frame while the sky reads it. Cheap when nothing has moved. */
  refresh(sun: Dir, camX: number, camZ: number, immediate?: boolean): void
  dispose(): void
}

export function createSkyShade(terrain: { readonly size: number }, land: Pick<TerrainShade, 'heights'>): SkyShade {
  const cells = SKY_SHADE_CELLS, count = cells * cells
  const data = new Uint16Array(count * 4)
  const tex = new THREE.DataTexture(data, cells, cells, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.name = 'Sky shade height'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  stampSwappableTexture(tex)
  const sweep = createSkyShadeSweep(cells), half = THREE.DataUtils.toHalfFloat
  const dir = new THREE.Vector3(), swept = new THREE.Vector3(), aim = new THREE.Vector3()
  const work: ShadeWork = { ms: 0, frames: 0, most: 0 }
  let sweptX = 0, sweptZ = 0, aimX = 0, aimZ = 0, lastX = NaN, lastZ = NaN, curve = -1, version = -1, seaDrawn = NaN, sweeps = 0
  let busy = false, done = false, startedAt = -Infinity, blendFrom = -Infinity, blendMs = BLEND_MS_LEAST, blend = 1
  let before = NO_SHADE, latest = NO_SHADE

  /** Show what is worked out: the glide starts from the one before. `whole` shows it at once. */
  const show = (now: number, whole: boolean) => {
    for (let i = 0; i < count; i++) {
      const h = half(sweep.top[i])
      data[i * 4] = whole ? h : data[i * 4 + 1]
      data[i * 4 + 1] = h
    }
    before = whole ? sweep.highest : latest; latest = sweep.highest
    tex.needsUpdate = true
    swept.copy(aim); sweptX = aimX; sweptZ = aimZ; sweeps++
    busy = done = false
    blendFrom = now; blend = whole ? 1 : 0
  }
  /** The land or the sea under each cell: the mean of the finer grid's cells in it. */
  const writeLand = (heights: Float32Array, across: number) => {
    const wide = Math.max(1, Math.floor(across / cells)), sea = seaLevel()
    seaDrawn = sea
    for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
      const i0 = Math.floor(i * across / cells), j0 = Math.floor(j * across / cells)
      let sum = 0
      for (let b = 0; b < wide; b++) for (let a = 0; a < wide; a++) sum += heights[(j0 + b) * across + i0 + a]
      data[(j * cells + i) * 4 + 2] = half(Math.max(sea, sum / (wide * wide)))
    }
  }
  const map = texture(tex) as N
  const cellAt = (world: N): N => map.sample(world.xz.mul(invSizeU).add(0.5)).level(float(0))
  const invSizeU = uniform(1 / 2048).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1, terrain.size)) as N
  const blendU = uniform(1).setGroup(renderGroup).onRenderUpdate(() => blend) as N
  const highestU = uniform(NO_SHADE).setGroup(renderGroup).onRenderUpdate(() => Math.max(before, latest)) as N
  const begin = (now: number, x: number, z: number, heights: Float32Array, across: number) => {
    aim.copy(dir); aimX = x; aimZ = z; startedAt = now
    sweep.begin(heights, across, terrain.size, aim, x, z, curve)
    busy = true; done = false
  }
  /** Metres over the ground, the short way round the wrapping world. */
  const apart = (dx: number, dz: number) => Math.hypot(dx - terrain.size * Math.round(dx / terrain.size), dz - terrain.size * Math.round(dz / terrain.size))
  const tally = (from: number) => { const ms = performance.now() - from; work.ms += ms; work.frames++; if (ms > work.most) work.most = ms }

  return {
    texture: tex,
    get blend() { return blend },
    get highest() { return Math.max(before, latest) },
    get sweeps() { return sweeps },
    work,
    highestU,
    wanted: false,
    land: (world: N): N => cellAt(world).b,
    ceiling(world: N, flat: N): N {
      const cell = cellAt(world).toVar() as N
      return max(mix(cell.r, cell.g, blendU), min(flat, cell.b.add(MIST_GROUND)))
    },
    refresh(sun, camX, camZ, immediate = false) {
      if (!(terrain.size > 0) || !Number.isFinite(camX + camZ) || !(Math.hypot(sun.x, sun.y, sun.z) > 1e-6)) return
      dir.set(sun.x, sun.y, sun.z).normalize()
      const now = performance.now(), ground = land.heights(), curveNow = curveFactor()
      const moved = apart(camX - sweptX, camZ - sweptZ)
      // A fast jet gets this far from the last sweep without cutting: only a jump since the last frame is worked out whole.
      const cut = !(apart(camX - lastX, camZ - lastZ) <= SKY_SHADE_CUT)
      lastX = camX; lastZ = camZ
      if (immediate || ground.version !== version || curveNow !== curve || cut) {
        if (ground.version !== version) writeLand(ground.data, ground.cells)
        version = ground.version; curve = curveNow
        begin(now, camX, camZ, ground.data, ground.cells)
        while (!sweep.step());
        show(now, true); tally(now)
        return
      }
      // The sea was moved and has come to rest: the shore is somewhere else.
      if (seaLevel() !== seaDrawn && seaSettled()) { writeLand(ground.data, ground.cells); tex.needsUpdate = true; tally(now) }
      if (blend < 1) blend = Math.min(1, Math.max(0, (now - blendFrom) / blendMs))
      if (!busy) {
        const step = resweepStep(dir.y), turned = dir.dot(swept) < Math.cos((step.degrees * Math.PI) / 180) && now - startedAt >= step.ms
        if (!turned && moved < SKY_SHADE_MOVE) return
        // The glide takes as long as this one took to come due, so it arrives as the next is ready. A camera
        // that outran the last one gets a shorter glide, or each would run later than the one before.
        blendMs = Math.min(BLEND_MS_MOST, Math.max(BLEND_MS_LEAST, (now - startedAt) * Math.min(1, SKY_SHADE_MOVE / Math.max(moved, 1e-3))))
        begin(now, camX, camZ, ground.data, ground.cells)
      }
      if (!done) { done = sweep.step(); tally(now) } else if (blend >= 1) { show(now, false); tally(now) }
    },
    dispose() { deferTextureDispose(tex) },
  }
}
