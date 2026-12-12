// Is a stunt spot filmable: structures near it and in a camera's frame (production and beta defaults,
// and with given params), the sun by hour, and the backdrop behind the subject.
//   npx tsx tools/cinema-stunts/spotcheck.ts alpine 27 -346.8 218.1 <camX> <camY> <camZ> [fov]
import { loadWorld } from '../cinema-scout/world'
import { structures, nearestStructure } from '../cinema-scout/structures'
import { structuresInView, backdrop, sunlit } from '../cinema-scout/view'
import { sunAt, timeOfDayFor } from '../cinema-scout/scenery'
const [kind, seedS, xS, zS, cxS, cyS, czS, fovS] = process.argv.slice(2)
const x = Number(xS), z = Number(zS), seed = Number(seedS)
for (const [label, channel, params] of [['production', 'production', {}], ['production, spaceBases 1', 'production', { 'world.spaceBases': 1 }], ['beta', 'beta', {}], ['beta, spaceBases 0', 'beta', { 'world.spaceBases': 0 }]] as const) {
  const w = loadWorld({ kind, seed, channel, params })
  const list = structures(w), near = nearestStructure(w, list, x, z)
  const y = w.ground(x, z)
  const cam = { x: Number(cxS), y: w.ground(Number(cxS), Number(czS)) + Number(cyS), z: Number(czS), tx: x, ty: y + 6, tz: z, fov: Number(fovS ?? 50) }
  const seen = structuresInView(w, cam, list, 1500)
  const back = backdrop(w, cam)
  console.log(`${label}: ${list.filter(s => s.kind.startsWith('space-base')).length} space bases; nearest structure ${near.s?.kind} ${Math.round(near.clear)} m from the spot; in frame within 1.5 km: ${seen.map(s => `${s.kind} (${Math.round(s.x)}, ${Math.round(s.z)})`).join(', ') || 'none'}; backdrop ${back.height.toFixed(0)} m high ${Math.round(back.distance)} m behind`)
  if (label === 'production') for (const h of [8, 10, 12, 14, 16, 17, 18]) {
    const s = sunAt(w, x, z, timeOfDayFor(w, x, h))
    console.log(`  local ${h}: tod ${timeOfDayFor(w, x, h).toFixed(2)}, sun ${s.elevationDeg.toFixed(0)} deg up, azimuth ${s.azimuthDeg.toFixed(0)}, cap top lit ${sunlit(w, x, y + 9, z, s)}, camera lit ${sunlit(w, cam.x, cam.y, cam.z, s)}`)
  }
}
