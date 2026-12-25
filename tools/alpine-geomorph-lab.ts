/**
 * Alpine geomorphology lab (#807). Generates an Alpine Sierra world in Node and writes, for a
 * quick look without a browser: a shaded relief map of the tile, a panorama from the arrival
 * pad across the lake, a panorama from a high ridge, and a few shape measurements of the
 * mountains (slope spread, crest sharpness, drainage). A tool for comparing landform
 * algorithms, not a check.
 *
 *   npx tsx tools/alpine-geomorph-lab.ts /tmp/out --seed=4 [--geomorph=0|1|2] [--tag=before]
 *     [--set=terrain.alpineSummit:170,...]   world settings, for the glaciated range (#1009)
 *     [--view=name,x,y,z,dirX,dirZ,pitch]    an extra panorama from a named pose; repeatable
 *     [--quick]                              only the --view pictures, at 800 by 300
 *     [--cliffs]                             stand the game's cliff pieces on the ground in the views
 *     [--curve=0.75]                         planet roundness for sight lines; 0 is a flat world
 *
 * Sight lines follow the round planet the game draws (src/world/curve.ts), not the flat tile: on a
 * 2 km world drawn at roundness 0.75 the planet's radius is 770 m, so a 200 m summit 600 m off
 * stands 8 degrees BELOW eye level. Measured flat, the same summit stands 17 degrees up, which is how
 * a range that read well here was invisible from the pad in the game (#1009, 24 December 2026).
 */
import { mkdir, writeFile } from 'node:fs/promises'
import sharp from 'sharp'
import { defaultPasses, generateTerrain } from '../src/world/terrain/generate'
import { alpineGeomorph } from '../src/world/terrain/alpineGeo/geomorph'
import { alpineGlaciatedPassWith } from '../src/world/terrain/alpineGeo/landformPass'
import { applyPlanet } from '../src/world/planets'
import { params } from '../shared/params'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { ALPINE_SIERRA_SETTINGS } from '../shared/alpineSierra'
import { HeightSampler } from '../src/world/terrain/sampler'
import { composeBands } from '../src/world/terrain/alpineCliffs/bands'
import { buildButtress } from '../src/world/terrain/alpineCliffs/buttress'
import { plantAlpineOutcroppings } from '../src/world/terrain/outcropRecipes'

const [out = '/tmp/mira-807-rd1/lab', ...flags] = process.argv.slice(2)
const flag = (name: string, fallback: string) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const seed = Number(flag('seed', '4'))
const geomorph = Number(flag('geomorph', '0'))
// --quick: only the pictures asked for with --view, smaller; the numbers are all still taken.
const quick = flags.includes('--quick')
const tag = flag('tag', geomorph ? 'after' : 'before')
await mkdir(out, { recursive: true })

// The Alpine planet recipe, then the values stamped on a fresh Alpine world at creation.
applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
for (const [id, value] of Object.entries({ ...ALPINE_SIERRA_SETTINGS, 'terrain.alpineGeomorph': geomorph })) {
  try { params.set(id, value) } catch { /* not every value is registered in Node */ }
}
for (const kv of flag('set', '').split(',').filter(Boolean)) { const [id, v] = kv.split(':'); params.set(id, Number(v)) }
const settings = { ...currentTerrainSettings(), alpineGeomorph: geomorph }
// --tune=key:value,... overrides the pass's tuning (GEOMORPH in alpineGeo/geomorph.ts), for
// comparing approaches: streamPower:0 is the analytic erosion filter alone on the crag relief,
// gullyDepth:0 the stream-power landscape alone.
const tune = Object.fromEntries(flag('tune', '').split(',').filter(Boolean).map(kv => { const [k, v] = kv.split(':'); return [k, Number(v)] }))
// The glaciated range (2) runs its own pass with its own tuning: the stock pass list as it is.
const passes = geomorph === 2 ? defaultPasses().map(p => p.name !== 'alpineGlaciated' || !Object.keys(tune).length ? p : alpineGlaciatedPassWith(tune)) : defaultPasses().map(p => p.name !== 'alpineGeomorph' || !geomorph ? p : {
  name: p.name,
  run: (d: Parameters<typeof p.run>[0]) => {
    const { volcano } = d.layout
    alpineGeomorph(d, { seed: d.seed, pads: d.layout.spawns, padClear: 60, keep: [{ x: volcano.x, z: volcano.z, radius: volcano.radius * 1.15 }], timings: d.timings }, tune)
  },
})
const t0 = performance.now()
const data = generateTerrain(seed, settings, { passes })
const total = performance.now() - t0
const { heights, resolution: n, cell, size } = data
const half = size / 2
const m = n - 1
let top = -Infinity
for (const y of heights) if (y > top) top = y

