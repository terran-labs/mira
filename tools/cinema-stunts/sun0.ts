// The sun with sun.spatialScale 0 (one sky for the whole world): elevation and compass azimuth by hour.
import { loadWorld } from '../cinema-scout/world'
import { skyAt } from '../cinema-scout/sky'
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'world.arrivalCourt': 0, 'sun.spatialScale': 0 } })
for (let tod = 5; tod <= 9; tod += 0.25) { const s = skyAt(w, 640, 0, tod).sun, s2 = skyAt(w, -500, 700, tod).sun; console.log(`tod ${tod.toFixed(2)}: elev ${s.elevationDeg.toFixed(1)}, compass ${s.azimuthDeg.toFixed(1)} (elsewhere ${s2.elevationDeg.toFixed(1)}/${s2.azimuthDeg.toFixed(1)})`) }
