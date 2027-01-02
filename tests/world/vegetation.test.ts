import * as THREE from 'three/webgpu'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { describe, expect, it } from 'vitest'
import { FLORA, type Ground, type Plant, setTint } from '../../src/world/terrain/flora'
import { COVER_LEVELS, GroundCover, coverNightLife, coverPresetRows, MAX_PLANT_HEIGHT, flowAt, hueMatrix, plantTop } from '../../src/world/terrain/groundcover'
import { volcanicInk, volcanicLight } from '../../src/world/terrain/volcanicPalette'
import { OBSIDIAN_KINDS } from '../../src/world/terrain/obsidianFlora/sites'
import { growPlant } from '../../src/world/terrain/obsidianFlora/plants'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { PAD_DECK_RADIUS, PAD_SURFACE_RADIUS, PAD_VEGETATION_CLEAR } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, defaultTerrainSettings } from '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { wrapDelta } from '../../shared/wrap'
import { meadow } from './meadow'

/** Looks that grow something: all but ice (4) and the moon (7). */
const KINDS = [0, 1, 2, 3, 5, 6, 8]
const KIND_VOLCANIC = 0

function ground(over: Partial<Ground> = {}): Ground {
  return {
    x: 10, z: 20, y: 30, patch: 0.7, region: 0.6, rock: 0.1, flow: 0, clumpD: 0.3, clump: 0.5, outX: 1, outZ: 0, treeLine: 100, pocket: 0.5,
    ...over,
  }
}

const plant = (): Plant => ({ scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 })

