/**
 * The caves of a world, meshed in the terrain worker after its ground has been sent (#904).
 *
 * The same arithmetic as on the page (cavernVolume.ts), on a copy of the heights: the page has the
 * ones they were made from. It runs a slice at a time, so a request for another world waits one slice
 * at most, and that request ends the job. Every answer names the request it belongs to. The copy stays
 * for as long as the world does, for the caves a vehicle comes up to.
 */
import type { SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../generate'
import { type CavernVolume, cavernVolumeSteps, nearestCavern, nearVoxel } from './cavernVolume'
import { growHallStone, hallBuffers, type HallSettings, type HallVolume } from './formations/hallStone'
import { openQuartz } from './formations/quartzPocket'
import { adoptRealHoleState, realHoleState, type SerializedRealHoleState } from './realHoles'

/** Metres to a voxel: 1 at full detail, 2 at the far level. */
export type CaveVoxel = 1 | 2
/** What the worker says about the caves of request `caves`, whose world is `world`. */
export type CaveMessage = { caves: number; world: string } & (
  | { index: number; voxel: CaveVoxel; hall?: HallSettings; volume: HallVolume }
  /** This one failed: the page builds it. */
  | { index: number; voxel: CaveVoxel; hall?: HallSettings; error: string }
  /** Still at work. */
  | { working: true }
  /** No more of them will come. */
  | { over: true }
)
/** The page has no more use for request `caves`. */
export interface CavesOver { kind: 'cavesOver'; caves: number }

/** On a reload the page already has the ground. Its openings live in a separate weak map. */
export interface CavesFromPage {
  kind: 'cavesFromPage'
  caves: number
  ground: TerrainData
  holes?: SerializedRealHoleState
}

/** A vehicle is on its way to this cave: mesh it at full detail. */
export interface CaveFull { kind: 'caveFull'; caves: number; index: number; hall?: HallSettings }

/** Longest the worker stays deaf to other requests (ms). */
const SLICE_MS = 16
/** At work on one cave for this long (ms), it says so (CAVES_SILENT_MS, caveWorkerClient.ts). */
const WORD_MS = 400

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

interface World {
  caves: number
  world: string
  ground: TerrainData
  /** Caves still to mesh, by index: at full detail for a vehicle on its way, then all at the far level. */
  full: { index: number; hall?: HallSettings }[]
  far: number[]
}

/** The caves of one world at a time. It keeps that world's ground until the world is over. */
export class CaveJob {
  private now: World | null = null
  private running = false
  private spoke = 0

  constructor(private readonly post: (message: CaveMessage, transfer?: Transferable[]) => void) {}

  fromPage({ caves, ground, holes }: CavesFromPage): void {
    this.end()
    if (holes) adoptRealHoleState(ground, holes)
    const world = 'reload:' + caves
    // The page has the far level in hand. Wait for a vehicle to request the first close one.
    this.now = { caves, world, ground, full: [], far: [] }
    this.post({ caves, world, working: true })
  }

  /** Mesh every cave of `ground` at the far level, the one nearest the start first. */
  start(caves: number, world: string, ground: TerrainData): void {
    this.end()
    const first = nearestCavern(ground)
    const far = [...(ground.caverns ?? []).keys()].sort((a, b) => Number(b === first) - Number(a === first))
    this.now = { caves, world, ground, full: [], far }
    this.run()
  }

  /** Mesh this cave at full detail, before any other still waiting. */
  full(caves: number, index: number, hall?: HallSettings): void {
    const world = this.now
    if (!world || world.caves !== caves || !world.ground.caverns?.[index]) return
    const queued = world.full.find(q => q.index === index)
    if (queued) queued.hall = hall
    else world.full.push({ index, hall })
    this.run()
  }

  /** Drop the world and its ground: another one is wanted, or (`caves`) that request is over. */
  end(caves?: number): void {
    const was = this.now
    if (!was || (caves !== undefined && caves !== was.caves)) return
    this.now = null
    this.running = false
    this.post({ caves: was.caves, world: was.world, over: true })
  }

  private run(): void {
    if (this.running || !this.now) return
    this.running = true
    const world = this.now, steps = this.steps(world)
    const turn = () => {
      if (this.now !== world) return
      if (steps.next().done) { this.running = false; return }
      if (performance.now() - this.spoke > WORD_MS) this.say(world, { working: true })
      setTimeout(turn)
    }
    setTimeout(turn)
  }

  private say(of: World, what: { index: number; voxel: CaveVoxel; hall?: HallSettings; volume: HallVolume } | { index: number; voxel: CaveVoxel; hall?: HallSettings; error: string } | { working: true }, transfer?: Transferable[]): void {
    this.spoke = performance.now()
    this.post({ caves: of.caves, world: of.world, ...what }, transfer)
  }

  private *steps(world: World): Generator<SliceStep, void> {
    while (world.full.length || world.far.length) {
      const request = world.full.shift()
      const voxel: CaveVoxel = request ? 1 : 2, index = request?.index ?? world.far.shift()!
      try {
        const cave = world.ground.caverns![index]
        // The queue uses 1 for full detail even when the hall needs a larger cell.
        const volume: HallVolume = yield* cavernVolumeSteps(world.ground, cave, voxel === 1 ? nearVoxel(cave) : voxel, SLICE_MS)
        if (request?.hall) {
          yield
          const hall = growHallStone(world.ground, cave, volume, request.hall)
          volume.hall = hall ?? null
          const finds = openQuartz(world.ground, cave, volume, request.hall.lod === 0)
          if (finds) volume.finds = finds
        }
        const transfer = buffersOf(volume)
        if (volume.hall) transfer.push(...hallBuffers(volume.hall))
        if (volume.finds) {
          const { positions, normals, indices, colors, attrs } = volume.finds
          for (const a of [positions, normals, indices, colors, attrs]) transfer.push(a.buffer as ArrayBuffer)
        }
        this.say(world, { index, voxel, hall: request?.hall, volume }, transfer)
      } catch (error) { this.say(world, { index, voxel, hall: request?.hall, error: String(error) }) }
      yield
    }
  }
}
