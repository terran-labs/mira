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
import type { CaveFull, CaveMessage, CavesOver } from './caveWorkerJob'

/** A worker that has said nothing at all for this long (ms) is not waited for. */
export const CAVES_SILENT_MS = 2000

let requests = 0
/** A number for the caves of one request, never used twice. */
export function nextCaveRequest(): number { return ++requests }

export class WorkerCaves {
  private readonly made = new Map<number, CavernVolume>()
  /** The caves still to come that nobody has built meanwhile. */
  private readonly coming: Set<number>
  /** At full detail: asked for and not here yet, and here. */
  private readonly asked = new Set<number>()
  private readonly full = new Map<number, CavernVolume>()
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

  /**
   * The caves wanted at full detail now, for vehicles on their way to them. Asks for each once, and
   * lets go of any other: they are megabytes each.
   */
  wantFull(ground: TerrainData, a: CavernPlacement | null, b: CavernPlacement | null): void {
    const ia = a ? this.indexOf(ground, a) : -1, ib = b ? this.indexOf(ground, b) : -1
    for (const i of this.asked) if (i !== ia && i !== ib) this.asked.delete(i)
    for (const i of this.full.keys()) if (i !== ia && i !== ib) this.full.delete(i)
    this.ask(ia)
    this.ask(ib)
  }

  private ask(index: number): void {
    if (!this.open || index < 0 || this.asked.has(index) || this.full.has(index)) return
    // It may have been idle until now: its silence counts from here.
    if (!this.asked.size) this.heard = performance.now()
    this.asked.add(index)
    this.worker.postMessage({ kind: 'caveFull', caves: this.caves, index } satisfies CaveFull)
  }

  /** This cave at full detail, if it has come. */
  takeFull(ground: TerrainData, cave: CavernPlacement): CavernVolume | undefined {
    const index = this.indexOf(ground, cave), volume = this.full.get(index)
    this.full.delete(index)
    return volume
  }

  /** True once this cave is here at full detail. */
  hasFull(ground: TerrainData, cave: CavernPlacement): boolean { return this.full.has(this.indexOf(ground, cave)) }

  /** True while this cave at full detail is here, or worth waiting for. */
  expectsFull(ground: TerrainData, cave: CavernPlacement): boolean {
    const index = this.indexOf(ground, cave)
    return this.full.has(index) || (this.asked.has(index) && performance.now() - this.heard < CAVES_SILENT_MS)
  }

  /** The world has gone: nothing more is wanted, and the worker may let go of its ground. */
  close(): void {
    if (this.open) this.worker.postMessage({ kind: 'cavesOver', caves: this.caves } satisfies CavesOver)
    this.stop()
    this.made.clear()
    this.full.clear()
  }

  private indexOf(ground: TerrainData, cave: CavernPlacement): number {
    return ground === this.ground ? ground.caverns?.indexOf(cave) ?? -1 : -1
  }

  private readonly stop = (): void => {
    this.open = false
    this.coming.clear()
    this.asked.clear()
    this.worker.removeEventListener('message', this.hear)
    this.worker.removeEventListener('error', this.stop)
  }

  private readonly hear = (event: Event): void => {
    // Any word at all shows it alive: it may be at work on something else.
    this.heard = performance.now()
    const said = (event as MessageEvent<Partial<CaveMessage> | undefined>).data
    if (!said || said.caves !== this.caves) return
    if ('over' in said) this.stop()
    else if ('index' in said) {
      // Only what is still wanted, and once.
      const wanted = (said.voxel === 1 ? this.asked : this.coming).delete(said.index!)
      if (wanted && 'volume' in said) (said.voxel === 1 ? this.full : this.made).set(said.index!, said.volume!)
    }
  }
}
