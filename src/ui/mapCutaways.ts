import { wrapDelta } from '../../shared/wrap'
import { mapLandmarks as roomLandmarks } from '../../shared/mapParams'
import { hasCreatorAccess } from '../vehicles/available'
import type { Terrain, TerrainLandmark } from '../world/Terrain'
import { centreline, chamberCentreS, hasChamber, toWorld } from '../world/terrain/caves/cavernShape'
import { confirmedMapAdmin, mapCutaway, mapLandmarks, mapSanctums } from './minimapLayers'

type Point = { x: number; z: number }
type Passage = NonNullable<TerrainLandmark['passage']>
type Feature = NonNullable<TerrainLandmark['feature']>
interface Channel { points: Point[]; width: number }
interface Chamber extends Point { radius: number }

const origin = { x: 0, z: 0 }

/**
 * Local CSS pixels relative to the mouth. Both ends of a through tunnel stay on their
 * world coordinates. For a short blind passage, enlarge the symbol along the plan's
 * axes so a pocket and a fork remain distinguishable on a phone.
 */
export function planCutaway(c: Passage, size: number, pixels: number) {
  const scale = pixels / size
  const symbol = Math.max(1, Math.min(1.28, pixels / 160))
  const channels: Channel[] = [], chambers: Chamber[] = []
  const width = (half: number) => Math.max(5, 2 * half * scale)
  const room = (p: Point, radius: number) => chambers.push({ ...p, radius: Math.max(3.6 * symbol, radius * scale) })
  if ('poolX' in c) {
    const x = wrapDelta(c.x, c.poolX, size), z = wrapDelta(c.z, c.poolZ, size)
    const k = Math.max(scale, 6 * symbol / Math.max(1, Math.hypot(x, z)))
    const pool = { x: x * k, z: z * k }
    channels.push({ points: [origin, pool], width: width(c.halfWidth) })
    room(pool, c.chamberRadius)
  } else {
    const min = c.branches?.length ? 11 : 6
    const k = c.through ? scale : Math.max(scale, min * symbol / Math.max(1, c.length))
    const axis = (s: number): Point => {
      const p = toWorld(c, s, centreline(c, s), { x: 0, z: 0 })
      p.x = (p.x - c.x) * k
      p.z = (p.z - c.z) * k
      return p
    }
    const steps = Math.max(4, Math.ceil(c.length / 8))
    const points = Array.from({ length: steps + 1 }, (_, i) => axis(c.length * i / steps))
    channels.push({ points, width: width(c.tunnelHalf) })
    if (hasChamber(c)) room(axis(chamberCentreS(c)), c.chamberWide)
    for (const b of c.branches ?? []) {
      const joint = axis(b.startS)
      const x = b.dirS * c.dirX - b.dirT * c.dirZ, z = b.dirS * c.dirZ + b.dirT * c.dirX
      const length = Math.max(7 * symbol, b.length * scale)
      const tip = { x: joint.x + x * length, z: joint.z + z * length }
      channels.push({ points: [joint, tip], width: Math.max(3.5, 2 * b.halfWidth * scale) })
      chambers.push({ ...tip, radius: Math.max(2.35 * symbol, b.pocketRadius * scale) })
    }
  }
  return { channels, chambers }
}

/** Hatching stops at the open ends. It never crosses the centre of the channel. */
function channelPaths({ points, width }: Channel) {
  const bore = new Path2D(), hatch = new Path2D()
  bore.moveTo(points[0].x, points[0].z)
  let next = 1.5
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    bore.lineTo(b.x, b.z)
    const length = Math.hypot(b.x - a.x, b.z - a.z)
    if (!length) continue
    const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length
    for (; next < length; next += 2.8) {
      const x = a.x + dx * next, z = a.z + dz * next
      for (const side of [-1, 1]) {
        const inner = width * .39 * side, outer = (width * .5 + .9) * side
        hatch.moveTo(x - dz * inner, z + dx * inner)
        hatch.lineTo(x - dz * outer - dx, z + dx * outer - dz)
      }
    }
    next -= length
  }
  return { bore, hatch, width }
}