const at = (i: number, j: number) => heights[(((j % m) + m) % m) * n + (((i % m) + m) % m)]
function height(x: number, z: number) {
  const fx = (x + half) / cell, fz = (z + half) / cell
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v
}

// --cliffs: the granite pieces the game sets on the ground (alpineCliffs/bands.ts), burnt into a 1 m
// map of the tallest rock over each spot. Without them a view shows the ground alone, and stacks
// standing on a summit in the game were nowhere in the lab's picture of it (#1009).
const rockTop = flags.includes('--cliffs') ? new Float32Array(size * size).fill(-1e9) : null
if (rockTop) {
  const sampler = new HeightSampler(data)
  const pieces = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
  const shell = buildButtress(1), pos = shell.getAttribute('position'), idx = shell.index!
  const wrap = (v: number) => ((v % size) + size) % size
  const rows: { clear: number; text: string }[] = []
  for (const p of pieces) {
    const s = Math.sin(p.yaw), c = Math.cos(p.yaw)
    const X: number[] = [], Y: number[] = [], Z: number[] = []
    for (let k = 0; k < pos.count; k++) {
      const lx = pos.getX(k) * p.sx, lz = pos.getZ(k) * p.sz
      X.push(p.x + lx * c + lz * s + half); Z.push(p.z - lx * s + lz * c + half); Y.push(p.y + pos.getY(k) * p.sy)
    }
    for (let k = 0; k < idx.count; k += 3) {
      const a = idx.getX(k), b = idx.getX(k + 1), d = idx.getX(k + 2)
      const area = (X[b] - X[a]) * (Z[d] - Z[a]) - (X[d] - X[a]) * (Z[b] - Z[a])
      if (Math.abs(area) < 1e-6) continue
      for (let z = Math.ceil(Math.min(Z[a], Z[b], Z[d])); z <= Math.max(Z[a], Z[b], Z[d]); z++) {
        for (let x = Math.ceil(Math.min(X[a], X[b], X[d])); x <= Math.max(X[a], X[b], X[d]); x++) {
          const v = ((x - X[a]) * (Z[d] - Z[a]) - (X[d] - X[a]) * (z - Z[a])) / area
          const w = ((X[b] - X[a]) * (z - Z[a]) - (x - X[a]) * (Z[b] - Z[a])) / area
          if (v < 0 || w < 0 || v + w > 1) continue
          const y = Y[a] + v * (Y[b] - Y[a]) + w * (Y[d] - Y[a]), at = wrap(z) * size + wrap(x)
          if (y > rockTop[at]) rockTop[at] = y
        }
      }
    }
    // How far its top stands over the ground just behind it, on the middle of three lines. A face set
    // into a mountain has the mountain behind it: near nothing. A stack stands clear all round.
    const behind = [-0.6, 0, 0.6].map(k => height(p.x - s * p.sz * 1.1 + c * p.sx * k, p.z - c * p.sz * 1.1 - s * p.sx * k)).sort((a, b) => a - b)[1]
    const clear = p.topY - behind
    rows.push({ clear, text: `${p.x.toFixed(0)},${p.z.toFixed(0)} kind ${p.archetype} top ${p.topY.toFixed(0)} behind ${behind.toFixed(0)} clear ${clear.toFixed(1)} half width ${p.sx.toFixed(0)}` })
  }
  rows.sort((a, b) => b.clear - a.clear)
  console.log(`cliffs: ${rows.length} pieces, ${rows.filter(r => r.clear > 8).length} stand over 8 m clear of the ground behind, ${rows.filter(r => r.clear > 15).length} over 15 m`)
  for (const r of rows.slice(0, 24)) console.log(`cliff ${r.text}`)
}
/** The ground, or the cliff piece standing over it. */
function surface(x: number, z: number) {
  const y = height(x, z)
  if (!rockTop) return y
  const i = ((Math.round(x + half) % size) + size) % size, j = ((Math.round(z + half) % size) + size) % size
  return Math.max(y, rockTop[j * size + i])
}

