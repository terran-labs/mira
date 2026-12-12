/**
 * Approach headings and hours for a sunrise flight into a target: the jet covers a fixed along-track
 * profile (metres flown by film time) on a straight line ending `--remain` metres short of the target
 * at film 0 plus the profile; at each film time the sun's true and drawn elevation and its bearing off
 * the nose (sky.ts). Keeps the candidates with a dark first frame (drawn below --darkMax), a colour
 * window (drawn between --colourLo and --colourHi) over --window films, and day by the roll (true over
 * --dayMin at the last film).
 *   npx tsx tools/cinema-scout/sunrise-headings.ts --target -478.7,810.4 --remain 1152 --alt 470 \
 *     --films 0,6,10.76,15,19.29 --along 0,164,296,457,655
 */
import { loadWorld, dirOf } from './world'
import { parseArgs } from './scout'
import { skyAt, CAPTURE_EPOCH_MS, drawnElevation } from './sky'
const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: 'beta' })
const [tx, tz] = String(opt.target).split(',').map(Number), R0 = Number(opt.remain ?? 1152), alt = Number(opt.alt ?? 470)
const films = String(opt.films ?? '0,6,10.76,15,19.29').split(',').map(Number), along = String(opt.along ?? '0,164,296,457,655').split(',').map(Number)
const darkMax = Number(opt.darkMax ?? 3), lo = Number(opt.colourLo ?? 3), hi = Number(opt.colourHi ?? 22), dayMin = Number(opt.dayMin ?? 20)
const win = String(opt.window ?? '6,10.76').split(',').map(Number), preroll = Number(opt.preroll ?? 3.33)
type Row = { h: number; tod: number; cells: string; score: number }
const rows: Row[] = []
for (let h = -180; h < 180; h += Number(opt.hStep ?? 10)) {
  if (opt.h !== undefined && h !== Number(opt.h)) continue
  const u = dirOf(h * Math.PI / 180)
  for (let tod = 0; tod < 24; tod += Number(opt.todStep ?? 0.25)) {
    const s = films.map((f, i) => {
      const d = R0 - along[i], x = tx - u.x * d, z = tz - u.z * d, k = skyAt(w, x, z, tod, CAPTURE_EPOCH_MS + (preroll + f) * 1000, alt).sun
      const off = ((k.azimuthDeg - (360 - h) % 360) % 360 + 540) % 360 - 180  // travel compass is -h (dirOf)
      // Dark bodies in a chase camera's view: phase under --darkPhase, within half the horizontal view of
      // the nose and within the vertical view about --camPitch (drawn elevations).
      const sk = skyAt(w, x, z, tod, CAPTURE_EPOCH_MS + (preroll + f) * 1000, alt), travel = (360 - h) % 360
      const dark = sk.bodies.filter(b => b.phase < Number(opt.darkPhase ?? 0.35)).filter(b => {
        const dAz = ((b.azimuthDeg - travel) % 360 + 540) % 360 - 180, el = drawnElevation(w, b.elevationDeg, alt)
        return Math.abs(dAz) < Number(opt.hHalf ?? 33) && Math.abs(el - Number(opt.camPitch ?? -6)) < Number(opt.vHalf ?? 20)
      }).map(b => b.id)
      return { f, t: k.elevationDeg, d: k.drawnElevationDeg, off, dark }
    })
    const first = s[0], last = s[s.length - 1], inWin = s.filter(c => c.f >= win[0] && c.f <= win[1])
    if (first.d > darkMax || last.t < dayMin || !inWin.every(c => (opt.trueWindow ? c.t : c.d) >= lo && (opt.trueWindow ? c.t : c.d) <= hi)) continue
    if (opt.noDark && s.some(c => c.f <= Number(opt.darkUntil ?? 12) && c.dark.length)) continue
    const side = Math.max(...inWin.map(c => Math.abs(c.off)))
    rows.push({ h, tod, score: side, cells: s.map(c => `${c.f}: ${c.t.toFixed(0)}/${c.d.toFixed(0)} off ${c.off.toFixed(0)}${c.dark.length ? ' DARK ' + c.dark.join('+') : ''}`).join(' | ') })
  }
}
rows.sort((a, b) => a.score - b.score)
for (const r of rows.slice(0, Number(opt.top ?? 30))) console.log(`heading ${r.h} tod ${r.tod.toFixed(2)}: ${r.cells}`)
if (!rows.length) console.log('none')
