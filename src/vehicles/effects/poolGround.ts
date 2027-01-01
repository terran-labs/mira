/**
 * What the ground under the headlights' patches was last found to be (#1549).
 *
 * A patch stands on the corners of the terrain's own grid, so a car asks about the same places frame after frame: a lamp under
 * water about 1,936 of them, which was nearly all that the patches cost. Here each place is asked once and kept, and a moving
 * car asks only about the rows it comes to.
 *
 * - Kept: whether there is water or lava, what the ground is made of, and the level of deep water.
 * - Asked every frame: the waves over shallow water, because the shoreline follows them, and over lava, which the light lies on.
 * - The drawn height is kept only while the camera stands still: away from it the ground is drawn coarser, and blends as it moves.
 * - A place off the grid, such as the lamp's own, is asked every time.
 *
 * It has a fixed size. A place has one slot by its grid numbers, wrapped every 256 half cells, so driving round the world takes
 * no more room, and nothing is allocated after the first lit night. It empties for another world, for changed ground, when the
 * world's seam moves the grid and when the sea changes its level. While patches are laid, one place in 64 is asked again each
 * frame all the same, so a change nobody announces is right within a second.
 */
import { WAVE_MAX_AMPLITUDE } from '../../../shared/water/waves'
import type { Terrain } from '../../world/Terrain'
import type { SurfaceKind } from '../../world/terrain/surface'

/** Places along one side of the store. */
const SIDE = 256, SLOTS = SIDE * SIDE
/**
 * Metres of water at rest above ground that stays well under in the deepest trough. A patch only asks whether its ground is
 * under water, and the light changes over the first 40 cm below the surface, so the waves do not matter there.
 */
export const DEEP_WATER = WAVE_MAX_AMPLITUDE + 1
/** The camera stands still while it moves less than this (m). */
export const EYE_STILL = 0.01
const KINDS = [null, 'water', 'lava'] as const
const EMPTY = -0x80000000

export class PoolGround {
  /** What `sample` found: the drawn ground, the liquid over it (or -Infinity) and its kind. */
  ground = 0
  liquid = -Infinity
  kind: 'water' | 'lava' | null = null
  /** Places asked of the terrain since the start, for checks. */
  asked = 0
  private terrain: Terrain | null = null
  private epoch = NaN
  private cell = NaN
  private perMetre = 1
  private eyeX = NaN
  private eyeZ = NaN
  private view = 0
  private turn = 0
  /** The place's grid numbers; `EMPTY` for a free slot. */
  private readonly x = new Int32Array(SLOTS).fill(EMPTY)
  private readonly z = new Int32Array(SLOTS)
  private readonly height = new Float32Array(SLOTS)
  /** Of deep water, its level at rest. NaN: ask. */
  private readonly level = new Float32Array(SLOTS)
  private readonly seen = new Uint32Array(SLOTS)
  private readonly wet = new Uint8Array(SLOTS)
  /** Index into `surfaces`, 0 while unknown. */
  private readonly made = new Uint8Array(SLOTS)
  private readonly surfaces: (SurfaceKind | '')[] = ['']

  /**
   * Once a frame, before the patches are laid. `epoch` is another number after every change of the ground or the sea. False where
   * the ground itself moves, on a sea with drifting ice, or where the terrain does not say: there nothing is kept.
   */
  frame(terrain: Terrain, epoch: number, cell: number, eyeX: number, eyeZ: number): boolean {
    if (terrain.iceSurfaceLevel !== -Infinity || !terrain.liquidKindAt || !terrain.liquidHeightAt || !terrain.surfaceAt) { this.epoch = NaN; return false }
    if (terrain !== this.terrain || epoch !== this.epoch || cell !== this.cell) {
      this.terrain = terrain; this.epoch = epoch; this.cell = cell
      this.perMetre = 2 / cell // a patch on steep ground stands on half cells
      this.x.fill(EMPTY)
    }
    if (!(Math.abs(eyeX - this.eyeX) < EYE_STILL && Math.abs(eyeZ - this.eyeZ) < EYE_STILL)) { this.eyeX = eyeX; this.eyeZ = eyeZ; this.view++ }
    this.turn = (this.turn + 1) & 63
    return true
  }

  /** The drawn ground and the liquid at a place, into `ground`, `liquid` and `kind`. */
  sample(x: number, z: number): void {
    const t = this.terrain!, gx = Math.round(x * this.perMetre), gz = Math.round(z * this.perMetre)
    if (gx !== x * this.perMetre || gz !== z * this.perMetre) {
      this.asked++
      this.kind = t.liquidKindAt!(x, z)
      this.ground = t.renderHeightAt?.(x, z) ?? t.heightAt(x, z)
      this.liquid = this.kind === null ? -Infinity : t.liquidHeightAt!(x, z)
      return
    }
    const i = slotOf(gx, gz)
    // Math.imul spreads the 64 turns evenly over neighbours.
    if (this.x[i] !== gx || this.z[i] !== gz || Math.imul(i, 0x9e3779b1) >>> 26 === this.turn) {
      this.asked++
      const kind = t.liquidKindAt!(x, z), drawn = t.renderHeightAt?.(x, z) ?? t.heightAt(x, z)
      const rest = kind === 'water' ? t.liquidLevelAt?.(x, z) ?? NaN : NaN
      this.x[i] = gx; this.z[i] = gz
      this.height[i] = drawn; this.seen[i] = this.view
      this.wet[i] = kind === null ? 0 : kind === 'water' ? 1 : 2
      this.level[i] = rest - drawn > DEEP_WATER ? rest : NaN
      this.made[i] = 0
    } else if (this.seen[i] !== this.view) {
      this.height[i] = t.renderHeightAt?.(x, z) ?? t.heightAt(x, z); this.seen[i] = this.view
    }
    const level = this.level[i]
    this.ground = this.height[i]
    this.kind = KINDS[this.wet[i]]
    this.liquid = this.kind === null ? -Infinity : Number.isNaN(level) ? t.liquidHeightAt!(x, z) : level
  }

  /** What the ground is made of there. */
  surface(x: number, z: number): SurfaceKind {
    const t = this.terrain!, gx = Math.round(x * this.perMetre), gz = Math.round(z * this.perMetre), i = slotOf(gx, gz)
    if (gx !== x * this.perMetre || gz !== z * this.perMetre || this.x[i] !== gx || this.z[i] !== gz) return t.surfaceAt!(x, z)
    if (this.made[i] === 0) {
      const kind = t.surfaceAt!(x, z), k = this.surfaces.indexOf(kind)
      this.made[i] = k < 0 ? this.surfaces.push(kind) - 1 : k
    }
    return this.surfaces[this.made[i]] as SurfaceKind
  }
}

function slotOf(gx: number, gz: number): number { return (gz & (SIDE - 1)) * SIDE + (gx & (SIDE - 1)) }
