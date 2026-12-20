// Morning sky at fixed points along a course: sun elevation and bearing off the course, by hour.
import { loadWorld } from '../cinema-scout/world'
import { skyAt } from '../cinema-scout/sky'
const [x, course, ...zs] = process.argv.slice(2).map(Number)
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'world.arrivalCourt': 0 } })
const rel = (az: number) => ((az - course) % 360 + 540) % 360 - 180
for (let tod = 0; tod < 24; tod += 0.5) {
  const cells = zs.map(z => { const s = skyAt(w, x, z, tod).sun; return `${s.elevationDeg.toFixed(0).padStart(4)}/${rel(s.azimuthDeg).toFixed(0).padStart(4)}` })
  console.log(`tod ${tod.toFixed(1).padStart(4)} local ${skyAt(w, x, zs[0], tod).localHour.toFixed(1).padStart(4)} | ` + cells.join(' | '))
}
console.log('cells: elevation / degrees off the course at z =', zs.join(', '))
