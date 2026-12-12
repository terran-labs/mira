/**
 * A recorded take read back at film times under a clock ramp: the player's place, altitude, pitch and
 * roll, the local cloud column there (cloud-column.ts), a target's bearing off the nose, and the sun
 * (true and as drawn at the jet's altitude, sky.ts).
 *   npx tsx tools/cinema-stunts/take-trace.ts take.json.gz --world archipelago --seed 7 --tod 19.6 --G 0.424 \
 *     --target -478.7,39.5,810.4 --films 0,8,9,10,10.76,12,13,14,19.29,23.55,24.5,25.5,26.5,27.5,28.19 --preroll 3.33
 */
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { loadWorld } from '../cinema-scout/world'
import { parseArgs } from '../cinema-scout/scout'
import { skyAt, CAPTURE_EPOCH_MS } from '../cinema-scout/sky'
import { cloudColumns } from '../cinema-scout/cloud-column'

const { pos, opt } = parseArgs(process.argv.slice(2))
const d = JSON.parse(gunzipSync(readFileSync(String(pos[0]))).toString())
const b = new Float32Array(Uint8Array.from(Buffer.from(d.body, 'base64')).buffer), K = d.keys.length, pi = d.keys.indexOf('player'), t0 = d.meta.timelineSteps, dt = d.meta.fixedDt
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: 'beta' })
const cc = cloudColumns(w), tod = Number(opt.tod), G = Number(opt.G), preroll = Number(opt.preroll ?? 3.33)
const target = String(opt.target).split(',').map(Number)
const half = w.size / 2, unwrap = (x: number, ref: number) => x + Math.round((ref - x) / w.size) * w.size
const game = (f: number) => { const a = 10.76, bb = 23.55, Tr = bb - a, r = (u: number) => Tr * (G * u + (1 - G) * (u ** 3 - u ** 4 / 2)); return f <= a ? 2.33 + G * f : f <= bb ? 2.33 + G * a + r((f - a) / Tr) : 2.33 + G * a + r(1) + (f - bb) }
const r1 = (v: number) => Math.round(v * 10) / 10
for (const f of String(opt.films).split(',').map(Number)) {
  const g = game(f), s = Math.min(d.steps - 1, Math.round(g / dt) + t0), o = (s * K + pi) * 13
  const x = unwrap(b[o], target[0]), y = b[o + 1], z = b[o + 2], [qx, qy, qz, qw] = [b[o + 3], b[o + 4], b[o + 5], b[o + 6]]
  const fx = -2 * (qx * qz + qw * qy), fy = -2 * (qy * qz - qw * qx), fz = -(1 - 2 * (qx * qx + qy * qy))
  const rx = 1 - 2 * (qy * qy + qz * qz), ry = 2 * (qx * qy + qw * qz), uy = 1 - 2 * (qx * qx + qz * qz)
  const tx = target[0] - x, ty = target[1] - y, tz = target[2] - z, tl = Math.hypot(tx, ty, tz)
  const off = Math.acos(Math.max(-1, Math.min(1, (fx * tx + fy * ty + fz * tz) / tl))) * 180 / Math.PI
  const col = cc.at(x, z), sun = skyAt(w, x, z, tod, CAPTURE_EPOCH_MS + (preroll + f) * 1000, y).sun
  const where = y > col.top ? 'above the column' : y < col.base ? 'below the column' : `in the column at ${Math.round((y - col.base) / (col.top - col.base) * 100)} percent of its height`
  console.log(`film ${f} (game ${g.toFixed(3)}): (${r1(x)}, ${r1(y)}, ${r1(z)}) pitch ${r1(Math.asin(fy) * 180 / Math.PI)}, roll ${r1(Math.atan2(-ry, uy) * 180 / Math.PI)}; cloud ${Math.round(col.base)} to ${Math.round(col.top)} cover ${col.cover.toFixed(2)}, ${where}; target ${r1(off)} deg off the nose; sun true ${r1(sun.elevationDeg)}, drawn ${r1(sun.drawnElevationDeg)}`)
}