// The radius the game draws this world at: the sphere with the tile's area, over the roundness.
let roundness = 0.75
try { roundness = Number((await import('../src/world/curve')).curveParam.value) } catch { /* the default stands */ }
roundness = Number(flag('curve', String(roundness)))
const PLANET_R = roundness > 0 ? size / (2 * Math.sqrt(Math.PI)) / roundness : Infinity
console.log(`planet: roundness ${roundness}, drawn radius ${Number.isFinite(PLANET_R) ? PLANET_R.toFixed(0) + ' m' : 'flat'}`)
/**
 * Where a straight line of sight is over the flat world. The game bends what it draws round the
 * camera's ground point (curve.ts): a point d along the ground at height y is drawn (R + y) sin(d / R)
 * along and (R + y) cos(d / R) - R up. This is the inverse, for a ray from an eye at height eyeY
 * that has gone `along` metres level and stands `up` metres above the sea in drawn space.
 */
function sightAt(along: number, up: number): { d: number; y: number } {
  if (!Number.isFinite(PLANET_R)) return { d: along, y: up }
  const rho = Math.hypot(along, up + PLANET_R)
  return { d: Math.atan2(along, up + PLANET_R) * PLANET_R, y: rho - PLANET_R }
}
/** How high a point d along the ground at height y stands as seen from eyeY: rise over run, drawn. */
function elevation(d: number, y: number, eyeY: number): number {
  if (!Number.isFinite(PLANET_R)) return (y - eyeY) / d
  const t = d / PLANET_R
  return ((PLANET_R + y) * Math.cos(t) - PLANET_R - eyeY) / Math.max(1e-6, (PLANET_R + y) * Math.sin(t))
}

const SUN = (() => { const x = -0.55, y = 0.62, z = -0.56, l = Math.hypot(x, y, z); return [x / l, y / l, z / l] })()
const SNOW = 0.64 * top

function shade(x: number, z: number, y: number, dist: number): [number, number, number] {
  const e = cell
  const dx = (surface(x + e, z) - surface(x - e, z)) / (2 * e), dz = (surface(x, z + e) - surface(x, z - e)) / (2 * e)
  const l = Math.hypot(dx, 1, dz), nx = -dx / l, ny = 1 / l, nz = -dz / l
  const lambert = Math.max(0, nx * SUN[0] + ny * SUN[1] + nz * SUN[2])
  const steep = 1 - ny
  let base: [number, number, number]
  if (y < 0.4) base = [40, 70, 90]
  else if (y > SNOW + 40 * (steep - 0.3) && steep < 0.45) base = [235, 238, 242]
  else if (rockTop && y > height(x, z) + 0.5) base = [168, 138, 112] // a cliff piece, told from the ground's own rock
  else if (steep > 0.35) base = [128, 124, 118]
  else if (y < Math.min(140, 0.5 * top)) base = [62, 92, 58]
  else base = [118, 116, 100]
  const light = 0.28 + 0.85 * lambert
  const haze = 1 - Math.exp(-dist / 2600)
  return base.map((c, k) => Math.min(255, Math.round(c * light * (1 - haze) + [172, 190, 214][k] * haze))) as [number, number, number]
}

async function png(file: string, w: number, h: number, rgb: Uint8Array) {
  await sharp(Buffer.from(rgb), { raw: { width: w, height: h, channels: 3 } }).png().toFile(`${out}/${file}`)
}

// Shaded relief of the tile.
{
  const rgb = new Uint8Array(m * m * 3)
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const x = i * cell - half, z = j * cell - half
    const c = shade(x, z, at(i, j), 0)
    rgb.set(c, (j * m + i) * 3)
  }
  await png(`relief-seed${seed}-${tag}.png`, m, m, rgb)
}

