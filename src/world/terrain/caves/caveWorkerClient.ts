/**
 * The page's side of the caves meshed in the terrain worker (caveWorkerJob.ts, #904).
 *
 * It belongs to one ground and answers for no other, so a world that is dropped takes its caves with
 * it. It promises nothing: a cave that has not come, failed, or was asked of a worker that went quiet
 * is built on the page.
 */
import { resolvedQualityProfile } from '../../../core/quality'
import type { TerrainData } from '../generate'
import type { TerrainWorkerLike } from '../terrainWorkerClient'
import type { CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { caveDripstoneDensity, wonderLodForCurrentQuality } from './formations'
import { canGrowHall, type HallSettings, type HallStone, type HallVolume } from './formations/hallStone'
import type { CaveFull, CaveMessage, CavesFromPage, CavesOver } from './caveWorkerJob'
import { realHoleState, serializeRealHoleState } from './realHoles'

/** A worker that has said nothing at all for this long (ms) is not waited for. */
export const CAVES_SILENT_MS = 2000

function sameSettings(a?: HallSettings, b?: HallSettings): boolean {
  return a?.lod === b?.lod && a?.density === b?.density
}

let requests = 0
/** A number for the caves of one request, never used twice. */
export function nextCaveRequest(): number { return ++requests }

export class WorkerCaves {
  /** Let the first picture paint before copying heights. Entry never waits for this callback. A great cave is asked for at once: the page leaves it to the worker (#1999). */
  static afterReload(data: TerrainData, start: (ground: TerrainData) => void): void {
    if (data.caverns?.some(c => c.deep)) { start(data); return }
    if (!data.caverns?.length || typeof requestAnimationFrame === 'undefined') return
    requestAnimationFrame(() => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => start(data), { timeout: 500 })
      else setTimeout(() => start(data))
    })
  }

  /** postMessage copies the heights once. Keep the live arrays on the page and omit unrelated maps. */
  static forGround(worker: TerrainWorkerLike, data: TerrainData): WorkerCaves | null {
    const { seed, settings, size, resolution, cell, heights, layout, caverns } = data
    const empty = new Float32Array(0)
    const ground: TerrainData = {
      seed, settings, size, resolution, cell, heights, layout, caverns,
      volcanic: empty, roadDist: empty, trees: empty, roads: [], vents: [], timings: {},
      lava: { lake: null, rivers: [], pools: [] },
    }
    const holes = realHoleState(data), caves = nextCaveRequest(), far = [...(caverns ?? []).keys()].filter(i => caverns![i].deep)
    const client = new WorkerCaves(worker, caves, data, far)
    try {
      worker.postMessage({ kind: 'cavesFromPage', caves, ground, far,
        holes: holes ? { ...serializeRealHoleState(holes), owned: new Uint8Array(0) } : undefined,
      } satisfies CavesFromPage)
      return client
    } catch {
      client.stop()
      return null
    }
  }

  private readonly made = new Map<number, CavernVolume>()
  /** The caves still to come that nobody has built meanwhile. */
  private readonly coming: Set<number>
  /** At full detail: asked for and not here yet, and here. */
  private readonly asked = new Map<number, HallSettings | undefined>()
  private readonly full = new Map<number, HallVolume>()
  /** A stroke can replace a resident hall even when no vehicle is approaching it. */
  private readonly replacing = new Set<number>()
  private readonly late = new Map<number, (stone: HallStone) => void>()
  private readonly covered = new Map<number, () => void>()
  private heard = performance.now()
  private open = true

  constructor(private readonly worker: TerrainWorkerLike, private readonly caves: number, private readonly ground: TerrainData, far: Iterable<number> = ground.caverns?.keys() ?? []) {
    this.coming = new Set(far)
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
    for (const i of this.asked.keys()) if (i !== ia && i !== ib && !this.replacing.has(i) && !this.late.has(i) && !this.covered.has(i)) this.asked.delete(i)
    for (const i of this.full.keys()) if (i !== ia && i !== ib && !this.replacing.has(i)) this.full.delete(i)
    this.ask(ia)
    this.ask(ib)
  }

  /** Keep the normal full reply until the edited cave can replace the old one. */
  holdForEdit(ground: TerrainData, cave: CavernPlacement): (() => void) | undefined {
    const i = this.indexOf(ground, cave)
    if (!this.open || i < 0 || !this.settings(i)) return
    this.replacing.add(i)
    this.ask(i)
    return () => { this.replacing.delete(i) }
  }

  private settings(index: number): HallSettings | undefined {
    const density = caveDripstoneDensity.value
    return density > 0 && canGrowHall(this.ground.caverns![index]) ? { density, lod: wonderLodForCurrentQuality() } : undefined
  }

  matches(cave: CavernPlacement, settings?: HallSettings): boolean {
    const i = this.indexOf(this.ground, cave)
    return i >= 0 && sameSettings(this.settings(i), settings)
  }

  private ask(index: number): void {
    if (!this.open || index < 0 || this.full.has(index)) return
    const hall = this.settings(index)
    if (this.asked.has(index) && sameSettings(this.asked.get(index), hall)) return
    // It may have been idle until now: its silence counts from here.
    if (!this.asked.size) this.heard = performance.now()
    this.asked.set(index, hall)
    this.worker.postMessage({ kind: 'caveFull', caves: this.caves, index, hall, phone: resolvedQualityProfile() === 'mobile' } satisfies CaveFull)
  }

  /** The cover may end before a reply. Keep the request for the driver's ordinary approach. */
  underCover(cave: CavernPlacement, limit: number): Promise<void> | undefined {
    const i = this.indexOf(this.ground, cave)
    if (!this.open || i < 0 || !this.settings(i)) return
    const volume = this.full.get(i)
    if (volume && (!volume.hall || sameSettings(volume.hall, this.settings(i)))) return
    this.full.delete(i)
    this.covered.get(i)?.()
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        this.covered.delete(i)
        resolve()
      }
      const timer = setTimeout(done, limit)
      this.covered.set(i, done)
      this.ask(i)
    })
  }

  /** Direct arrivals may need the page's collision rock before the full worker reply. */
  whenHall(cave: CavernPlacement, show: (stone: HallStone) => void): () => void {
    const i = this.indexOf(this.ground, cave)
    if (!this.open || i < 0) return () => {}
    const ready = this.full.get(i)?.hall
    this.full.delete(i)
    if (ready && sameSettings(ready, this.settings(i))) {
      show(ready)
      return () => {}
    }
    this.late.set(i, show)
    this.ask(i)
    return () => { if (this.late.get(i) === show) this.late.delete(i) }
  }

  /** This cave at full detail, if it has come. */
  takeFull(ground: TerrainData, cave: CavernPlacement): HallVolume | undefined {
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
    if (ground !== this.ground || !ground.caverns) return -1
    // A distant stroke keeps the entry and its placement, but the worker owns
    // a fresh list. Resolve the retained cave in that list, never by its old slot.
    const index = ground.caverns.indexOf(cave)
    return index >= 0 ? index : ground.caverns.findIndex(c =>
      c.seed === cave.seed && c.centreX === cave.centreX && c.centreZ === cave.centreZ)
  }

  private readonly stop = (): void => {
    this.open = false
    this.coming.clear()
    this.asked.clear()
    this.late.clear()
    for (const done of this.covered.values()) done()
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
      if (said.voxel === 1) {
        const i = said.index!
        if (!this.asked.has(i) || !sameSettings(said.hall, this.asked.get(i))) return
        // Quality may change between the last physics step and this reply.
        if (!sameSettings(said.hall, this.settings(i))) { this.ask(i); return }
        this.covered.get(i)?.()
      }
      const wanted = (said.voxel === 1 ? this.asked : this.coming).delete(said.index!)
      const show = said.voxel === 1 && this.late.get(said.index!)
      if (show) {
        this.late.delete(said.index!)
        if ('volume' in said && said.volume?.hall) show(said.volume.hall)
        return
      }
      if (wanted && 'volume' in said) (said.voxel === 1 ? this.full : this.made).set(said.index!, said.volume!)
    }
  }
}
