/**
 * The page's side of the caves meshed in the terrain worker (caveWorkerJob.ts, #904).
 *
 * It belongs to one ground and answers for no other, so a world that is dropped takes its caves with
 * it. It promises nothing: a cave that has not come, failed, or was asked of a worker that went quiet
 * is built on the page.
 */
import type { TerrainData } from '../generate'
import type { TerrainWorkerLike } from '../terrainWorkerClient'
import type { CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import type { CaveMessage, CavesOver } from './caveWorkerJob'

/** A worker that has said nothing at all for this long (ms) is not waited for. */
export const CAVES_SILENT_MS = 2000

let requests = 0
/** A number for the caves of one request, never used twice. */
export function nextCaveRequest(): number { return ++requests }

export class WorkerCaves {
  private readonly made = new Map<number, CavernVolume>()
  /** The caves still to come that nobody has built meanwhile. */
  private readonly coming: Set<number>
  private heard = performance.now()
  private open = true

  constructor(private readonly worker: TerrainWorkerLike, private readonly caves: number, private readonly ground: TerrainData) {
    this.coming = new Set((ground.caverns ?? []).keys())
    worker.addEventListener('message', this.hear)
    worker.addEventListener('error', this.stop)
  }

  /** This cave at the far level, if it has come. Either way it is the page's from here on. */
  take(ground: TerrainData, cave: CavernPlacement): CavernVolume | undefined {
    const index = this.indexOf(ground, cave), volume = this.made.get(index)
    this.made.delete(index)
    this.coming.delete(index)
    return volume
  }

  /** True while this cave is worth waiting for. */
  expects(ground: TerrainData, cave: CavernPlacement): boolean {
    return this.coming.has(this.indexOf(ground, cave)) && performance.now() - this.heard < CAVES_SILENT_MS
  }

  /** The world has gone: nothing more is wanted, and the worker may let go of its ground. */
  close(): void {
    if (this.open) this.worker.postMessage({ kind: 'cavesOver', caves: this.caves } satisfies CavesOver)
    this.stop()
    this.made.clear()
  }

  private indexOf(ground: TerrainData, cave: CavernPlacement): number {
    return ground === this.ground ? ground.caverns?.indexOf(cave) ?? -1 : -1
  }

  private readonly stop = (): void => {
    this.open = false
    this.coming.clear()
    this.worker.removeEventListener('message', this.hear)
    this.worker.removeEventListener('error', this.stop)
  }

  private readonly hear = (event: Event): void => {
    // Any word at all shows it alive: it may be at work on something else.
    this.heard = performance.now()
    const said = (event as MessageEvent<Partial<CaveMessage> | undefined>).data
    if (!said || said.caves !== this.caves) return
    if ('over' in said) this.stop()
    else if ('index' in said && this.coming.delete(said.index!) && 'volume' in said) this.made.set(said.index!, said.volume!)
  }
}
