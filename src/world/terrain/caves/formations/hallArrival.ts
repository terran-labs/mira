import { Box3, type Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../../../shared/wrap'
import type { TerrainData } from '../../generate'
import { toWorld, type CavernPlacement } from '../cavernShape'
import type { WorkerCaves } from '../caveWorkerClient'
import { exitSide } from './selenite'
import { hallVault } from './greatHall'
import { canGrowHall, type HallSettings, type HallStone } from './hallStone'

const REVEAL_DISTANCE = 60
/** Leave space for the vehicle, even when the camera is looking the other way. */
export function overlapsColumn(stone: HallStone, x: number, z: number): boolean {
  return stone.feet.some(f => Math.hypot(x - f.x, z - f.z) < f.radius + 3)
}
interface View { sees(box: Box3, dx: number, dz: number): boolean }

function distance(box: Box3, x: number, z: number): number {
  return Math.hypot(Math.max(0, box.min.x - x, x - box.max.x), Math.max(0, box.min.z - z, z - box.max.z))
}

/** A worker reply may arrive after the entry cover has lifted, or in the middle of a jump. */
export class HallArrival {
  private cancel?: () => void
  private pending?: HallStone
  private readonly bounds = new Box3()
  private current?: HallSettings

  constructor(
    private readonly worker: WorkerCaves,
    private readonly cave: CavernPlacement,
    private readonly install: (stone: HallStone) => void,
    ready?: HallStone,
    deferred?: HallStone,
  ) {
    if (ready) this.current = { lod: ready.lod, density: ready.density, blades: ready.blades }
    else if (deferred) this.stage(deferred)
    else this.request()
  }

  private stage(stone: HallStone): void {
    this.pending = stone
    this.bounds.min.fromArray(stone.bounds)
    this.bounds.max.fromArray(stone.bounds, 3)
  }

  private request(): void {
    this.cancel?.()
    this.pending = undefined
    this.cancel = this.worker.whenHall(this.cave, stone => this.stage(stone))
  }

  covered(limit: number, x: number, z: number): Promise<void> | undefined {
    if (this.worker.matches(this.cave, this.current)) return
    if (!this.pending || !this.worker.matches(this.cave, this.pending)) this.request()
    if (this.pending) { this.show(x, z); return }
    return this.worker.underCover(this.cave, limit)?.then(() => this.show(x, z))
  }

  afterCamera(view: View, eye: Vector3, size: number, px: number, pz: number): void {
    if (!this.pending) return
    const x = this.cave.centreX, z = this.cave.centreZ
    const dx = wrapDelta(eye.x, x, size), dz = wrapDelta(eye.z, z, size)
    if (distance(this.bounds, -dx, -dz) <= REVEAL_DISTANCE && view.sees(this.bounds, dx, dz)) return
    this.show(wrapDelta(x, px, size), wrapDelta(z, pz, size))
  }

  private show(x: number, z: number): void {
    const stone = this.pending
    if (!stone || !Number.isFinite(x + z) || overlapsColumn(stone, x, z)) return
    this.pending = undefined
    if (!this.worker.matches(this.cave, stone)) { this.request(); return }
    this.install(stone)
    this.current = { lod: stone.lod, density: stone.density, blades: stone.blades }
  }

  dispose(): void {
    this.cancel?.()
    this.pending = undefined
  }
}

interface Entry {
  placement: CavernPlacement
  near: unknown
  wonders: { hall?: HallArrival } | null
}

/** No timer or promise on an ordinary landing. The waits for nearby halls run together. */
export function waitForHalls(
  data: TerrainData, worker: WorkerCaves | null, entries: readonly Entry[], x: number, z: number, limit: number,
): Promise<void> | undefined {
  if (!worker) return
  let waits: Promise<void>[] | undefined
  for (const entry of entries) {
    const c = entry.placement
    if (Math.hypot(wrapDelta(x, c.centreX, data.size), wrapDelta(z, c.centreZ, data.size)) > c.clearRadius + REVEAL_DISTANCE) continue
    if (!canGrowHall(c)) continue
    const hall = hallVault(c), centre = toWorld(c, hall.s, hall.t, { x: 0, z: 0 })
    if (Math.hypot(wrapDelta(x, centre.x, data.size), wrapDelta(z, centre.z, data.size)) >
      REVEAL_DISTANCE + Math.max(hall.radiusLong, hall.radiusWide)) {
      if (c.exitPortal === undefined || !worker.hasExit(c)) continue
      const mouth = toWorld(c, c.exitPortal - 6, 6 * exitSide(c), centre)
      if (Math.hypot(wrapDelta(x, mouth.x, data.size), wrapDelta(z, mouth.z, data.size)) > REVEAL_DISTANCE + 6) continue
    }
    const wait = entry.near
      ? entry.wonders?.hall?.covered(limit, wrapDelta(c.centreX, x, data.size), wrapDelta(c.centreZ, z, data.size))
      : worker.underCover(c, limit)
    if (wait) (waits ??= []).push(wait)
  }
  return waits && Promise.all(waits).then(() => {})
}
