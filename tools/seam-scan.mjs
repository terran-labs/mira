/**
 * Inspect rendered terrain for narrow ridges (#1686) and broad bed edges (#1684). Report only.
 * In a queued capture: node tools/seam-scan.mjs desktop  (or phone-medium)
 * Options: --world=swamp --seed=517214 --places=5 --directions=3 --hour=13.52
 * --replay=pose.json takes a saved view from results.json instead of sampling.
 * --merge=folder1,folder2 rebuilds the gallery from finished surveys.
 */
import { chromium } from 'playwright-core'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const option = (key, fallback) => process.argv.find(a => a.startsWith('--' + key + '='))?.split('=')[1] ?? fallback
const out = option('out', process.env.NEXUS_OUT)
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const replay = option('replay') && read(option('replay'))
const phone = (replay?.profile ?? process.argv[2]) === 'phone-medium'
if (!out || (!option('merge') && !replay && !['desktop', 'phone-medium'].includes(process.argv[2]))) {
  throw Error('Specify desktop or phone-medium and an output directory via NEXUS_OUT or --out')
}
const profile = phone ? 'phone-medium' : 'cinematic',
  level = phone ? 2 : 4
const worlds = 'volcanic desert alpine archipelago ice obsidian badlands moon swamp ares'
const seed = replay?.seed ?? Number(option('seed', 517214))