/** A raymarched panorama: horizontal field of view `fov` degrees, looking along dir. */
async function panorama(file: string, eye: { x: number; y: number; z: number }, dirX: number, dirZ: number, pitch: number, fov = 80, w = quick ? 800 : 1280, h = quick ? 300 : 480) {
  const rgb = new Uint8Array(w * h * 3)
  const yaw = Math.atan2(dirX, dirZ), f = Math.tan((fov * Math.PI) / 360)
  for (let px = 0; px < w; px++) {
    const sx = ((px + 0.5) / w * 2 - 1) * f
    for (let py = 0; py < h; py++) {
      const sy = (1 - (py + 0.5) / h * 2) * f * h / w
      // Camera basis: forward (yaw, pitch), right, up.
      const cp = Math.cos(pitch), sp = Math.sin(pitch)
      const fx = Math.sin(yaw) * cp, fy = sp, fz = Math.cos(yaw) * cp
      // Right is forward cross up: east when looking north. (It was the other hand until 24 December
      // 2026, so every earlier panorama from this tool is a mirror image.)
      const rx = -Math.cos(yaw), rz = Math.sin(yaw)
      const ux = -Math.sin(yaw) * sp, uy = cp, uz = -Math.cos(yaw) * sp
      let dx = fx + sx * rx + sy * ux, dy = fy + sy * uy, dz = fz + sx * rz + sy * uz
      const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l
      let t = 1, hit = false, colour: [number, number, number] = [0, 0, 0]
      let prevT = 0
      // The ray is straight in drawn space; over the flat world it curves up and away.
      const ch = Math.hypot(dx, dz) || 1e-9, hx = dx / ch, hz = dz / ch
      const under = (c: number): { x: number; z: number; below: boolean } => {
        const p = sightAt(ch * c, eye.y + dy * c)
        const x = eye.x + hx * p.d, z = eye.z + hz * p.d
        return { x, z, below: p.y < Math.max(0, surface(x, z)) }
      }
      while (t < 3200) {
        if (under(t).below) {
          // Refine between the last two samples.
          let a = prevT, b = t
          for (let k = 0; k < 8; k++) {
            const c = (a + b) / 2
            if (under(c).below) b = c; else a = c
          }
          const h = under(b)
          const gy = surface(h.x, h.z)
          colour = gy < 0.2 ? [60, 92, 112] : shade(h.x, h.z, gy, b)
          hit = true
          break
        }
        prevT = t
        t += Math.max(0.5, t * 0.004)
      }
      if (!hit) { const s = Math.max(0, dy); colour = [Math.round(150 - 70 * s), Math.round(180 - 60 * s), Math.round(225 - 30 * s)] }
      rgb.set(colour, (py * w + px) * 3)
    }
  }
  await png(file, w, h, rgb)
}

