import type { TerrainData } from '../generate'
import { smoothstep } from '../noise'
import { HeightSampler } from '../sampler'
import { FLOOR_LIFT, floorAt, springBed, toLocal, type CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { attachShaftSupport, shaftSupport } from './shaftSupport'
import { planCaveFinds } from './findGeometry'

// The Leviathan can catch a tyre on the shoulder even with both ends of
// its hull clear. Allow one full diagonal from the foot of the shaft.
const LENGTH = 7.2, WIDTH = 2.51
const TURN = Math.hypot(LENGTH, WIDTH, 2.05)
// A shelf with less than the missing clearance in rise over a car length
// can brace the upper end. A sloping wall can shed it.
const SHELF = -LENGTH / Math.hypot(LENGTH, TURN - LENGTH)
const REACH = TURN + 2 * WIDTH

/** Stretch the existing broken rock instead of cutting a new funnel.
 * The floor, thin roofs and patches supporting a find stay where they were.
 * Keep the original vertex order and attachment surface for the hall. */
export function roundShaftFoot(data: TerrainData, c: CavernPlacement, volume: CavernVolume, near: boolean): void {
  if (!c.skylights?.length || !c.realHole) return
  const shafts = c.skylights
  const sampler = new HeightSampler(data)
  const rock = volume.rock
  const finds = near && c.hasCrystals && !c.yetiSanctuary && !c.volcanicGlow && !c.magmaPool
    ? planCaveFinds(data, c, volume) : []
  const p = volume.collider.vertices
  const local = { s: 0, t: 0 }
  const moved = new Uint8Array(p.length / 3)
  let changed = false
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] + c.centreX, y = p[i + 1], z = p[i + 2] + c.centreZ
    let reach = 0, dx = 0, dz = 0
    for (const sk of shafts) {
      const a = x - sk.worldX, b = z - sk.worldZ
      const outer = sk.radius + REACH
      if (a * a + b * b >= outer * outer) continue
      const r = Math.hypot(a, b)
      const weight = 1 - smoothstep(TURN, TURN + 2 * WIDTH, r - sk.radius)
      const scale = weight / Math.max(sk.radius, r)
      reach += weight
      dx += a * scale
      dz += b * scale
    }
    if (!reach) continue
    toLocal(c, x, z, local)
    const h = y - floorAt(c, local.s)
    if (h <= 1 || h >= TURN + 3) continue
    const cover = sampler.heightAt(x, z) - y
    let w = smoothstep(8.5, 13, cover) * smoothstep(1, TURN / 2, h)
      * (1 - smoothstep(TURN, TURN + 3, h)) / Math.max(1, reach)
    for (const f of finds) {
      const distance = Math.hypot(f.x - p[i], f.y - y, f.z - p[i + 2])
      const root = Math.max(2, f.size * 1.6)
      w *= smoothstep(root, root + 4, distance)
    }
    if (!w) continue
    // The hill can descend sharply in the direction of the outward turn.
    // Check the actual packed destination, including the lift of the roof.
    const lift = reach * 1.6 * smoothstep(1, 5, h)
    while (w >= 1e-4) {
      const px = Math.fround(p[i] + dx * w * WIDTH)
      const py = Math.fround(y + w * lift)
      const pz = Math.fround(p[i + 2] + dz * w * WIDTH)
      const remaining = sampler.heightAt(c.centreX + px, c.centreZ + pz) - py
      if (remaining >= 8.5) {
        p[i] = px
        p[i + 1] = py
        p[i + 2] = pz
        break
      }
      w *= 0.5
    }
    if (w < 1e-4) continue
    moved[i / 3] = 1
    changed = true
  }
  if (!changed) return
  // Recompute area weighted normals on the moved patch only. The rest of
  // the room keeps its field normals, including the seam with the hill.
  const n = new Float32Array(p.length)
  const indices = rock.indices
  for (let i = 0; i < indices.length; i += 3) {
    if (!(moved[indices[i]] || moved[indices[i + 1]] || moved[indices[i + 2]])) continue
    const a = indices[i] * 3, b = indices[i + 1] * 3, d = indices[i + 2] * 3
    const bx = p[b] - p[a], by = p[b + 1] - p[a + 1], bz = p[b + 2] - p[a + 2]
    const dx = p[d] - p[a], dy = p[d + 1] - p[a + 1], dz = p[d + 2] - p[a + 2]
    for (let j = i; j < i + 3; j++) {
      const k = indices[j] * 3
      n[k] += by * dz - bz * dy
      n[k + 1] += bz * dx - bx * dz
      n[k + 2] += bx * dy - by * dx
    }
  }
  const keep = new Set<typeof shafts[number]>()
  for (let i = 0; i < n.length; i += 3) {
    const length = moved[i / 3] ? Math.hypot(n[i], n[i + 1], n[i + 2]) : 0
    if (length > 1e-8) {
      n[i] /= length
      n[i + 1] /= length
      n[i + 2] /= length
      if (n[i + 1] > SHELF) continue
      const x = c.centreX + p[i], z = c.centreZ + p[i + 2]
      const height = p[i + 1] - springBed(c, x, z, floorAt(c, toLocal(c, x, z, local).s) + FLOOR_LIFT)
      // Only a gap that admits the upright chassis but not its turning
      // diagonal can form a new end stop. Include the outboard wheel.
      if (height < LENGTH || height >= TURN) continue
      for (const sk of shafts) {
        if (Math.hypot(x - sk.worldX, z - sk.worldZ) <= sk.radius + TURN + WIDTH / 2) keep.add(sk)
      }
    } else {
      n[i] = rock.normals[i]
      n[i + 1] = rock.normals[i + 1]
      n[i + 2] = rock.normals[i + 2]
    }
  }
  if (keep.size) {
    // Restore overlapping patches together. Splitting a shared patch
    // would leave a step in both the drawn wall and the collider.
    for (const a of keep) for (const b of shafts) {
      if (Math.hypot(a.worldX - b.worldX, a.worldZ - b.worldZ) < a.radius + b.radius + 2 * REACH) keep.add(b)
    }
    if (keep.size === shafts.length) {
      p.set(rock.positions)
      return
    }
    for (let i = 0; i < p.length; i += 3) {
      if (!moved[i / 3]) continue
      const x = c.centreX + rock.positions[i], z = c.centreZ + rock.positions[i + 2]
      for (const sk of keep) {
        if (Math.hypot(x - sk.worldX, z - sk.worldZ) > sk.radius + REACH) continue
        p.set(rock.positions.subarray(i, i + 3), i)
        n.set(rock.normals.subarray(i, i + 3), i)
        break
      }
    }
  }
  if (near) volume.placementRock = rock
  volume.rock = { ...rock, positions: p, normals: n }
  if (near) {
    volume.shaft = shaftSupport(volume.rock, rock.positions)
    attachShaftSupport(c, volume.shaft)
  }
}
