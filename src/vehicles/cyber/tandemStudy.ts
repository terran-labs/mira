import { StockParts } from '../omega/stockGeometry'
import { foldedRail } from '../skins/rail'
import { coverFrame } from './solarTonneau'
import { LEVIATHAN_SHAPE, cyberArches } from './shape'
import { CYBER_CONFIG } from './params'

const take = import.meta.env.DEV && typeof location !== 'undefined'
  ? new URLSearchParams(location.search).get('study1065') : null
const profiles = {
  // Long continuous bright blade carried above the tandem pair.
  1: { bays: 1, depth: .061, rise: .106, cap: 'CyberRotor', steps: 1 },
  // Short armoured pads and a deep running board under each door.
  2: { bays: 3, depth: .097, rise: .012, cap: 'CyberCladding', steps: 2 },
  // Paired fins. The leading edge follows the falling deck.
  3: { bays: 2, depth: .072, rise: -.094, cap: 'CyberAlloy', steps: 3 },
}

export function tandemRails(middle: boolean) {
  if (take !== '1' && take !== '2' && take !== '3') return
  const design = profiles[take]
  const frame = coverFrame(true), parts = new StockParts()
  const [front, tandem] = cyberArches(CYBER_CONFIG.leviathan)
  const top = Math.max(...tandem.points.map(p => p[1]))
  const start = Math.min(...tandem.axleZ) - .39, end = Math.max(...tandem.axleZ) + .55
  const sillStart = Math.max(...front.points.map(p => p[0])) + .11
  const sillEnd = Math.min(...tandem.points.map(p => p[0])) - .11
  for (const side of [-1, 1]) {
    const station = (z: number) => {
      const t = (z - frame.z0) / (frame.z1 - frame.z0)
      const ceiling = frame.y0 + t * (frame.y1 - frame.y0)
      // The sliding cover and folding pages stay inboard of both rails.
      return { x: 1.225, along: -z, depth: design.depth, halfHeight: .067,
        height: Math.min(ceiling - .096, top + .185 + (t - .5) * design.rise) }
    }
    const bays = middle ? 1 : design.bays
    for (let i = 0; i < bays; i++) {
      const a = station(start + (end - start) * i / bays + .014)
      const b = station(start + (end - start) * (i + 1) / bays - .014)
      parts.rings(design.cap, foldedRail(side, a, b), 26)
      if (!middle) {
        const inset = (p: typeof a) => ({ ...p, x: p.x + p.depth * .88, halfHeight: .014, depth: .016 })
        const margin = (a.along - b.along) * .12
        parts.rings('CyberAccent', foldedRail(side,
          inset(station(-a.along + margin)), inset(station(-b.along - margin)), .08), 20)
      }
    }
    const step = (z: number) => ({ x: LEVIATHAN_SHAPE.sill[0], along: -z,
      height: .48, halfHeight: .052, depth: design.depth * 1.44 })
    const count = middle ? 1 : design.steps
    for (let i = 0; i < count; i++) {
      const pitch = (sillEnd - sillStart) / count
      parts.rings('CyberAlloy', foldedRail(side, step(sillStart + pitch * i + .015),
        step(sillStart + pitch * (i + 1) - .015)), 26)
    }
  }
  return parts.build()
}