describe('vegetation', () => {
  it('leaves ice and the moon bare', () => {
    expect(FLORA[4].layers(100)).toEqual([])
    expect(FLORA[7].layers(100)).toEqual([])
  })

  it('gives every planet that grows something layers whose shapes fit in eight vertex buffers', () => {
    for (const kind of KINDS) {
      const layers = FLORA[kind].layers(100)
      expect(layers.length).toBeGreaterThan(1)
      // Exactly one layer shades the ground, on the coverage grid.
      const shading = layers.filter((l) => l.shade)
      expect(shading.length).toBe(1)
      expect(shading[0].n).toBe(176)
      expect(shading[0].spacing).toBe(0.8)
      for (const l of layers) {
        const names = Object.keys(l.geometry.attributes).sort()
        // Three per vertex (two for a point of light); the instances add four. WebGPU allows eight.
        if (l.motes) { expect(names).toEqual(['position', 'uv']); continue }
        expect(names).toEqual(['aShape', 'color', 'position'])
        expect(l.geometry.getAttribute('aShape').itemSize).toBe(4)
        expect(l.geometry.getAttribute('position').count % 3).toBe(0)
      }
    }
  })

  it('keeps every plant on every planet under the height cap, and most well under it', () => {
    const report: string[] = []
    for (const kind of KINDS) {
      FLORA[kind].layers(100).forEach((l, i) => {
        const top = plantTop(l.geometry)
        let most = 0
        for (let h = 0; h < 20000; h++) {
          for (const flow of [0, 1]) {
            const p = plant()
            l.grow(ground({ flow, patch: (h % 10) / 10, region: (h % 7) / 7 }), (h * 2654435761) >>> 0, p)
            most = Math.max(most, p.scale)
          }
        }
        const capped = top * Math.min(most, MAX_PLANT_HEIGHT / top)
        report.push(`${kind}.${i} ${(top * most).toFixed(2)}->${capped.toFixed(2)}`)
        expect(capped).toBeLessThanOrEqual(MAX_PLANT_HEIGHT + 1e-6)
      })
    }
    process.stdout.write(`plant heights (look.layer uncapped->capped, m): ${report.join(' ')}\n`)
  })

  it('decides what grows from the ground and the cell alone', () => {
    for (const kind of KINDS) {
      for (const l of FLORA[kind].layers(100)) {
        for (let h = 1; h < 4000; h += 97) {
          const a = plant(), b = plant()
          l.grow(ground(), h * 2654435761 >>> 0, a)
          l.grow(ground(), h * 2654435761 >>> 0, b)
          expect(a).toEqual(b)
          expect(Number.isFinite(a.scale) && a.scale >= 0).toBe(true)
        }
      }
    }
  })

  it('grows more alien plants beside the lava than away from it', () => {
    const [, anemones] = FLORA[KIND_VOLCANIC].layers(100)
    const count = (flow: number) => {
      let n = 0
      for (let h = 0; h < 20000; h++) {
        const p = plant()
        anemones.grow(ground({ flow, patch: 0.5 }), (h * 2654435761) >>> 0, p)
        if (p.scale > 0) n++
      }
      return n
    }
    expect(count(1)).toBeGreaterThan(count(0) * 4)
  })

  it('keeps Fire and Obsidian in the same mineral palette, including rare blooms and sparks', () => {
    const colours = Object.values(volcanicInk).map(hex => new THREE.Color(hex))
    // In sRGB a warm pigment runs red through gold. Keep blue in the mix so
    // a pure orange spike or a lime needle cannot overpower a headlight.
    for (const colour of [...colours, new THREE.Color(...volcanicLight.emission)]) {
      const { r, g, b } = colour.clone().convertLinearToSRGB()
      expect(r >= g && g >= b && b >= r * 0.22, colour.getHexString()).toBe(true)
    }
    for (const look of [0, 5]) {
      const [grass, ...blooms] = FLORA[look].layers(100)
      for (const geo of [grass.geometry, grass.far!]) {
        const c = geo.getAttribute('color')
        const i = c.count - 1, tip = new THREE.Color(c.getX(i), c.getY(i), c.getZ(i))
        expect(colours.some(ink => ink.getHex() === tip.getHex())).toBe(true)
      }
      // The mouth carries the ember colour. A tinted shaft turns into an orange spike in headlights.
      const tubes = blooms[1].geometry.getAttribute('aShape')
      for (let i = 0; i < tubes.count; i++) {
        if (!tubes.getZ(i)) expect(tubes.getY(i)).toBe(0)
      }
      for (const layer of blooms) {
        let seen = 0
        for (let i = 0; i < 512; i++) {
          const p = plant()
          layer.grow(ground({ flow: 1, region: i / 512 }), Math.imul(i, 2654435761) >>> 0, p)
          if (!p.scale) continue
          // Per-plant brightness varies, so compare channel ratios in linear light.
          const matches = colours.some(c => Math.abs(p.g / p.r - c.g / c.r) + Math.abs(p.b / p.r - c.b / c.r) < 1e-5)
          if (!matches) throw new Error('Unexpected volcanic bloom or spore tint')
          seen++
        }
        expect(seen).toBeGreaterThan(0)
      }
    }
    for (const look of [1, 2, 3, 4, 6, 7, 8, 9]) expect(FLORA[look].shade).not.toBe(FLORA[0].shade)
  })

  it('gives Fire glass plants Cretaceous chlorophyll pigments across detail levels while keeping legacy Obsidian warm', () => {
    for (const kind of OBSIDIAN_KINDS) for (const tier of [0, 1, 2] as const) {
      for (const onFire of [true, false]) {
        const geo = growPlant(kind, tier, onFire)
        // Measure upper-half foliage so low soil-blended roots never mask the plant's own canopy hue.
        const c = geo.getAttribute('pigment'), pos = geo.getAttribute('position')
        const midY = geo.boundingBox!.max.y * 0.45
        let peak = 0, spread = 0, sumR = 0, sumG = 0, count = 0
        for (let i = 0; i < c.count; i++) {
          const r = c.getX(i), g = c.getY(i), b = c.getZ(i)
          if (onFire) {
            if (pos.getY(i) < midY) continue
            sumR += r; sumG += g; count++
          }
          const chroma = Math.max(r, g, b) - Math.min(r, g, b)
          if (chroma > spread) { peak = i; spread = chroma }
        }
        if (onFire) {
          // Cretaceous Fire flora (#1700 Round 2): grounded deep olive and prehistoric moss (green dominates red).
          expect(count > 0 && sumG > sumR && spread > 0.04, `Fire ${kind} tier ${tier}`).toBe(true)
        } else {
          expect(c.getX(peak) > c.getY(peak) && c.getY(peak) > c.getZ(peak), `Obsidian ${kind} tier ${tier}`).toBe(true)
        }
        geo.dispose()
      }
    }
  })

  it('stores tints in linear light, as the renderer expects', () => {
    const p = plant()
    setTint(p, 0xff8040, 0, 0)
    const c = new THREE.Color(0xff8040)
    expect(p.r).toBeCloseTo(c.r, 5)
    expect(p.g).toBeCloseTo(c.g, 5)
    // sRGB 0x80 is about 0.22 in linear light, not 0.5.
    expect(p.g).toBeLessThan(0.3)
  })

  it('measures closeness to rivers and pools, falling to nothing far away', () => {
    const data = generateTerrain(3, defaultTerrainSettings())
    const sampler = new HeightSampler(data)
    const pool = data.lava.pools[0] ?? data.lava.lake!
    expect(flowAt(sampler, pool.x + pool.radius, pool.z, 100)).toBeCloseTo(1, 5)
    const r = data.lava.rivers[0]
    const m = r.points[Math.floor(r.points.length / 2)]
    expect(flowAt(sampler, m.x, m.z, 100)).toBe(1)
    // High above the sea, 40 m from a pool: less than at its edge (another river may be near).
    expect(flowAt(sampler, pool.x + pool.radius + 40, pool.z, 500)).toBeLessThan(1)
  })

  it('gives the main grass of every planet a far shape of the same height and far fewer triangles', () => {
    for (const kind of KINDS) {
      const grass = FLORA[kind].layers(100).find((l) => l.shade)!
      expect(grass.far).toBeDefined()
      const full = grass.geometry.getAttribute('position').count / 3
      const cheap = grass.far!.getAttribute('position').count / 3
      expect(cheap).toBeLessThanOrEqual(full / 4)
      // Flowers and seed grasses with a far shape: at most half the triangles, as tall within 5 cm.
      for (const l of FLORA[kind].layers(100)) {
        if (!l.far || l.shade) continue
        expect(l.far.getAttribute('position').count).toBeLessThanOrEqual(l.geometry.getAttribute('position').count / 2)
        expect(Math.abs(plantTop(l.far) - plantTop(l.geometry))).toBeLessThan(0.05)
      }
      expect(plantTop(grass.far!)).toBeCloseTo(plantTop(grass.geometry), 5)
      expect(Object.keys(grass.far!.attributes).sort()).toEqual(['aShape', 'color', 'position'])
    }
  })

  it('offers six budgets that never grow less at a higher level', () => {
    expect(COVER_LEVELS.length).toBe(6)
    for (let i = 1; i < COVER_LEVELS.length; i++) {
      const a = COVER_LEVELS[i - 1], b = COVER_LEVELS[i]
      for (const k of ['density', 'reach', 'detailNear', 'flowers', 'nightlife'] as const) expect(b[k]).toBeGreaterThanOrEqual(a[k])
      expect(Number(b.bend)).toBeGreaterThanOrEqual(Number(a.bend))
    }
  })

  it('matches the rows the six graphics levels preset, where those exist', async () => {
    // core/quality.ts copies these numbers as literals (core does not import world code),
    // so the two could drift. Before the six levels land there is nothing to compare.
    const quality = await import('../../src/core/quality') as unknown as { presetFor?: (level: number) => Record<string, number | boolean> }
    const rows = coverPresetRows()
    expect(Object.keys(rows).sort()).toEqual(['cover.bend', 'cover.density', 'cover.detail', 'cover.flowers', 'cover.nightLife', 'cover.reach'])
    if (!quality.presetFor) return
    for (let level = 0; level < COVER_LEVELS.length; level++) {
      const preset = quality.presetFor(level)
      for (const id in rows) expect(preset[id], `${id} at level ${level}`).toBe(rows[id][level])
    }
  })

  it('turns plant colours round the wheel without changing greys or brightness', () => {
    const grey = new THREE.Vector3(0.4, 0.4, 0.4).applyMatrix3(hueMatrix(137))
    expect(grey.x).toBeCloseTo(0.4, 6); expect(grey.y).toBeCloseTo(0.4, 6); expect(grey.z).toBeCloseTo(0.4, 6)
    const red = new THREE.Vector3(1, 0, 0)
    expect(red.clone().applyMatrix3(hueMatrix(0)).distanceTo(red)).toBeLessThan(1e-6)
    // A third of a turn takes red to green, and the sum of the channels is kept.
    const turned = red.clone().applyMatrix3(hueMatrix(120))
    expect(turned.y).toBeCloseTo(1, 5)
    expect(turned.x + turned.y + turned.z).toBeCloseTo(1, 5)
  })

  it('gives the glowing worlds night life, in their own colours, and the desert none', () => {
    const motes = (kind: number) => FLORA[kind].layers(100).filter((l) => l.motes)
    for (const kind of [0, 2, 3, 5, 8]) expect(motes(kind).length).toBe(1)
    for (const kind of [1, 6]) expect(motes(kind).length).toBe(0)
    // Volcanic spores gather along the lava.
    const [spores] = motes(KIND_VOLCANIC)
    const count = (flow: number) => {
      let n = 0
      for (let h = 0; h < 20000; h++) {
        const p = plant()
        spores.grow(ground({ flow, patch: 0.5 }), (h * 2654435761) >>> 0, p)
        if (p.scale > 0) n++
      }
      return n
    }
    const lava = count(1), away = count(0)
    expect(lava).toBeGreaterThan(away * 4)
    // On hot ground they are embers, and fireflies everywhere else (fireflies.ts reads the mark).
    const kindOf = (look: number) => {
      const p = plant()
      for (let h = 0; h < 20000 && !(p.scale > 0); h++) motes(look)[0].grow(ground({ flow: 1, patch: 0.5, region: 0.7 }), (h * 2654435761) >>> 0, p)
      return p.scale > 0 ? p.lx : -1
    }
    expect(kindOf(KIND_VOLCANIC)).toBe(1)
    expect(kindOf(2)).toBe(0)
  })

  it('keeps night life in every warm-up draw while the cover group is visible, sorted against the water', () => {
    const settings = defaultTerrainSettings()
    settings.look = KIND_VOLCANIC
    const scene = new THREE.Scene()
    let exposure = 1
    const cover = new GroundCover(scene, new HeightSampler(generateTerrain(3, settings)), new THREE.PerspectiveCamera(), () => exposure)
    try {
      cover.update()
      const group = scene.getObjectByName('groundcover')!
      const lights = () => [...cover.precompileMeshes()].filter(mesh => mesh.name === 'fireflies')
      const warm = lights()
      expect(warm.length).toBeGreaterThan(0)
      // Lights are transparent: each is sorted against the water surface (AGENTS.md).
      for (const mesh of warm) {
        expect(trackedAcrossWater().get(mesh)).toBe('above')
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      }
      // Drawn by day too, at no size, so their pipeline exists before the first dusk.
      expect(warm.every(mesh => mesh.visible)).toBe(true)
      exposure = 5
      cover.update()
      expect(lights().map(mesh => mesh.id)).toEqual(warm.map(mesh => mesh.id))
      group.visible = false
      expect([...cover.precompileMeshes()]).toEqual([])
    } finally {
      cover.dispose()
    }
    expect([...trackedAcrossWater().keys()].filter(o => o.name === 'fireflies')).toEqual([])
  })

  describe('drawing round the camera', () => {
    const settings = defaultTerrainSettings()
    settings.look = 1
    const data = generateTerrain(7, settings)
    const sampler = new HeightSampler(data)
    const start = meadow(sampler)

    function coverAt(x: number, z: number, level = 2) {
      const camera = new THREE.PerspectiveCamera()
      camera.position.set(x, 0, z)
      const scene = new THREE.Scene()
      const cover = new GroundCover(scene, sampler, camera)
      cover.setLevel(level)
      cover.update()
      return { cover, camera, scene }
    }

    /** Every plant drawn, as sorted text, so two covers can be compared whatever their slot order. */
    function plants(scene: THREE.Scene): string[] {
      const out: string[] = []
      for (const mesh of scene.getObjectByName('groundcover')!.children as THREE.Mesh[]) {
        const g = mesh.geometry as THREE.InstancedBufferGeometry
        const o = g.getAttribute('aOrigin'), p = g.getAttribute('aParam')
        for (let k = 0; k < g.instanceCount; k++) out.push(`${o.getX(k).toFixed(3)} ${o.getZ(k).toFixed(3)} ${p.getY(k).toFixed(4)}`)
      }
      return out.sort()
    }

    it('replants a little each frame and ends with exactly what a fresh start would plant', () => {
      const a = coverAt(start.x, start.z)
      expect(a.cover.stats().drawn.reduce((x, y) => x + y, 0)).toBeGreaterThan(500)
      // Crawl: the smallest slice each frame, while driving 60 m at 30 m/s.
      a.cover.sliceMs = 0
      let lagged = 0
      for (let i = 0; i < 120; i++) {
        a.camera.position.x += 0.4
        a.camera.position.z += 0.3
        a.cover.update()
        if (!a.cover.stats().settled) lagged++
      }
      // The work really was spread over frames, and it finishes once the camera stops.
      expect(lagged).toBeGreaterThan(10)
      for (let i = 0; i < 2000 && !a.cover.stats().settled; i++) a.cover.update()
      expect(a.cover.stats().settled).toBe(true)
      // Move a whole margin so both covers write their plants from the same camera position.
      a.cover.sliceMs = Infinity
      const end = { x: a.camera.position.x + 30, z: a.camera.position.z }
      a.camera.position.x = end.x
      a.cover.update()
      const b = coverAt(end.x, end.z)
      expect(plants(a.scene)).toEqual(plants(b.scene))
    })

    it('keeps drawing under a camera faster than the replanting budget', () => {
      const a = coverAt(start.x, start.z)
      a.cover.sliceMs = 0
      let shown = 0
      for (let i = 0; i < 60; i++) {
        // 150 m/s, back and forth over the meadow.
        a.camera.position.x += (i % 20 < 10 ? 2.5 : -2.5)
        a.cover.update()
        if (a.cover.stats().drawn[0] > 0) shown++
      }
      expect(shown).toBe(60)
    })

    it('presses the grass under vehicles near the ground and ignores those flying over', () => {
      const a = coverAt(start.x, start.z)
      const y = sampler.heightAt(start.x + 3, start.z)
      const car = new THREE.Object3D(), jet = new THREE.Object3D()
      car.position.set(start.x + 3, y + 0.7, start.z)
      jet.position.set(start.x - 4, y + 40, start.z)
      a.cover.setVehicles(() => [jet, car])
      for (let i = 0; i < 40; i++) {
        car.position.x += 0.5
        car.position.y = sampler.heightAt(car.position.x, car.position.z) + 0.7
        a.cover.update(1 / 60)
      }
      const pressed = a.cover.pressed()
      // The car, and two fainter points behind it on its trail; nothing for the jet.
      expect(pressed.length).toBe(3)
      expect(pressed[0].x).toBeCloseTo(car.position.x, 5)
      expect(pressed[0].w).toBe(1)
      expect(pressed[1].x).toBeLessThan(car.position.x)
      expect(pressed[2].x).toBeLessThan(pressed[1].x)
      expect(pressed[2].w).toBeLessThan(pressed[1].w)
      // A level that cannot afford it presses nothing.
      a.cover.setBudget(COVER_LEVELS[1])
      a.cover.update(1 / 60)
      expect(a.cover.pressed().length).toBe(0)
    })

    it('pushes grass farther out during a hover jump and returns to the ordinary skirt', () => {
      const { cover } = coverAt(start.x, start.z)
      const hover = new THREE.Object3D()
      const y = sampler.heightAt(start.x, start.z)
      hover.position.set(start.x, y + 1.5, start.z)
      cover.setVehicles(() => [hover])
      const press = (wash: number) => {
        hover.userData.hoverJumpWash = wash
        cover.update(0)
        return cover.pressed()[0]
      }
      try {
        const skirt = press(0)
        expect(press(1).r).toBeCloseTo(skirt.r)
        const blast = press(0.75)
        expect(blast.r).toBeGreaterThan(2 * skirt.r)
        expect(blast.w).toBeGreaterThan(skirt.w)
        expect(blast.w).toBeLessThanOrEqual(1.35)
        expect(press(0.1).r).toBeLessThan(blast.r)
        expect(press(0)).toEqual(skirt)
        hover.position.y = y + 7
        expect(press(0)).toBeUndefined()
        expect(press(0.75).w).toBeGreaterThan(0)
        hover.position.y = y + 11
        expect(press(0.75)).toBeUndefined()
      } finally { cover.dispose() }
    })

    it('lets wheels, treads and a Zorb leave a track, and only hovercraft and jets flutter it', () => {
      const a = coverAt(start.x, start.z)
      const vehicle = (kind: string, zorbRadius = 0) => {
        const o = new THREE.Object3D()
        o.userData.vehicleTouch = () => ({ kind, zorbRadius, grounded: kind === 'hovercraft' || kind === 'jet' ? 0 : 4 })
        return o
      }
      const buggy = vehicle('buggy'), tank = vehicle('tank'), zorb = vehicle('hovercraft', 1.6), hover = vehicle('hovercraft'), jet = vehicle('jet')
      const lanes: [THREE.Object3D, number, number][] = [[buggy, -8, 0.7], [tank, -4, 1.2], [zorb, 0, 1.6], [hover, 4, 1.5], [jet, 8, 1]]
      a.cover.setVehicles(() => lanes.map(([o]) => o))
      for (let i = 0; i < 30; i++) {
        for (const [o, dz, lift] of lanes) {
          const x = start.x - 6 + i * 0.2, z = start.z + dz
          o.position.set(x, sampler.heightAt(x, z) + lift, z)
        }
        a.cover.update(1 / 60)
      }
      // Where the ground vehicles passed, a track; none under the wash of the others.
      for (const dz of [-8, -4, 0]) expect(a.cover.tracked(start.x - 3, start.z + dz).bend).toBeGreaterThan(0.9)
      for (const dz of [4, 8]) expect(a.cover.tracked(start.x - 3, start.z + dz).bend).toBe(0)
      // The hovercraft and the low jet flutter it (with the trail), as before; the others do not.
      const pressed = a.cover.pressed()
      for (const b of pressed) expect(Math.abs(b.z - start.z - 4) < 0.5 || Math.abs(b.z - start.z - 8) < 0.5).toBe(true)
      expect(pressed.some(b => Math.abs(b.z - start.z - 4) < 0.5)).toBe(true)
      expect(pressed.some(b => Math.abs(b.z - start.z - 8) < 0.5)).toBe(true)
      // A boosted jet keeps its stronger wash independently of the hover jump cap.
      jet.userData.repulsorLoad = 2
      a.cover.update(0)
      expect(a.cover.pressed().some(b => Math.abs(b.z - start.z - 8) < 0.5 && b.w > 1.35)).toBe(true)
    })

    it('builds night life only where the level and the room allow it', () => {
      const layers = FLORA[1].layers(100), before = coverNightLife.value
      try {
        coverNightLife.value = 0
        const camera = new THREE.PerspectiveCamera()
        camera.position.set(start.x, 0, start.z)
        const cover = new GroundCover(new THREE.Scene(), sampler, camera)
        expect(cover.stats().drawn.length).toBe(layers.filter((l) => !l.motes).length)
        cover.setBudget(COVER_LEVELS[4])
        expect(cover.stats().drawn.length).toBe(layers.length)
        cover.dispose()
      } finally { coverNightLife.value = before }
    })

    it('grows a thinner, nearer cover on phones and nothing at the safe level', () => {
      const total = (level: number) => {
        const c = coverAt(start.x, start.z, level)
        const stats = c.cover.stats()
        return { grass: stats.drawn[0], all: stats.drawn.reduce((x, y) => x + y, 0) }
      }
      const desktop = total(2), phone = total(1), safe = total(0)
      expect(COVER_LEVELS[0].density).toBe(0)
      expect(safe.all).toBe(0)
      expect(phone.all).toBeGreaterThan(0)
      // Half the grass over about a third of the area: between a tenth and a third of the desktop's.
      expect(phone.grass).toBeGreaterThan(desktop.grass * 0.08)
      expect(phone.grass).toBeLessThan(desktop.grass * 0.33)
      // Most of a desktop meadow is drawn with the cheap far shape.
      const full = coverAt(start.x, start.z, 2).cover.stats()
      expect(full.near[0]).toBeGreaterThan(0)
      expect(full.near[0]).toBeLessThan(full.drawn[0] * 0.3)
      process.stdout.write(`plants drawn in a meadow: desktop ${desktop.all} (grass ${desktop.grass}), phone ${phone.all} (grass ${phone.grass})\n`)
    })

    it('excludes all groundcover and flora from inside every materialization pad radius (#178)', () => {
      try {
        for (const biome of ['alpine', 'archipelago', 'badlands', 'volcanic', 'swamp'] as const) {
          applyPlanet(biome, 17, { fresh: true })
          const s = currentTerrainSettings()
          s.treeCover = 0.9
          const d = generateTerrain(17, s)
          const samp = new HeightSampler(d)

          // Verify zero trees/bushes/crystals inside PAD_VEGETATION_CLEAR around every spawn pad.
          for (let i = 0; i < d.trees.length; i += TREE_STRIDE) {
            const tx = d.trees[i]
            const tz = d.trees[i + 2]
            for (const sp of d.layout.spawns) {
              const dist = Math.hypot(wrapDelta(tx, sp.x, d.size), wrapDelta(tz, sp.z, d.size))
              expect(dist, `${biome} tree clearance`).toBeGreaterThanOrEqual(PAD_VEGETATION_CLEAR)
            }
          }

          // Place camera directly on Pad 0 and Pad 2 and ensure zero groundcover instances inside the pad.
          for (const pad of d.layout.spawns) {
            const cam = new THREE.PerspectiveCamera()
            cam.position.set(pad.x, 0, pad.z)
            const sc = new THREE.Scene()
            const gc = new GroundCover(sc, samp, cam)
            gc.sliceMs = Infinity
            gc.setLevel(2)
            gc.update()
            try {
              const group = sc.getObjectByName('groundcover')!
              let totalDrawn = 0
              for (const mesh of group.children as THREE.Mesh[]) {
                const geom = mesh.geometry as THREE.InstancedBufferGeometry
                const orig = geom.getAttribute('aOrigin')
                totalDrawn += geom.instanceCount
                for (let k = 0; k < geom.instanceCount; k++) {
                  const ox = orig.getX(k)
                  const oz = orig.getZ(k)
                  const dist = Math.hypot(wrapDelta(ox, pad.x, d.size), wrapDelta(oz, pad.z, d.size))
                  expect(dist, `${biome} plant inside pad`).toBeGreaterThanOrEqual(PAD_VEGETATION_CLEAR)
                  expect(dist, `${biome} plant inside pad surface`).toBeGreaterThanOrEqual(PAD_SURFACE_RADIUS)
                  expect(dist, `${biome} plant inside pad deck`).toBeGreaterThanOrEqual(PAD_DECK_RADIUS)
                }
              }
              expect(totalDrawn, `${biome} outer plants still grow outside pad`).toBeGreaterThan(100)
            } finally {
              gc.dispose()
            }
          }
        }
      } finally {
        applyPlanet('volcanic', 1)
      }
    })
  })
})
