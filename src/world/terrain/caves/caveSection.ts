/**
 * The measured size of each cave, for anything that wants to respond to its shape without meshing it:
 * the cave's sound (a low wide slot is close and wet, a tall cleft rings), a field guide, a map.
 * Read only. Every number comes from the placement the cave was cut from; nothing is stored.
 */
import { centreline, isSpringOutlet, toLocal, type CavernPlacement } from './cavernShape'

/** Dimensions in metres. */
export interface CaveSection {
  /** Bank to bank across the passage. */
  width: number
  /** Floor to the highest part of the roof over the passage. */
  height: number
  /** From the mouth to the back wall. */
  length: number
  /** The room at the back, 0 when there is none. */
  chamberWidth: number
  chamberHeight: number
  /** A joint has opened the roof to the sky somewhere along the passage. */
  skylit: boolean
  /** A stream runs through it. */
  wet: boolean
}

export function caveSectionOf(c: CavernPlacement): CaveSection {
  const rock = c.springSurvey
  const wet = isSpringOutlet(c)
  return {
    width: rock ? rock.slotLeft + rock.slotRight : c.tunnelHalf * 2,
    height: rock ? Math.max(rock.slotHeight, rock.jointTop) : c.tunnelHeight,
    length: Math.max(0, c.length + c.chamberLong - c.portal),
    chamberWidth: c.chamberLong > 0 ? c.chamberWide * 2 : 0,
    chamberHeight: c.chamberLong > 0 ? c.chamberHeight : 0,
    // A cleft taller than the surveyed room under the hill comes out through it (springSection.ts).
    skylit: (c.skylights?.length ?? 0) > 0 || (rock ? rock.jointTop > rock.slotHeight + 6 : false),
    wet,
  }
}

/**
 * The cave a point on the map stands in, with how far in it is: 0 at the mouth, 1 at the back wall.
 * Null outside every cave. Side galleries count as their parent cave.
 */
export function caveSectionAt(
  caverns: readonly CavernPlacement[] | undefined, x: number, z: number,
): { cave: CavernPlacement; section: CaveSection; depth: number } | null {
  if (!caverns) return null
  const local = { s: 0, t: 0 }
  for (const c of caverns) {
    if (Math.hypot(x - c.centreX, z - c.centreZ) > c.clearRadius) continue
    toLocal(c, x, z, local)
    const end = c.length + c.chamberLong
    if (local.s < c.portal || local.s > end) continue
    const half = Math.max(c.tunnelHalf, local.s > c.length - c.chamberLong ? c.chamberWide : 0) + 1
    if (Math.abs(local.t - centreline(c, Math.min(c.length, local.s))) > half) continue
    return { cave: c, section: caveSectionOf(c), depth: (local.s - c.portal) / Math.max(1, end - c.portal) }
  }
  return null
}