// The same poses as tools/alpine-geomorph-shots.mjs: the primary lake's far shore, facing the range
// with the most mountain between 250 and 900 m (the central horn excluded), and 120 m over it.
// Pass --plan=x,z,dx,dz to reuse a pose planned on another world.
const volcano = data.layout.volcano
const lake = (data.inlandLakes ?? []).find(l => l.primary) ?? data.inlandLakes?.[0] ?? { x: data.layout.spawns[0].x, z: data.layout.spawns[0].z, radius: 40, surface: 14 }
let best = { score: -1, dx: 0, dz: 1 }
for (let a = 0; a < 72; a++) {
  const ang = a / 72 * Math.PI * 2, dx = Math.sin(ang), dz = Math.cos(ang)
  let score = 0
  for (let r = 250; r <= 900; r += 50) {
    const x = lake.x + dx * r, z = lake.z + dz * r
    if (Math.hypot(x - volcano.x, z - volcano.z) < volcano.radius * 1.2) continue
    score += Math.max(0, height(x, z) - lake.surface)
  }
  if (score > best.score) best = { score, dx, dz }
}
const planned = flag('plan', '')
const [px, pz, pdx, pdz] = planned ? planned.split(',').map(Number) : [lake.x - best.dx * (lake.radius + 18), lake.z - best.dz * (lake.radius + 18), best.dx, best.dz]
console.log(`plan: --plan=${px.toFixed(1)},${pz.toFixed(1)},${pdx.toFixed(4)},${pdz.toFixed(4)}`)
// Over the water near the shore, 9 m up, looking across the lake (as the capture tool does).
const over = lake.radius * 0.8, toShore = lake.radius + 18 - over
if (!quick) await panorama(`lake-seed${seed}-${tag}.png`, { x: px + pdx * toShore, z: pz + pdz * toShore, y: lake.surface + 9 }, pdx, pdz, 0.12, 62)
if (!quick) await panorama(`valley-seed${seed}-${tag}.png`, { x: px, z: pz, y: lake.surface + 120 }, pdx, pdz, -0.02, 70)
for (const view of flags.filter(f => f.startsWith('--view='))) {
  const [name, ...v] = view.slice(7).split(',')
  const [x, y, z, dx, dz, pitch] = v.map(Number)
  await panorama(`${name}-seed${seed}-${tag}.png`, { x, y: Math.max(y, height(x, z) + 2.2), z }, dx, dz, pitch, 70)
}
// --probe=x,z,r: the tallest rise across one 4 m cell within r metres of a point, and where. A
// rise of tens of metres across one cell is drawn as a flat plane standing on edge.
for (const probe of flags.filter(f => f.startsWith('--probe='))) {
  const [qx, qz, qr] = probe.slice(8).split(',').map(Number)
  let worst = 0, wx = 0, wz = 0, over12 = 0, cells = 0
  for (let x = qx - qr; x <= qx + qr; x += cell) for (let z = qz - qr; z <= qz + qr; z += cell) {
    const y = height(x, z), rise = Math.max(Math.abs(height(x + cell, z) - y), Math.abs(height(x, z + cell) - y))
    cells++
    if (rise > 12) over12++
    if (rise > worst) { worst = rise; wx = x; wz = z }
  }
  console.log(`probe ${qx},${qz} within ${qr} m: tallest rise across one cell ${worst.toFixed(1)} m at ${wx.toFixed(0)},${wz.toFixed(0)}; ${over12} of ${cells} cells rise over 12 m (72 degrees)`)
}
const pad = data.layout.spawns[0]
// What the player sees on arrival (#1009): four looks from the pad at a driver's eye height. A range
// that only reads from the air is not one the player has.
if (flags.includes('--pad')) {
  console.log(`pad: ${pad.x.toFixed(1)},${pad.z.toFixed(1)} ground ${height(pad.x, pad.z).toFixed(1)}`)
  // Rock in sight from the pad, as a number, along sight lines over the round planet. The pad stands
  // in trees: about 15 m tall and 60 m off, they hide whatever stands under 14 degrees. So for each of 72 bearings, walk outward, keep the
  // skyline so far, and note the highest steep ground (over 35 degrees) that is on or near that
  // skyline and over the trees. The share of bearings with any is what a driver sees of the range.
  {
    const eye = height(pad.x, pad.z) + 3, trees = Math.tan(14 * Math.PI / 180), steep = Math.tan(35 * Math.PI / 180)
    let seen = 0
    const byQuarter = [0, 0, 0, 0]
    // Stature: how high the skyline stands, in degrees, per bearing. Rock in sight says a wall is
    // there; this says whether it reads as a mountain or a bank.
    const skies: number[] = []
    for (let a = 0; a < 72; a++) {
      const dx = Math.sin(a / 72 * Math.PI * 2), dz = -Math.cos(a / 72 * Math.PI * 2)
      let sky = -Infinity, rock = -Infinity
      for (let r = 24; r <= 900; r += 6) {
        const x = pad.x + dx * r, z = pad.z + dz * r
        const y = height(x, z), e = elevation(r, y, eye)
        const g = Math.hypot(height(x + 4, z) - height(x - 4, z), height(x, z + 4) - height(x, z - 4)) / 8
        if (g > steep && e >= sky - 0.01 && e > rock) rock = e
        if (e > sky) sky = e
      }
      if (rock > trees) { seen++; byQuarter[Math.floor(((a + 9) % 72) / 18)]++ }
      skies.push(Math.atan(sky) * 180 / Math.PI)
    }
    skies.sort((p, q) => p - q)
    console.log(`padsky: skyline degrees median ${skies[36].toFixed(1)}, upper quarter ${skies[54].toFixed(1)}, top ${skies[71].toFixed(1)}`)
    console.log(`padrock: ${seen} of 72 bearings show rock over the trees; by quarter n ${byQuarter[0]} e ${byQuarter[1]} s ${byQuarter[2]} w ${byQuarter[3]} (of 18 each)`)
  }
  // The ground's height along eight bearings from the pad, every 50 m to 600 m: where the walls
  // stand and how far back, which the two numbers above do not say.
  for (let a = 0; a < 8; a++) {
    const dx = Math.sin(a / 8 * Math.PI * 2), dz = -Math.cos(a / 8 * Math.PI * 2)
    const row: string[] = []
    for (let r = 50; r <= 600; r += 50) row.push(height(pad.x + dx * r, pad.z + dz * r).toFixed(0).padStart(4))
    console.log(`padprofile ${['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'][a].padEnd(2)}:${row.join('')}`)
  }
  if (!quick) for (const [name, dx, dz] of [['n', 0, -1], ['e', 1, 0], ['s', 0, 1], ['w', -1, 0]] as const) {
    await panorama(`pad-${name}-seed${seed}-${tag}.png`, { x: pad.x, y: height(pad.x, pad.z) + 3, z: pad.z }, dx, dz, 0.1, 70)
  }
}

