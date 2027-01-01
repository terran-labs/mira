import { readTrails, TRAIL_BUCKET_MS, TRAIL_DAY, TRAIL_GAP, TRAIL_GRID, TRAIL_LIMIT, TRAIL_POINTS, type DriverTrail } from '../shared/driverTrails'

/** In progress only. This lives on a live seat and never enters the roster,
 * socket attachment or room snapshot. Completed runs have no back reference. */
export interface Drive extends DriverTrail { world: string }

export function sampleDrive(last: Drive | undefined, world: string, now: number, x: number, z: number,
  finish: (run: Drive) => void): Drive {
  const bucket = Math.floor(now / TRAIL_BUCKET_MS)
  x = Math.round(x / TRAIL_GRID) * TRAIL_GRID
  z = Math.round(z / TRAIL_GRID) * TRAIL_GRID
  if (last && last.world === world && last.bucket === bucket) {
    const p = last.xz
    const distance = Math.hypot(x - p[p.length - 2], z - p[p.length - 1])
    if (distance < 6) return last
    if (distance <= TRAIL_GAP && p.length < 2 * TRAIL_POINTS) {
      p.push(x, z)
      return last
    }
  }
  if (last) finish(last)
  return { world, bucket, xz: [x, z] }
}

export type TrailStore = [string, DriverTrail[]][]

/** One book per room. Bound the number of retained seeds too, since a
 * host can change planets without changing the address. */
export class TrailBook {
  private readonly worlds = new Map<string, DriverTrail[]>()

  constructor(saved?: TrailStore, now = Date.now()) {
    if (!Array.isArray(saved)) return
    for (const row of saved.slice(-4)) {
      if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^\d{1,6}:\d{1,3}$/.test(row[0])) continue
      const trails = readTrails(row[1], now)
      if (trails.length) this.worlds.set(row[0], trails)
    }
  }

  add(run: Drive, now: number): boolean {
    const [entry] = readTrails([run], now)
    if (!entry) return false
    const trails = this.get(run.world, now)
    trails.push(entry)
    if (trails.length > TRAIL_LIMIT) trails.shift()
    this.worlds.delete(run.world)
    this.worlds.set(run.world, trails)
    if (this.worlds.size > 4) this.worlds.delete(this.worlds.keys().next().value!)
    return true
  }

  get(world: string, now: number): DriverTrail[] {
    return readTrails(this.worlds.get(world), now)
  }

  snapshot(now: number): TrailStore {
    this.prune(now)
    return Array.from(this.worlds, ([key, trails]) => [key, trails.slice()])
  }

  get expires(): number {
    let oldest = Infinity
    for (const trails of this.worlds.values()) {
      for (const trail of trails) oldest = Math.min(oldest, trail.bucket)
    }
    return (oldest + TRAIL_DAY) * TRAIL_BUCKET_MS
  }

  prune(now: number): void {
    for (const key of this.worlds.keys()) {
      const trails = this.get(key, now)
      if (trails.length) this.worlds.set(key, trails)
      else this.worlds.delete(key)
    }
  }
}
