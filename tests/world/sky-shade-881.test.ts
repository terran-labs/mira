/**
 * #881: the sky's land shade against the land as it is drawn.
 *
 * Bug caught: the sky read the ground's shadow map, whose ray climbs by a rule for a flat world.
 * The land and sky are drawn on a sphere, where the line to the sun climbs faster, so at a high sun
 * the shadow stood hundreds of metres too tall and a dark wedge crossed open sky beside a visible sun.
 *
 * The check does not know how the map is made. It walks the straight line from a drawn point to
 * the sun and asks whether drawn land stands in the way.
 */
import { describe, expect, it } from 'vitest'
import { SHAFT_SOFT, shaftLand, shaftTile } from '../../src/world/sky/atmoNodes'
import { MIST_GROUND, SKY_SHADE_CELLS, SKY_SHADE_MOVE, createSkyShade, createSkyShadeSweep, mistShadeTop } from '../../src/world/weather/skyShade'
import { SHADE_CELLS, sampleShadeGround, sweepTerrainShade } from '../../src/world/weather/terrainShade'
import { seaLevel, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { params } from '../../shared/params'
import { curveFactor, curveRadius, updateCurve } from '../../src/world/curve'
import { DataUtils, Vector3 } from 'three/webgpu'

type V = [number, number, number]
interface World { size: number; roundness: number; peak: number }
/** A 2 km world at the shipped roundness, the roundest and nearly flat ones the setting allows, and a larger world. */
const WORLDS: World[] = [
  { size: 2048, roundness: 0.75, peak: 420 },
  { size: 2048, roundness: 1.8, peak: 200 },
  { size: 2048, roundness: 0.1, peak: 420 },
  { size: 4096, roundness: 0.75, peak: 700 },
]
/** Degrees: dusk, morning, the owner's frame, near noon. */
const SUNS = [7, 20, 34, 60]
const CAM = { x: 470, y: 60, z: -280 }

function setup(world: World, sunDeg: number) {
  const { size, peak } = world, R = curveRadius(size, world.roundness), k = size / 2048
  const wrap = (v: number) => v - size * Math.round(v / size)
  const hill = (x: number, z: number, cx: number, cz: number, h: number, w: number) => h * Math.exp(-(wrap(x - cx) ** 2 + wrap(z - cz) ** 2) / (2 * w * w))
  // A tall peak a little to one side of the sun, with a long shoulder, and a hill behind the camera.
  const land = (x: number, z: number) => 6 + hill(x, z, CAM.x - 300 * k, CAM.z - 60 * k, peak, 95 * k) + hill(x, z, CAM.x - 260 * k, CAM.z - 330 * k, peak * 0.5, 140 * k) + hill(x, z, CAM.x + 350 * k, CAM.z + 90 * k, peak * 0.3, 90 * k)
  const e = sunDeg * Math.PI / 180, az = 2.9, sun: V = [Math.cos(e) * Math.cos(az), Math.sin(e), Math.cos(e) * Math.sin(az)]
  const rc = R + CAM.y, reach = size / 2 / R
  const place = (p: V) => {
    const flat = Math.hypot(p[0], p[2]), a = Math.atan2(flat, p[1]), m = flat > 1e-9 ? R * a / flat : 0
    return { x: CAM.x + p[0] * m, z: CAM.z + p[2] * m, h: Math.hypot(...p) - R, a }
  }
  /** Does the drawn land, or the planet, stand on this line? */
  const blocked = (p: V, d: V, far = size * 1.2) => {
    for (let L = 3; L < far; L += 3) {
      const q = place([p[0] + d[0] * L, p[1] + d[1] * L, p[2] + d[2] * L])
      if (q.h > peak * 1.6 || q.a > reach) return false
      if (q.h < land(q.x, q.z)) return true
    }
    return false
  }
  const ground = sampleShadeGround({ size, heightAt: land })
  const read = (map: Float32Array, cells: number, x: number, z: number) => {
    const u = (x / size + 0.5) * cells - 0.5, v = (z / size + 0.5) * cells - 0.5, i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j
    const at = (a: number, b: number) => map[(((b % cells) + cells) % cells) * cells + (((a % cells) + cells) % cells)]
    return (at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g
  }
  const sweep = createSkyShadeSweep()
  sweep.begin(ground, SHADE_CELLS, size, { x: sun[0], y: sun[1], z: sun[2] }, CAM.x, CAM.z, 1 / R)
  while (!sweep.step());
  const flat = sweepTerrainShade(ground, SHADE_CELLS, size, { x: sun[0], y: sun[1], z: sun[2] }, 1 / R)
  return { size, R, rc, reach, sun, land, place, blocked, soft: Math.max(SHAFT_SOFT, size / SKY_SHADE_CELLS),
    sky: (x: number, z: number) => read(sweep.top, SKY_SHADE_CELLS, x, z), old: (x: number, z: number) => read(flat, SHADE_CELLS, x, z) }
}

/** Sky directions round the camera whose whole line of sight to the sun, and own ray, is open. */
function openSky(w: ReturnType<typeof setup>): V[] {
  const out: V[] = []
  const eye: V = [0, w.rc, 0]
  for (let el = 8; el <= 80; el += 9) for (let az = 0; az < 360; az += 15) {
    const e = el * Math.PI / 180, a = az * Math.PI / 180, v: V = [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]
    const o = Math.acos(Math.min(1, v[0] * w.sun[0] + v[1] * w.sun[1] + v[2] * w.sun[2]))
    if (o < 0.02) continue
    let open = true
    for (let k = 0; open && k <= 40; k++) {
      const f = k / 40, p = Math.sin((1 - f) * o) / Math.sin(o), q = Math.sin(f * o) / Math.sin(o)
      open = !w.blocked(eye, [p * v[0] + q * w.sun[0], p * v[1] + q * w.sun[1], p * v[2] + q * w.sun[2]])
    }
    if (open) out.push(v)
  }
  return out
}
/** Points along those rays, up to the top of the land, that a map puts deep in shade. */
function wronglyShaded(w: ReturnType<typeof setup>, map: (x: number, z: number) => number): { asked: number; wrong: number } {
  let asked = 0, wrong = 0
  for (const v of openSky(w)) for (let t = 40; t < w.size * 0.4; t += 40) {
    const at = shaftTile(v[0] * t, w.rc + v[1] * t, v[2] * t, w.R)!, h = Math.hypot(v[0] * t, w.rc + v[1] * t, v[2] * t) - w.R
    asked++
    if (shaftLand(h, map(CAM.x + at.x, CAM.z + at.z), w.soft) < 0.5) wrong++
  }
  return { asked, wrong }
}

describe('the land\'s shade in the drawn sky (#881)', () => {
  for (const world of WORLDS) for (const sunDeg of SUNS) {
    it(`agrees with the drawn land: ${world.size} m at roundness ${world.roundness}, sun ${sunDeg} degrees up`, () => {
      const w = setup(world, sunDeg)
      // If nothing but sky lies between the sun and a patch of sky, no land shades it.
      const open = wronglyShaded(w, w.sky)
      if (w.blocked([0, w.rc, 0], w.sun)) expect(open.asked).toBe(0)
      else { expect(open.asked).toBeGreaterThan(100); expect(open.wrong).toBe(0) }
      // Point by point on the sun's side of the camera: well above the map's shadow is lit, well below it is shaded.
      let lit = 0, shaded = 0
      const bad: string[] = [], step = w.reach / 40
      for (let a = step; a < w.reach; a += step) for (let k = 0; k < 72; k++) {
        const b = k / 72 * 2 * Math.PI, n: V = [Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b)]
        const x = CAM.x + n[0] * w.R * a / Math.sin(a), z = CAM.z + n[2] * w.R * a / Math.sin(a), top = w.sky(x, z), ground = w.land(x, z)
        const point = (h: number): V => [n[0] * (w.R + h), n[1] * (w.R + h), n[2] * (w.R + h)]
        const ahead = n[0] * w.sun[0] + n[1] * w.sun[1] + n[2] * w.sun[2] > w.sun[1], margin = 2 * w.soft
        if (ahead && top + margin > ground) { lit++; if (w.blocked(point(top + margin), w.sun)) bad.push(`dark above ${a.toFixed(2)} ${k}`) }
        // Behind the camera the map may leave shade out (the planet's own is the terminator's) but never adds any.
        if (top - margin > ground + 1) { shaded++; if (!w.blocked(point(top - margin), w.sun)) bad.push(`lit below ${a.toFixed(2)} ${k}`) }
      }
      expect(bad).toEqual([])
      expect(lit).toBeGreaterThan(50)
      // Near noon, and on the roundest world, these slopes cast nothing that stands clear of the ground.
      if (world.roundness === 0.75 && sunDeg < 40) expect(shaded).toBeGreaterThan(20)
    })
  }

  it('the ground\'s map cannot stand in for it: under a high sun it shades open sky', () => {
    const w = setup(WORLDS[0], 34), old = wronglyShaded(w, w.old)
    expect(old.wrong).toBeGreaterThan(0)
  })

  it('mist is lit beside a visible sun, and keeps the shadow of the ground it lies on (#890)', () => {
    // Bug caught: mist read the ground's map, so under a high sun it fell dark in air no land shades.
    const w = setup(WORLDS[0], 34), mist = (x: number, z: number) => mistShadeTop(w.sky(x, z), w.old(x, z), w.land(x, z))
    let above = 0, wrong = 0, lying = 0
    for (const v of openSky(w)) for (let t = 40; t < w.size * 0.4; t += 40) {
      const at = shaftTile(v[0] * t, w.rc + v[1] * t, v[2] * t, w.R)!, x = CAM.x + at.x, z = CAM.z + at.z
      const h = Math.hypot(v[0] * t, w.rc + v[1] * t, v[2] * t) - w.R
      if (h < w.land(x, z) + MIST_GROUND + w.soft) continue
      above++
      if (shaftLand(h, mist(x, z), w.soft) < 0.5) wrong++
    }
    expect(above).toBeGreaterThan(100)
    expect(wrong).toBe(0)
    // Where the ground wears a shadow, the mist on it is in that shadow too.
    for (let z = -1000; z < 1000; z += 20) for (let x = -1000; x < 1000; x += 20) {
      const ground = w.land(x, z)
      if (w.old(x, z) < ground + MIST_GROUND) continue
      lying++
      expect(mist(x, z)).toBeGreaterThanOrEqual(ground + MIST_GROUND)
    }
    expect(lying).toBeGreaterThan(50)
  })

  it('open ground under a high sun shades none of the air a driver looks through', () => {
    // Bug caught: sunlit ground counted as shade over itself, so a camera near it saw a faintly dimmed sky.
    const size = 2048, R = curveRadius(size, 0.75), e = 60 * Math.PI / 180, soft = Math.max(SHAFT_SOFT, size / SKY_SHADE_CELLS)
    const sweep = createSkyShadeSweep()
    sweep.begin(new Float32Array(SHADE_CELLS * SHADE_CELLS), SHADE_CELLS, size, { x: Math.cos(e), y: Math.sin(e), z: 0 }, CAM.x, CAM.z, 1 / R)
    while (!sweep.step());
    const cell = (v: number) => Math.floor((v / size + 0.5) * SKY_SHADE_CELLS)
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
      expect(shaftLand(2, sweep.top[(cell(CAM.z) + j) * SKY_SHADE_CELLS + cell(CAM.x) + i], soft)).toBeGreaterThan(0.99)
    }
  })

  it('is worked out again when the camera or the land moves, across the world\'s edge too, and not otherwise', () => {
    const size = 2048
    updateCurve(new Vector3(0, 10, 0), size)
    expect(curveFactor()).toBeGreaterThan(0)
    const ground = { data: sampleShadeGround({ size, heightAt: (x, z) => 100 * Math.exp(-(x * x + z * z) / 9000) }), cells: SHADE_CELLS, version: 1 }
    const shade = createSkyShade({ size }, { heights: () => ground }), sun = { x: 0.8, y: 0.5, z: 0.33 }
    const run = (x: number, frames = 40) => { for (let i = 0; i < frames; i++) shade.refresh(sun, x, 0) }
    run(size / 2 - 1)
    expect(shade.sweeps).toBe(1)
    run(-size / 2 + 1) // two metres on, over the edge
    expect(shade.sweeps).toBe(1)
    const until = performance.now() + 2000
    while (shade.sweeps < 2 && performance.now() < until) shade.refresh(sun, -size / 2 + 1 + SKY_SHADE_MOVE, 0)
    expect(shade.sweeps).toBe(2)
    ground.version++
    run(-size / 2 + 1 + SKY_SHADE_MOVE, 1)
    expect(shade.sweeps).toBe(3)
    expect(shade.blend).toBe(1)
    shade.dispose()
  })

  const flatShade = (size: number) => {
    updateCurve(new Vector3(0, 10, 0), size)
    const ground = { data: new Float32Array(SHADE_CELLS * SHADE_CELLS).fill(5), cells: SHADE_CELLS, version: 1 }
    return createSkyShade({ size }, { heights: () => ground })
  }

  it('is never worked out whole in one frame for a camera that flies fast without a cut', () => {
    // Bug caught: 200 m from the last sweep counted as a cut, so a fast jet paid for a whole sweep in a frame, over and over.
    const size = 2048, shade = flatShade(size), sun = { x: 0.8, y: 0.5, z: 0.33 }
    shade.refresh(sun, 0, 0)
    expect(shade.sweeps).toBe(1)
    let x = 0, since = 0, had = 1, least = Infinity
    const from = performance.now()
    // 45 m a frame outruns 200 m well inside one sweep's frames, over the world's edge too.
    while (performance.now() - from < 1500 && shade.sweeps < 6) {
      x += 45; if (x > size / 2) x -= size
      shade.refresh(sun, x, 0); since++
      if (shade.sweeps !== had) { least = Math.min(least, since); since = 0; had = shade.sweeps }
    }
    expect(shade.sweeps).toBeGreaterThanOrEqual(6)
    expect(least).toBeGreaterThan(8)
    shade.refresh(sun, x + 900, 0) // a cut
    expect(shade.sweeps).toBe(had + 1)
    expect(shade.blend).toBe(1)
    shade.dispose()
  })

  it('knows where the shore is after the sea has been moved', () => {
    // Bug caught: the land's height was kept from before, so mist over newly drained or flooded ground wore the wrong shade.
    const sea = params.get('world.lavaAltitude')!, was = sea.value, shade = flatShade(2048), sun = { x: 0.8, y: 0.5, z: 0.33 }
    let t = 100
    setSeaClock(() => t)
    try {
      snapSeaLevel()
      shade.refresh(sun, 0, 0)
      const land = () => DataUtils.fromHalfFloat((shade.texture.image.data as Uint16Array)[2])
      expect(land()).toBeCloseTo(Math.max(5, seaLevel()), 1)
      params.set('world.lavaAltitude', 9, 'local')
      t += 10
      shade.refresh(sun, 0, 0)
      expect(seaLevel()).toBe(9)
      expect(land()).toBeCloseTo(9, 1)
    } finally {
      params.set('world.lavaAltitude', was, 'local'); snapSeaLevel(); setSeaClock(); shade.dispose()
    }
  })
})