// Shape measurements over mountain ground (above 120 m).
let count = 0, steep35 = 0, steep50 = 0, crestCurv = 0, crestCells = 0, sumSlope = 0
const grade = new Float32Array(m * m)
for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
  const y = at(i, j)
  const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * cell), gz = (at(i, j + 1) - at(i, j - 1)) / (2 * cell)
  const s = Math.hypot(gx, gz)
  grade[j * m + i] = s
  if (y < 120) continue
  count++
  sumSlope += s
  if (s > Math.tan(35 * Math.PI / 180)) steep35++
  if (s > Math.tan(50 * Math.PI / 180)) steep50++
  // A crest: higher than both neighbours along some axis. Curvature across it, per metre.
  const lap = [at(i - 1, j) + at(i + 1, j) - 2 * y, at(i, j - 1) + at(i, j + 1) - 2 * y,
    (at(i - 1, j - 1) + at(i + 1, j + 1) - 2 * y) / 2, (at(i - 1, j + 1) + at(i + 1, j - 1) - 2 * y) / 2]
  const min = Math.min(...lap)
  if (min < 0 && (y > at(i - 1, j) && y > at(i + 1, j) || y > at(i, j - 1) && y > at(i, j + 1))) {
    crestCurv += -min / (cell * cell)
    crestCells++
  }
}
// Drainage: D8 flow accumulation over the whole tile; count cells draining over 0.05 km^2.
const order = Array.from({ length: m * m }, (_, k) => k).sort((a, b) => heights[Math.floor(b / m) * n + b % m] - heights[Math.floor(a / m) * n + a % m])
const area = new Float32Array(m * m).fill(cell * cell)
for (const k of order) {
  const i = k % m, j = Math.floor(k / m), y = at(i, j)
  let best = -1, drop = 0
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    if (!di && !dj) continue
    const d = (y - at(i + di, j + dj)) / Math.hypot(di, dj)
    if (d > drop) { drop = d; best = (((j + dj) % m + m) % m) * m + ((i + di) % m + m) % m }
  }
  if (best >= 0) area[best] += area[k]
}
let channels = 0, mountainChannels = 0
for (let k = 0; k < m * m; k++) if (area[k] > 50000) { channels++; if (heights[Math.floor(k / m) * n + k % m] > 120) mountainChannels++ }

const stats = {
  seed, geomorph, tag, generationMs: +total.toFixed(1), timings: Object.fromEntries(Object.entries(data.timings).map(([k, v]) => [k, +(+v).toFixed(2)])),
  summit: +top.toFixed(1), mountainCells: count,
  meanSlopeDeg: +(Math.atan(sumSlope / count) * 180 / Math.PI).toFixed(1),
  steepOver35: +(steep35 / count).toFixed(3), steepOver50: +(steep50 / count).toFixed(3),
  crestCurvaturePerM: +(crestCurv / crestCells).toFixed(4), crestShare: +(crestCells / count).toFixed(3),
  channelCells: channels, mountainChannelCells: mountainChannels,
  pad: { x: +pad.x.toFixed(1), z: +pad.z.toFixed(1), y: +height(pad.x, pad.z).toFixed(2) },
}
await writeFile(`${out}/stats-seed${seed}-${tag}.json`, JSON.stringify(stats, null, 1))
console.log(JSON.stringify(stats))
