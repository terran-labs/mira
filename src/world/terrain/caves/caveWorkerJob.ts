/**
 * The caves of a world, meshed in the terrain worker after its ground has been sent (#904).
 *
 * The same arithmetic as on the page (cavernVolume.ts), on a copy of the heights: the page has the
 * ones they were made from. It runs a slice at a time, so a request for another world waits one slice
 * at most, and that request ends the job. Every answer names the request it belongs to.
 */
import type { SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../generate'
import { type CavernVolume, cavernVolumeSteps, nearestCavern } from './cavernVolume'
import { adoptRealHoleState, realHoleState } from './realHoles'

/** What the worker says about the caves of request `caves`, whose world is `world`. */
export type CaveMessage = { caves: number; world: string } & (
  | { index: number; volume: CavernVolume }
  /** This one failed: the page builds it. */
  | { index: number; error: string }
  /** No more of them will come. */
  | { over: true }
)
/** The page has no more use for request `caves`. */
export interface CavesOver { kind: 'cavesOver'; caves: number }

/** Longest the worker stays deaf to other requests (ms). */
const SLICE_MS = 16

/** What the caves need of a ground, kept from before its arrays are handed to the page. */
export function keepForCaves(data: TerrainData): TerrainData {
  const kept = { ...data, heights: data.heights.slice() }
  const holes = realHoleState(data)
  // The cells they own are read by the terrain only.
  if (holes) adoptRealHoleState(kept, { owned: new Uint8Array(0), caverns: holes.caverns, skins: structuredClone([...holes.skins]) })
  return kept
}

function buffersOf(v: CavernVolume): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>()
  for (const part of [v.ground, v.rock, v.collider]) for (const a of Object.values(part) as (Float32Array | Uint32Array)[]) out.add(a.buffer as ArrayBuffer)
  return [...out]
}

export class CaveJob {
  private now: { caves: number; world: string } | null = null

  constructor(private readonly post: (message: CaveMessage, transfer?: Transferable[]) => void) {}

  /** Mesh every cave of `ground` at the far level, the one nearest the start first. */
  start(caves: number, world: string, ground: TerrainData): void {
    this.end()
    const mine = this.now = { caves, world }, steps = this.steps(mine, ground)
    const turn = () => {
      if (this.now !== mine) return
      if (steps.next().done) this.end()
      else setTimeout(turn)
    }
    setTimeout(turn)
  }

  /** Drop the job and its ground: another world is wanted, or (`caves`) that request is over. */
  end(caves?: number): void {
    const was = this.now
    if (!was || (caves !== undefined && caves !== was.caves)) return
    this.now = null
    this.post({ ...was, over: true })
  }

  private *steps(of: { caves: number; world: string }, ground: TerrainData): Generator<SliceStep, void> {
    const all = ground.caverns ?? [], first = nearestCavern(ground)
    for (const index of [...all.keys()].sort((a, b) => Number(b === first) - Number(a === first))) {
      try {
        const volume = yield* cavernVolumeSteps(ground, all[index], 2, SLICE_MS)
        this.post({ ...of, index, volume }, buffersOf(volume))
      } catch (error) { this.post({ ...of, index, error: String(error) }) }
      yield
    }
  }
}
