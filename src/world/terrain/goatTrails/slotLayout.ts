/**
 * Joint slots (#820, fissure option A): the narrow open cracks granite carries along its vertical
 * joints, laid out across bare rock and shelf floors. The owner, 23 December 2026, asked for
 * "little goat trails and fissures and shelves and things to explore" on the ordinary granite
 * hillside.
 *
 * Granite cracks in sets. Each world has two vertical joint sets, seeded: the first at a seeded
 * strike, the second at about 80 degrees to it, the same geometry the large talus blocks show
 * (#821). Along each joint line the rock opens in short slots, offset a little from one another
 * (en echelon), only where the ground is bare rock: slopes too steep for grass, and shelf floors.
 *
 * Look only. A slot is at most SLOT_MAX_WIDTH wide, narrower than any wheel can drop into (a 0.45 m
 * wheel over a 0.3 m slot sinks 2.6 cm), and nothing here moves the ground or touches a collider,
 * so saved worlds get them too.
 *
 * Pure and chunked: a chunk's slots depend only on the world and the chunk, so any order of
 * building gives the same slots. No renderer imports (JointSlots.ts draws them).
 */
import { hash2, subSeed } from '../noise'
import type { TrailLine } from './lines'

/** The widest a slot opens, metres: below the width a wheel can drop into. */
export const SLOT_MAX_WIDTH = 0.3
/** The narrowest slot opening, metres: narrower reads as a hairline from a driver's eye. */
const SLOT_MIN_WIDTH = 0.2
/** Share of each joint's stretches that open into a slot. */
const SLOT_SHARE = 0.28
/** Side of a chunk, metres. */
export const SLOT_CHUNK = 64
/** Joint spacing in each set, metres, and the length of the stretch each slot may occupy. */
const SPACING = [8.5, 12.5]
const STRETCH = 11
/** Steepest ground grass grows on (normal y); steeper is bare rock. */
const BARE_ROCK_NY = 0.84
const STEP = 0.5

export interface SlotWorld {
  seed: number
  ground: (x: number, z: number) => number
  /** True where the ground is a shelf floor (bare cut granite) whatever its slope. */
  shelfFloor?: (x: number, z: number) => boolean
  /** True where no slot may be drawn: roads, water, pads. */
  blocked?: (x: number, z: number) => boolean
}

const unit = (h: number) => h / 4294967296

/** The two joint directions of a world, as unit x, z. */
export function jointSets(seed: number): [{ x: number; z: number }, { x: number; z: number }] {
  const s = subSeed(seed, 8203)
  const a = unit(hash2(1, 2, s)) * Math.PI * 2, b = a + 1.25 + unit(hash2(3, 4, s)) * 0.3
  return [{ x: Math.cos(a), z: Math.sin(a) }, { x: Math.cos(b), z: Math.sin(b) }]
}

function bareRock(w: SlotWorld, x: number, z: number): boolean {
  if (w.blocked?.(x, z)) return false
  if (w.shelfFloor?.(x, z)) return true
  const e = 0.75
  const gx = (w.ground(x + e, z) - w.ground(x - e, z)) / (2 * e), gz = (w.ground(x, z + e) - w.ground(x, z - e)) / (2 * e)
  return 1 / Math.sqrt(gx * gx + 1 + gz * gz) < BARE_ROCK_NY
}

/**
 * The slots whose middles fall in chunk (cx, cz), as thin lines: `half` is half the slot's open
 * width and `wear` how dark it reads (1 for an open slot).
 */
export function slotsInChunk(w: SlotWorld, cx: number, cz: number): TrailLine[] {
  const out: TrailLine[] = []
  const x0 = cx * SLOT_CHUNK, z0 = cz * SLOT_CHUNK, x1 = x0 + SLOT_CHUNK, z1 = z0 + SLOT_CHUNK
  const sets = jointSets(w.seed), s = subSeed(w.seed, 8204)
  sets.forEach((dir, k) => {
    const nx = -dir.z, nz = dir.x, gap = SPACING[k]
    // The range of joint lines and of positions along them that can reach this chunk.
    const corners = [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]
    const across = corners.map(([x, z]) => x * nx + z * nz), along = corners.map(([x, z]) => x * dir.x + z * dir.z)
    const j0 = Math.floor(Math.min(...across) / gap) - 1, j1 = Math.ceil(Math.max(...across) / gap) + 1
    const t0 = Math.floor(Math.min(...along) / STRETCH) - 1, t1 = Math.ceil(Math.max(...along) / STRETCH) + 1
    for (let j = j0; j <= j1; j++) {
      // Joints are not evenly spaced: each line sits a little off its place in the set.
      const offset = (j + 0.35 * (unit(hash2(j, k, s)) - 0.5)) * gap
      for (let t = t0; t <= t1; t++) {
        // Few and open rather than many hairlines (coordinator review, 23 December 2026): about one
        // stretch in four along a joint carries a slot.
        if (unit(hash2(j * 7919 + t, k + 11, s)) > SLOT_SHARE) continue
        const len = 1.5 + unit(hash2(t, j, s + k)) * 4.5
        const start = t * STRETCH + unit(hash2(t + 3, j - 5, s)) * (STRETCH - len)
        const shift = (unit(hash2(t - 7, j + 2, s)) - 0.5) * 0.8 // en echelon
        const mid = start + len / 2
        const mx = dir.x * mid + nx * (offset + shift), mz = dir.z * mid + nz * (offset + shift)
        if (mx < x0 || mx >= x1 || mz < z0 || mz >= z1) continue
        const half = (SLOT_MIN_WIDTH + unit(hash2(j, t, s + 9)) * (SLOT_MAX_WIDTH - SLOT_MIN_WIDTH)) / 2
        // Keep the runs of the slot that lie on bare rock.
        let run: number[] = []
        const flush = () => {
          if (run.length >= 6) out.push({ pts: Float32Array.from(run), wear: 1, half })
          run = []
        }
        for (let u = start; u <= start + len + 1e-6; u += STEP) {
          const wob = 0.12 * Math.sin(u * 1.3 + j) + 0.06 * Math.sin(u * 3.7 + 2 * j + k)
          const x = dir.x * u + nx * (offset + shift + wob), z = dir.z * u + nz * (offset + shift + wob)
          if (bareRock(w, x, z)) run.push(x, z)
          else flush()
        }
        flush()
      }
    }
  })
  return out
}
