// The sun seen along a recorded take: elevation and bearing off the track, from the take's body record.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadWorld } from '../cinema-scout/world'
import { skyAt } from '../cinema-scout/sky'
const [file, kind, seed, channel, todS, ...times] = process.argv.slice(2)
const d = JSON.parse(gunzipSync(readFileSync(file)).toString())
const body = new Float32Array(Uint8Array.from(Buffer.from(d.body, 'base64')).buffer), per = body.length / d.steps
const tb = new Float64Array(Uint8Array.from(Buffer.from(d.time, 'base64')).buffer)
const w = loadWorld({ kind, seed: Number(seed), channel: channel === 'beta' ? 'beta' : 'production' })
for (const tS of times.map(Number)) {
  let i = 0; while (i < d.steps - 1 && tb[i] - tb[0] < tS) i++
  const b = body.subarray(i * per, (i + 1) * per), [x, y, z] = b, [vx, , vz] = [b[7], b[8], b[9]]
  const track = (Math.atan2(vx, -vz) * 180 / Math.PI + 360) % 360, s = skyAt(w, x, z, Number(todS)).sun
  console.log(`game ${tS}: (${x.toFixed(0)}, ${y.toFixed(0)}, ${z.toFixed(0)}) track ${track.toFixed(0)}, sun ${s.elevationDeg.toFixed(1)} deg up at compass ${s.azimuthDeg.toFixed(0)}: ${(((s.azimuthDeg - track) % 360 + 540) % 360 - 180).toFixed(1)} deg off the track (+ right)`)
}