// Run in the page. Signed local contrast on both sides of the centre.
// A single step has no return edge. Sample each channel to catch coloured glints.
function installDetector() {
  // Average 4 by 4 blocks before looking for steps. Comparing with exactly
  // the same view without geology rejects silhouettes and cast shadows.
  const tones = new WeakMap()
  function tone(frame) {
    if (tones.has(frame)) return tones.get(frame)
    const { pixels, width, height } = frame
    const w = width >> 2, h = height >> 2, grid = new Float32Array(w * h)
    for (let y = 0; y < h * 4; y++) for (let x = 0; x < w * 4; x++) {
      const i = (y * width + x) * 4
      grid[(y >> 2) * w + (x >> 2)] += (pixels[i] + 2 * pixels[i + 1] + pixels[i + 2]) / 64
    }
    const result = { grid, w, h }
    tones.set(frame, result)
    return result
  }

  // The step must persist farther out on both sides. A narrow stripe
  // returns to its original tone there. Reject gradual ramps as well.
  function borderSignal(frame, { a, b, vertical }, ref) {
    const { grid, w } = tone(frame), s = vertical ? 1 : w
    const dx = (b[0] - a[0]) / 124, dy = (b[1] - a[1]) / 124
    let change = 0, outer = 0, residual = 0
    // Each quarter must step in the same direction. Average along
    // the line before comparing so individual flecks of grit cancel.
    for (let j = 0; j < 32; j += 8) {
      let near = 0, far = 0, control = 0
      for (let k = j; k < j + 8; k++) {
        const i = ((a[1] >> 2) + Math.round(k * dy)) * w + (a[0] >> 2) + Math.round(k * dx)
        near += grid[i + s] - grid[i - s]
        far += grid[i + 3 * s] - grid[i - 3 * s]
        if (ref) control += ref[i + s] - ref[i - s]
      }
      if (Math.abs(near) < 14 || near * change < 0 || near * far <= 0) return 0
      change += near
      outer += far
      residual += Math.abs(control)
    }
    if (residual > Math.abs(change) * 0.25 || Math.abs(outer) < Math.abs(change) * 0.4 || Math.abs(outer) > Math.abs(change) * 1.8) return 0
    return change
  }
  window.findBorders = (frame, control) => {
    const { w, h } = tone(frame), ref = tone(control).grid, found = []
    for (const vertical of [false, true]) {
      const width = vertical ? h : w, height = vertical ? w : h
      const point = (u, v) => (vertical ? [v, u] : [u, v]).map(n => 4 * n + 2)
      for (let x = 0; x + 32 <= width; x += 16) for (let dy = -30; dy <= 30; dy += 2) {
        for (let y = 4 - Math.min(0, dy); y < height - 4 - Math.max(0, dy); y++) {
          const line = { vertical, a: point(x, y), b: point(x + 31, y + dy) }
          const delta = borderSignal(frame, line, ref)
          if (Math.abs(delta) >= 96) found.push({ ...line, border: true, sign: Math.sign(delta), score: Math.round(Math.abs(delta) * 4) })
        }
      }
    }
    return found.sort((a, b) => b.score - a.score)
  }
  function ridge(p, i, stride) {
    let best = 0
    for (let c = i; c < i + 3; c++) {
      const v = p[c],
        left = p[c - stride],
        right = p[c + stride]
      if ((v - left) * (v - right) < 0) continue
      const a = v - p[c - 4 * stride],
        b = v - p[c + 4 * stride]
      if (a * b <= 0) continue
      const sign = Math.sign(a)
      const jump = Math.min(Math.abs(a), Math.abs(b), sign * (v - p[c - 3 * stride]), sign * (v - p[c + 3 * stride]))
      if (jump > Math.abs(best) && Math.min(sign * (v - p[c - 2 * stride]), sign * (v - p[c + 2 * stride])) >= jump * 0.35) best = sign * jump
    }
    return best
  }

  // Short overlapping straight sections follow shallow arcs. Vote by intercept
  // over a 96 pixel strip, allowing the line to break into dashes.
  window.findLines = ({ pixels, width: w, height: h }) => {
    const found = []
    for (const vertical of [false, true]) {
      const width = vertical ? h : w,
        height = vertical ? w : h,
        stride = vertical ? 4 : w * 4
      const field = new Int16Array(width * height)
      const columns = Array.from({ length: width }, () => [])
      for (let x = 0; x < width; x++)
        for (let y = 4; y < height - 4; y++) {
          const d = ridge(pixels, 4 * (vertical ? x * w + y : y * w + x), stride)
          if (Math.abs(d) >= 10) {
            field[x * height + y] = d
            columns[x].push(y)
          }
        }
      for (let start = 0; start <= width - 64; start += 48) {
        const end = Math.min(width, start + 96)
        for (let k = -16; k <= 16; k++) {
          const votes = new Uint16Array(2 * (height + 104)),
            slope = k / 16
          for (let x = start; x < end; x++) {
            const dy = 52 - Math.round(slope * (x - start - 48))
            for (const y of columns[x]) {
              const n = 2 * (y + dy) + (field[x * height + y] > 0 ? 1 : 0)
              votes[n]++
              votes[n + 2]++
              votes[n - 2]++
            }
          }
          for (let i = 0; i < votes.length; i++) {
            if (votes[i] < 36 || votes[i] < votes[i - 2] || votes[i] <= votes[i + 2]) continue
            const sign = i % 2 ? 1 : -1,
              intercept = (i >> 1) - 52
            let first,
              last,
              count = 0,
              strength = 0,
              run = 0,
              longest = 0,
              gap = 0
            for (let x = start; x < end; x++) {
              const y = intercept + Math.round(slope * (x - start - 48))
              if (y < 4 || y >= height - 4) continue
              const j = x * height + y
              const d = Math.max(sign * field[j - 1], sign * field[j], sign * field[j + 1])
              if (d <= 0) {
                run = 0
                continue
              }
              if (last !== undefined) gap = Math.max(gap, x - last - 1)
              first ??= x
              last = x
              count++
              strength += Math.min(d, 60)
              longest = Math.max(longest, ++run)
            }
            if (count < 36 || longest < 7 || last - first < 59 || gap > 22) continue
            const point = x => {
              const y = intercept + Math.round(slope * (x - start - 48))
              return vertical ? [y, x] : [x, y]
            }
            found.push({ a: point(first), b: point(last), sign, vertical, count, score: Math.round((strength * count) / 96) })
          }
        }
      }
    }
    return found.sort((a, b) => b.score - a.score)
  }
  window.strength = (frame, line, offset = 0) => {
    const { pixels, width: w } = frame
    const { a, b, vertical, sign } = line,
      stride = vertical ? 4 : 4 * w
    const n = b[+vertical] - a[+vertical]
    let total = 0
    if (line.border) return Math.max(0, sign * borderSignal(frame, line))
    for (let i = 0; i <= n; i++) {
      const [x, y] = a.map((v, j) => Math.round(v + ((b[j] - v) * i) / n))
      const p = 4 * (y * w + x) + offset * stride
      total += Math.max(0, ...[-1, 0, 1].map(k => sign * ridge(pixels, p + k * stride, stride)))
    }
    return total
  }
}

