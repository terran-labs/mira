import { wrapDelta } from '../../../../../shared/wrap'
import type { TerrainData } from '../../generate'
import { HeightSampler } from '../../sampler'
import { toWorld } from '../cavernShape'
import { exitSide } from './selenite'
import { canGrowHall } from './hallStone'

/** Pick once, while the road map is still here. A reload sends only the
 * heights and openings to the worker. It needs just a bit on the full request. */
export function seleniteExit(data: TerrainData) {
  if (!data.roadDist?.length) return
  const ground = new HeightSampler(data)
  const { size, resolution: n, cell } = data
  for (const c of data.caverns ?? []) {
    const end = c.exitPortal
    if (!c.through || !c.realHole || end === undefined || c.exitY === undefined ||
        c.tunnelHalf < 5 || c.tunnelHeight < 7 || !canGrowHall(c)) continue
    const p = toWorld(c, end - 6, 6 * exitSide(c), { x: 0, z: 0 })
    const distance = (x: number, z: number) => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size))
    const ix = Math.round((p.x + size / 2) / cell), iz = Math.round((p.z + size / 2) / cell)
    if (!(data.roadDist[iz * n + ix] >= 16) || data.layout.spawns.some(pad => distance(pad.x, pad.z) < 32)) continue
    if (data.caverns!.some(({ mineralPool: m }) => m &&
      (distance(m.x, m.z) < m.radius + 12 || distance(m.fallX, m.fallZ) < 12))) continue
    // Beyond the apron, a hill across the valley must not fill the
    // opening. The worker checks the actual walls and portal as well.
    let sky = true
    for (let s = c.length + (c.exitApron ?? c.apron); s <= c.length + 60; s += cell) {
      toWorld(c, s, 0, p)
      if (ground.heightAt(p.x, p.z) > c.exitY + 2 + (s - end) * 0.18) { sky = false; break }
    }
    if (sky) return c
  }
}