function makeCutaway(cave: Passage, feature: Feature, size: number, pixels: number) {
  const { channels, chambers } = planCutaway(cave, size, pixels)
  const rooms = new Path2D()
  for (const c of chambers) {
    rooms.moveTo(c.x + c.radius, c.z)
    rooms.arc(c.x, c.z, c.radius, 0, Math.PI * 2)
  }
  const end = channels[0].points.at(-1)!
  return { cave, feature, rooms, channels: channels.map(channelPaths), midX: end.x / 2, midZ: end.z / 2 }
}

function paint(ctx: CanvasRenderingContext2D, item: ReturnType<typeof makeCutaway>): void {
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = 'rgba(232, 192, 139, .58)'
  for (const c of item.channels) { ctx.lineWidth = c.width + 1.3; ctx.stroke(c.bore) }
  ctx.lineWidth = 1.25
  ctx.stroke(item.rooms)
  ctx.fillStyle = ctx.strokeStyle = 'rgba(22, 17, 31, .88)'
  ctx.fill(item.rooms)
  for (const c of item.channels) { ctx.lineWidth = c.width; ctx.stroke(c.bore) }
  ctx.strokeStyle = 'rgba(255, 216, 158, .55)'
  ctx.lineWidth = .7
  for (const c of item.channels) ctx.stroke(c.hatch)
}

export class MapCutaways {
  private items: ReturnType<typeof makeCutaway>[] = []
  private sanctums: Point[] = []
  private pixels = 0
  private source?: readonly TerrainLandmark[]

  /** World, layout and role changes happen outside the moving marker pass. */
  prepare(terrain: Terrain, pixels: number): void {
    if (!pixels || typeof Path2D === 'undefined') return
    const source = terrain.landmarks?.()
    if (source === this.source && pixels === this.pixels) return
    this.pixels = pixels
    this.source = source
    this.items.length = 0
    for (const mark of source ?? []) {
      if (mark.passage && mark.feature) this.items.push(makeCutaway(mark.passage, mark.feature, terrain.size, pixels))
    }
    this.refreshAccess(terrain)
  }

  refreshAccess(terrain: Terrain): void {
    this.sanctums.length = 0
    if (!confirmedMapAdmin() || !terrain.mapSanctum) return
    for (const { cave, feature } of this.items) {
      if ((feature !== 'sea' && feature !== 'grotto') || !('tunnelHalf' in cave)) continue
      const spot = terrain.mapSanctum(cave)
      if (spot) this.sanctums.push(spot)
    }
  }

  draw(ctx: CanvasRenderingContext2D, cx: number, cz: number, size: number, turn: number, units: number, rim: number): void {
    if (!this.items.length || (!roomLandmarks.value && !hasCreatorAccess())) return
    const secrets = mapSanctums.value && this.sanctums.length && confirmedMapAdmin()
    if (!mapCutaway.value && !secrets) return
    const pixels = this.pixels, scale = pixels / size, radius = pixels * rim * .5
    ctx.save()
    ctx.rotate(turn)
    ctx.scale(units / pixels, units / pixels)
    ctx.beginPath(); ctx.arc(0, 0, radius, 0, Math.PI * 2); ctx.clip()
    if (mapCutaway.value) for (const item of this.items) {
      if (!mapLandmarks[item.feature].value) continue
      // Wrap around the midpoint so a remote mouth cannot pull a visible exit across the seam.
      const x = wrapDelta(cx, item.cave.x + item.midX / scale, size) * scale - item.midX
      const z = wrapDelta(cz, item.cave.z + item.midZ / scale, size) * scale - item.midZ
      ctx.save(); ctx.translate(x, z); paint(ctx, item); ctx.restore()
    }
    if (secrets) for (const p of this.sanctums) {
      const x = wrapDelta(cx, p.x, size) * scale, z = wrapDelta(cz, p.z, size) * scale
      ctx.beginPath()
      ctx.moveTo(x, z - 2.4); ctx.lineTo(x + 1.9, z); ctx.lineTo(x, z + 2.4); ctx.lineTo(x - 1.9, z); ctx.closePath()
      ctx.strokeStyle = '#382940'; ctx.lineWidth = 1.5; ctx.stroke()
      ctx.fillStyle = '#ffe4a5'; ctx.fill()
    }
    ctx.restore()
  }
}