// World coordinates, water levels, road distances and clearing radii come from
// the running game. Exclude scene objects by identity before drawing the frame.
function setup({ seed, look, places, directions, level, hour, replay }) {
  const { game: g, terrain: t, camera, params } = mira,
    d = t.data,
    cam = g.camera,
    V = cam.position.constructor
  if (d.seed !== seed || params.get('terrain.look').value !== look) throw Error('Unexpected terrain recipe or seed')
  g.quality.setAuto(false)
  g.quality.setLevel(level)
  g.input.external.brakes = true
  params.set('sun.dayLength', 0)
  params.set('sun.timeOfDay', hour)
  const height = (x, z) => t.sampler.heightAt(x, z)
  const wrap = x => x - Math.round(x / d.size) * d.size
  const clearings = [...d.layout.spawns.map(p => ({ ...p, r: 32 })), ...(d.architectures ?? []).map(p => ({ ...p, r: p.radius * p.scale + 3 }))]
  if (d.monument) clearings.push({ ...d.monument, r: d.monument.radius })
  for (const p of d.spaceBases ?? []) {
    clearings.push({ ...p, r: Math.max(p.footprintRadius ?? 0, p.plinthRadius ?? 0) + 3 })
    const disc = p.plan?.arrivalDisc
    if (!disc) continue
    const c = Math.cos(p.yaw),
      s = Math.sin(p.yaw)
    clearings.push({ x: p.x + disc.x * c + disc.z * s, z: p.z - disc.x * s + disc.z * c, r: disc.radius + 3 })
  }
  const built = (x, z) => {
    const cell = a => Math.round((wrap(a) + d.size / 2) / d.cell)
    return d.roadDist[cell(z) * d.resolution + cell(x)] < 9 || clearings.some(p => Math.hypot(wrap(x - p.x), wrap(z - p.z)) < p.r)
  }
  const wet = (x, z) => t.liquidLevelAt(x, z) > height(x, z)
  let state = seed
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  const caves = (d.caverns ?? []).filter(c => !wet(c.x, c.z))
  const views = []
  for (let place = 0; place < places && !replay; place++) {
    let eye,
      yaw = rand() * Math.PI * 2,
      kind = 'ground'
    let pitch = -0.13
    if ((look === 2 || look === 3) && place % 3 === 0) {
      // Aim uphill at turf in the slope range where the rib mask grows.
      for (let i = 0; i < 4000; i++) {
        const x = (rand() - 0.5) * d.size, z = (rand() - 0.5) * d.size
        const n = new V(), y = t.sampler.heightAndNormalAt(x, z, n)
        if (n.y > 0.95 || n.y < 0.865 || built(x, z) || wet(x, z) || t.surfaceAt(x, z) !== 'grass') continue
        yaw = Math.atan2(-n.x, -n.z)
        const u = x - Math.sin(yaw) * 42, v = z - Math.cos(yaw) * 42, floor = height(u, v)
        if (built(u, v) || wet(u, v) || y <= floor + 4) continue
        if ([0.25, 0.5, 0.75].some(f => height(u + (x - u) * f, v + (z - v) * f) >= (floor + 2.4) * (1 - f) + y * f)) continue
        eye = [u, floor + 2.4, v]
        pitch = (y - eye[1]) / 42
        kind = 'grass'
        break
      }
    }
    if (!eye && place % 3 === 2 && caves.length) {
      const c = caves.splice(Math.floor(rand() * caves.length), 1)[0]
      const x = c.x - c.dirX * 18,
        z = c.z - c.dirZ * 18
      eye = [x, Math.max(c.y, height(x, z), t.liquidLevelAt(x, z)) + 2, z]
      yaw = Math.atan2(c.dirX, c.dirZ)
      kind = 'cave'
    } else if (!eye) {
      for (let i = 0; i < 1800; i++) {
        const x = (rand() - 0.5) * d.size,
          z = (rand() - 0.5) * d.size,
          y = height(x, z)
        if (built(x, z) || wet(x, z) || Math.abs(y - height(x + 2, z)) > 2) continue
        if (place % 3 === 1 && i < 1600) {
          const a = rand() * Math.PI * 2,
            u = x + Math.sin(a) * 22,
            v = z + Math.cos(a) * 22
          if (!wet(u, v)) continue
          yaw = a
          kind = t.liquidKindAt(u, v) === 'lava' ? 'lava' : 'shore'
        }
        eye = [x, y + 2.4, z]
        break
      }
    }
    if (!eye) throw Error('No dry camera site')
    for (let j = 0; j < directions; j++) {
      const a = yaw + (j % 2 ? 1 : -1) * Math.ceil(j / 2) * (kind === 'ground' ? 2.1 : 0.72)
      views.push({ eye, axis: [Math.sin(a), kind === 'cave' ? 0 : pitch, Math.cos(a)], place, kind, hour, fov: 80 })
    }
  }
  const wait = async n => {
    for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame)
  }
  const switches = {
    geology: ['terrain.cliffGeology'],
    beds: ['terrain.bedThrow'],
    relief: ['terrain.microDisplacement'],
    far: ['terrain.rtin'],
    shadows: ['light.shadowStrength', 'light.landShadowStrength', 'weather.cloudShadows'],
    fog: ['weather.fogDensity', 'weather.fogDayDensity', 'weather.fogNightDensity'],
  }
  const original = Object.fromEntries(
    Object.values(switches)
      .flat()
      .map(k => [k, params.get(k).value]),
  )
  const radius = d.size / (2 * Math.sqrt(Math.PI) * params.get('world.curve').value)
  // Back-project sampled points on each candidate. Reject roads, pads and
  // liquid boundaries on the first surface hit, including the curved horizon.
  const masked = ([x, y], w, h) => {
    const ray = new V((2 * x) / w - 1, 1 - (2 * y) / h, 0.5).unproject(cam).sub(cam.position).normalize()
    for (let dist = 0.5; dist < d.size * 0.65; dist += Math.max(0.5, dist * 0.012)) {
      const u = cam.position.x + dist * ray.x,
        v = cam.position.z + dist * ray.z
      const ground = height(u, v),
        water = t.liquidLevelAt(u, v),
        top = Math.max(ground, water)
      const drop = isFinite(radius) ? (radius + top) * (1 - Math.cos((Math.hypot(ray.x, ray.z) * dist) / radius)) : 0
      if (cam.position.y + dist * ray.y > top - drop) continue
      if (built(u, v) || water >= ground - 0.15) return true
      const r = Math.max(0.75, (dist * 10) / h)
      return [
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
      ].some(([a, b]) => wet(u + a, v + b))
    }
    return true
  }
  const expose = () =>
    g.scene.traverse(o => {
      if (!o.isMesh && !o.isPoints && !o.isLine && !o.isSprite) return
      if (['terrain', 'cave-rock', 'sky-dome'].includes(o.material?.name)) return
      for (let p = o; p; p = p.parent) {
        if (p === t.meshes.group) return
        if (p === t.volcanics.group && !/spray|geyser|smoke|flame|motes|foam|spark|bubble/i.test(o.name + ' ' + o.material?.name)) return
      }
      o.layers.mask = 0
    })
  const frame = async mode => {
    for (const [key, value] of Object.entries(original)) {
      const next = switches[mode]?.includes(key) ? 0 : value
      if (params.get(key).value !== next) params.set(key, next)
    }
    await wait(4)
    await g.beginCapture({ seed: 'seam-scan', epochMs: 1798673000000 })
    try {
      for (let i = 0; i < 10; i++) {
        expose()
        if (!g.stepFrame(1000 / 30, { grab: i === 9 })) throw Error('Lost frame')
      }
      return await g.captureFrame('rgba')
    } finally {
      await g.endCapture()
    }
  }
  window.scan = async view => {
    const eye = new V(...view.eye),
      axis = new V(...view.axis).normalize()
    // Keep the camera on the player's wrapped tile. The directed camera
    // eases, bends its aim and rises over hills. The link lens stands still.
    const body = mira.player.body.translation()
    eye.x = body.x + wrap(eye.x - body.x)
    eye.z = body.z + wrap(eye.z - body.z)
    camera.clearCinematicPose()
    camera.holdPose({
      x: eye.x,
      y: eye.y,
      z: eye.z,
      yaw: Math.atan2(-axis.x, -axis.z),
      pitch: Math.asin(axis.y),
      fov: view.fov,
      uprightFov: view.fov,
    })
    await wait(28)
    const matched = () =>
      cam.position.distanceTo(eye) < 0.001 && cam.getWorldDirection(new V()).dot(axis) > 0.9999999 && Math.abs(cam.fov - view.fov) < 0.001
    const base = await frame(),
      { width: w, height: h } = base
    if (!matched()) throw Error('Camera moved to ' + cam.position.toArray() + ' FOV ' + cam.fov)
    let lines = []
    const bare = original['terrain.cliffGeology'] && params.get('terrain.cliffGeologyDetail').value ? await frame('geology') : null
    if (bare && (!matched() || bare.width !== w || bare.height !== h)) throw Error('Unmatched geology control')
    const candidates = window.findLines(base).concat(bare ? window.findBorders(base, bare) : [])
    for (const line of candidates) {
      const { a, b } = line,
        at = f => a.map((v, j) => v + (b[j] - v) * f),
        [x, y] = at(0.5)
      if (lines.some(l => l.border === line.border && Math.hypot(l.x - x, l.y - y) < 95)) continue
      // On textured ground one can draw a line through almost any set of
      // highlights. Require a ridge to stand out from four parallel controls.
      if (Math.min(...a, ...b) < 16 || Math.max(a[0], b[0]) >= w - 16 || Math.max(a[1], b[1]) >= h - 16) continue
      const signal = window.strength(base, line)
      if (!signal || (line.border && window.strength(bare, line) >= signal * 0.25)) continue
      if (!line.border && signal < [-10, -6, 6, 10].reduce((sum, k) => sum + window.strength(base, line, k), 0)) continue
      if ([0.5, 0.1, 0.9, 0.3, 0.7].some(f => masked(at(f), w, h))) continue
      lines.push({ ...line, x, y, vanished: [] })
    }
    // The ray test approximates waves and the curved horizon. Verify the
    // signal remains when the game's liquid meshes leave the draw list.
    if (lines.length) {
      const liquid = t.volcanics.group,
        visible = liquid.visible
      try {
        liquid.visible = false
        const dry = await frame()
        if (dry.width !== w || dry.height !== h || !matched()) throw Error('Unmatched dry control')
        lines = lines.filter(l => window.strength(dry, l) >= 0.65 * window.strength(base, l))
      } finally {
        liquid.visible = visible
      }
    }
    for (const mode of Object.keys(switches)) {
      if (!lines.length) break
      if (!switches[mode].some(key => original[key])) continue
      const changed = mode === 'geology' ? bare : await frame(mode)
      if (!changed) continue
      if (changed.width !== w || changed.height !== h || !matched()) throw Error('Unmatched switch view')
      for (const line of lines) if (window.strength(changed, line) < 0.25 * window.strength(base, line)) line.vanished.push(mode)
    }
    for (const [key, value] of Object.entries(original)) if (params.get(key).value !== value) params.set(key, value)
    // A cast shadow can itself depend on the relief. Keep a broad
    // candidate only if the independent shadow control still shows it.
    lines = lines.filter(l => !l.border || !l.vanished.includes('shadows'))
    if (lines.length) {
      const opaque = frame => {
        const image = new ImageData(new Uint8ClampedArray(frame.pixels), w, h)
        for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
        return image
      }
      const image = opaque(base), control = lines.some(l => l.border) && opaque(bare)
      for (const l of lines) {
        const canvas = new OffscreenCanvas(300, l.border ? 360 : 180),
          ctx = canvas.getContext('2d')
        const left = Math.min(w - 300, Math.max(0, Math.round(l.x) - 150)),
          top = Math.min(h - 180, Math.max(0, Math.round(l.y) - 90))
        l.origin = [left, top]
        ctx.putImageData(image, -left, -top)
        if (l.border) ctx.putImageData(control, -left, 180 - top, left, top, 300, 180)
        const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
        let data = ''
        for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192))
        l.image = btoa(data)
      }
    }
    return {
      eye: eye.toArray(),
      axis: axis.toArray(),
      level: g.quality.governor.level,
      backend: g.backend,
      mobile: g.quality.governor.mobile,
      size: [w, h],
      lines,
    }
  }
  return replay ? [replay] : views
}

