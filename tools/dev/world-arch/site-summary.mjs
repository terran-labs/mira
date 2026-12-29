// node tools/dev/world-arch/site-summary.mjs places-993-{1,2,3,4}.log
// Accept one concatenated queue log too. A partial survey must say how much it measured.
import { readFileSync } from 'node:fs'

const rows = new Map()
for (const file of process.argv.slice(2)) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const at = line.indexOf('STUDY {"name":')
    if (at < 0) continue
    const r = JSON.parse(line.slice(at + 6))
    if (rows.has(r.name)) throw Error('Repeated planet ' + r.name)
    rows.set(r.name, r)
  }
}
if (!rows.size) throw Error('Pass one or more survey logs')
const byWorld = Map.groupBy([...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
  r => r.name.split(':')[0])
const median = ns => {
  ns.sort((a, b) => a - b)
  return +((ns[Math.floor(ns.length / 2)] + ns[Math.floor((ns.length - 1) / 2)]) / 2).toFixed(3)
}
const names = rs => rs.map(r => r.name.split(':')[1]).join(',') || 'none'
const site = s => s ? [s.distance, s.turn, s.depth, s.front, s.back].join('/') : 'none'
const road = r => r ? [r.seen, 'visible=' + r.visible, r.front, r.back].join(' ') : ''
console.log('Planets measured', rows.size)
for (const [id, rs] of byWorld) {
  const hidden = rs.filter(r => r.now.before > 0 && !r.now.visible)
  const clearable = rs.filter(r => r.now.before === 37)
  const cuts = rs.map(r => r.now.cuts), max = Math.max(...cuts)
  console.log('TREES', id, rs.length, 'fully hidden by trees', hidden.length, names(hidden),
    'some loss including full', cuts.filter(Boolean).length, 'cuts median/worst', median(cuts), max,
    'worst seeds', max ? names(rs.filter(r => r.now.cuts === max)) : 'none',
    'whole rim possible', clearable.length, 'median cuts there', clearable.length ? median(clearable.map(r => r.now.cuts)) : 'n/a')
  const med = get => median(rs.map(get))
  console.log('MS', id, 'current', med(r => r.search), 'forward including fallback', med(r => r.forward + (r.ahead ? 0 : r.search)),
    'forward alone', med(r => r.forward), 'plant preparation', med(r => r.now.prepare), 'sight', med(r => r.now.sightMs),
    'tree check', med(r => r.now.laneMs), 'both exits', med(r => r.now.exitMs))
  console.log('FORWARD', id, 'no site', rs.filter(r => !r.ahead).length, 'would move', rs.filter(r => r.moved).length,
    'wet', rs.filter(r => r.ahead?.pass === 2).length)
  if (id === 'archipelago') console.log('TROPIC current and trial in metres and degrees: distance/turn/depth/front/back')
  for (const r of rs) {
    if (id === 'archipelago') console.log('TROPIC', r.name, site(r.current), site(r.ahead), road(r.aheadRoad))
    if (r.next) console.log('NEXT', r.name, site(r.current), road(r.now), 'then', site(r.next.site), road(r.next.road),
      'search and extra ms', r.search, r.next.ms)
  }
}