const records = []
function save() {
  const ranked = records.flatMap(v => v.lines.map(l => ({ ...l, v }))).sort((a, b) => b.score - a.score)
  writeFileSync(join(out, 'results.json'), JSON.stringify(records, null, 2))
  const places = new Set(records.map(r => [r.world, r.seed, r.place].join('/')))
  const seen = new Set()
  writeFileSync(
    join(out, 'index.html'),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Terrain seams</title>
<style>body{font:16px/1.5 system-ui;margin:4%;background:#101818;color:#eef6f2}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));gap:24px}
article{background:#213030;padding:12px}svg{width:100%;image-rendering:pixelated}svg:hover line{display:none}small{color:#b5cdca}a{color:#9ce1d0}</style>
<h1>Terrain seams</h1><p>${ranked.length} candidates in ${records.length} views of ${places.size} places. Strongest first. Hover to hide the guide or tap for the original crop.</p>
<p>Broad borders include the same crop without geology below. Switches listed below reduced contrast by at least 75%. The beds switch removes fault displacement. A shift can also move an edge out of the sample. <a href="results.json">Camera records</a></p>
<label><input type="checkbox" checked onchange="document.querySelector('main').classList.toggle('all',!this.checked)"> Show only the strongest of each kind at each place</label>
<style>main:not(.all) .repeat{display:none}</style>
<main>${ranked
      .map(
        (
          { v, a, b, origin: [x, y], file, sign, vanished, score, border },
          i,
        ) => {
          const key = [v.world, v.seed, v.place, !!border].join('/')
          const repeat = seen.has(key)
          seen.add(key)
          return `<article class="${repeat ? 'repeat' : ''}"><b>${i + 1}. ${v.world} ${v.seed} · ${v.kind} · ${v.profile}</b>
<a href="${file}"><svg viewBox="0 0 300 ${border ? 360 : 180}"><image href="${file}" width="300" height="${border ? 360 : 180}"/><line x1="${a[0] - x}" y1="${a[1] - y}" x2="${b[0] - x}" y2="${b[1] - y}" stroke="#ffb733" stroke-dasharray="3 6" opacity=".75"/></svg></a>
${border ? 'Broad border' : sign > 0 ? 'Bright line' : 'Dark line'} · score ${score} · vanished with ${vanished.join(', ') || 'no switch'}<br><small>Eye ${v.eye.map(n => n.toFixed(1)).join(', ')}<br>Direction ${v.axis.map(n => n.toFixed(3)).join(', ')} · level ${v.level}</small></article>`
        },
      )
      .join('')}</main>`,
  )
}

async function scan(browser, world) {
  const page = await browser.newPage(
    phone
      ? {
          viewport: { width: 411, height: 796 },
          isMobile: true,
          hasTouch: true,
          userAgent: 'Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36',
        }
      : { viewport: replay?.viewport ?? { width: 2040, height: 1187 } },
  )
  try {
    await page.addInitScript(v => localStorage.setItem('mira.graphics.profile', v), phone ? '1' : '2')
    page.on('pageerror', e => console.error(world, e.message))
    const url = new URL(process.env.NEXUS_URL)
    url.search = new URLSearchParams({ planet: world, seed, capture: 1, bots: 0, daydream: 0, autoplay: 1, vehicle: 'buggy', gfx: level })
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 150000 })
    await page.waitForFunction(
      () =>
        window.mira?.shell?.playing &&
        !mira.shell.transitioning &&
        mira.player?.object?.visible &&
        !mira.materialize.isMaterializing(mira.player) &&
        !mira.materialize.isHeld(mira.player),
      null,
      { timeout: 180000 },
    )
    await page.evaluate(installDetector)
    const views = await page.evaluate(setup, {
      seed,
      level,
      look: worlds.split(' ').indexOf(world),
      places: Number(option('places', 5)),
      directions: Number(option('directions', 3)),
      hour: replay?.hour ?? Number(option('hour', 13.52)),
      replay,
    })
    for (const pose of views) {
      const { eye, axis, fov, kind, place, hour } = pose
      const view = await page.evaluate(
        v => Promise.race([window.scan(v), new Promise((_, reject) => setTimeout(() => reject(Error('View timed out')), 90000))]),
        { eye, axis, fov },
      )
      console.log(world, seed, profile, view.backend, view.level, view.mobile, place, kind, view.lines.length)
      if (view.level !== level || view.mobile !== phone || view.backend !== 'webgpu') throw Error('Wrong renderer or profile')
      for (const [i, l] of view.lines.entries()) {
        l.file = `${profile}-${world}-${seed}-${records.length}-${i}.png`
        writeFileSync(join(out, l.file), Buffer.from(l.image, 'base64'))
        delete l.image
      }
      records.push({ world, seed, profile, fov, kind, place, hour, ...view })
    }
  } finally {
    await page.close()
  }
}

mkdirSync(out, { recursive: true })
if (option('merge')) {
  for (const dir of option('merge').split(','))
    for (const v of read(join(dir, 'results.json'))) {
      for (const l of v.lines) {
        if (basename(l.file) !== l.file || !/^[a-z0-9-]+\.png$/.test(l.file)) throw Error('Invalid crop name')
        copyFileSync(join(dir, l.file), join(out, l.file))
      }
      records.push(v)
    }
  save()
} else {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  try {
    for (const world of replay ? [replay.world] : option('world', worlds).split(/[ ,]+/)) {
      try {
        await scan(browser, world)
      } catch (error) {
        console.error(world, error)
        process.exitCode = 1
      } finally {
        save()
      }
    }
  } finally {
    await browser.close()
  }
}
