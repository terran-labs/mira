/**
 * Issue 715: caves darken the further in you go, by sky access (src/world/terrain/caves/skyAccess.ts).
 * What must stay true, each named for the bug it holds off:
 *
 *  - Open air is exactly as it was: sky access is 1 outside every cave, above the hill over a cave,
 *    and at the mouth, so nothing outside a cave changes brightness.
 *  - A mountainside with a cave behind it is as bright as any other: black slivers and jagged strips
 *    ran down the steep walls over caves (#1202).
 *  - The ground inside a cave stays dark where it climbs the walls, not only on the flat floor (#1202).
 *  - Light never increases with depth: walking from an opening toward the back of a cave, sky access
 *    never rises (a through tunnel is brightest at both ends and darkest between them).
 *  - Deep inside a cave really is darker than the mouth (the feature does something).
 *  - Emissive output is untouched: sky access reaches the shaders only through the sky light's
 *    occlusion, the night's starlight key and the fog (terminatorNodes.ts), the cave rock's
 *    sunlight bounced in through the mouth (rockMaterial.ts), and hand-lit reflected or scattered
 *    light (water glint, spray, mist, smoke and dust). Anything that glows (crystals, magma, glowing
 *    life, headlights, lamps) never reads it, so it stays the light inside a dark cave. That
 *    includes what the sky light itself hands on: three multiplies a basic material's own colour by
 *    the occlusion, and plasma bolts deep in a cave had about a third of their light (#1138).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { centreline, chamberCentreS, floorAt, hasChamber, isSpringOutlet, rockField, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume, cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { buildAccessGrid, buildAccessGrids, skyAccess, skyAccessAt } from '../../src/world/terrain/caves/skyAccess'
import { caveSkyAccess, setSkyAccessGrids, skyAccessHere } from '../../src/world/terrain/caves/skyAccessNodes'
import { postToneMap } from '../../src/fx/post/params'
import { ROOF_SKIN, caveFalloff, caveFloor, caveFogAccess, caveMinimum, caveMinimumShown, exposedForShown, gridDistanceAt, shownFor, type AccessGrid } from '../../src/world/terrain/caves/skyAccessParams'
import { BIOME_LOOKS, LOOKS, gradeFor, type Look } from '../../src/fx/post/looks'
import { caveToHeadlights } from '../../src/world/headlightDaylight'
import { TerminatorSkyLight } from '../../src/world/sky/terminatorNodes'
import { createLavaMaterial } from '../../src/fx/material'
import * as THREE from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'

afterEach(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default) })

const L = 10, FLOOR = 0.03

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings()); sealSeam(data)
  return data
}

describe('air in front of a cave (#1360)', () => {
  const access = (d: number) => skyAccess(d, caveFalloff.def.default, caveFloor.def.default)
  const wall = access(75)

  it('keeps the same column of sunlit haze across the distant opening and hillside', () => {
    // The Desert portal on 645987 is about 187 m from the reported camera.
    for (const metres of [187, 290]) {
      const hillside = caveFogAccess(1, 1, metres, 0)
      expect(caveFogAccess(1, access(10), metres + 10, 10)).toBeCloseTo(hillside)
      expect(caveFogAccess(1, wall, metres + 75, 75)).toBeCloseTo(hillside)
      expect(hillside).toBe(1)
    }
  })

  it('retains the shadow close to the entrance', () => {
    for (const d of [5, 10, 15]) expect(caveFogAccess(1, access(d), d, d)).toBe(access(d))
  })

  it('keeps a long tunnel dark when looking down it from just outside', () => {
    // At the Desert entrance the right passage is visible far past the lip.
    for (const outside of [5, 10, 15]) expect(caveFogAccess(1, wall, outside + 75, 75)).toBe(wall)
  })

  it('does not add outdoor sky to a deep view between two cave walls', () => {
    for (const d of [30, 80, 300]) {
      expect(caveFogAccess(access(55), wall, d, 75)).toBe(wall)
      expect(caveFogAccess(0, 0, d, 75)).toBe(0)
      expect(caveFogAccess(0, 1, d, 0)).toBe(1)
    }
  })
})

describe('the sky access curve', () => {
  it('does not darken a coarse exterior terrain triangle below the vault crown (#740)', () => {
    const roof = 12, crown = 10, floor = 2
    const grid: AccessGrid = {
      x: 0, z: 0, dirX: 1, dirZ: 0, s0: 0, t0: 0, baseY: 0,
      ns: 2, nt: 2, centreX: 0.5, centreZ: 0.5, radius: 1,
      d: new Float32Array([0, 20, 0, 20]),
      roof: new Float32Array(4).fill(roof),
      terrain: { crown: new Float32Array([0, crown, 0, crown]), passage: new Uint8Array([0, 1, 0, 1]) },
    }
    const x = 1, z = 0.5
    expect(gridDistanceAt(grid, x, roof, z, roof)).toBe(0)
    expect(gridDistanceAt(grid, x, crown - 1, z, roof)).toBe(0)
    expect(gridDistanceAt(grid, x, crown - 1, z, (roof + crown) / 2)).toBe(0)
    expect(gridDistanceAt(grid, x, (roof + crown) / 2, z, (roof + crown) / 2)).toBe(0)
    expect(gridDistanceAt(grid, x, floor, z, floor)).toBeGreaterThan(0)
    expect(gridDistanceAt(grid, x, crown, z)).toBeGreaterThan(0)
    expect(gridDistanceAt(grid, 0, floor, z, floor)).toBe(0)
    expect(gridDistanceAt(grid, 0.5, floor, z, floor)).toBe(0)
    expect(gridDistanceAt(grid, 0.75, crown - 0.5, z, floor)).toBeGreaterThan(0)
    expect(gridDistanceAt(grid, 0.5, floor, z)).toBeGreaterThan(0)
  })

  it('is exactly 1 at or outside an opening and never rises with depth', () => {
    for (const falloff of [1, 6, 10, 24, 60]) for (const floor of [0, 0.03, 0.2, 1]) {
      expect(skyAccess(0, falloff, floor)).toBe(1)
      expect(skyAccess(-5, falloff, floor)).toBe(1)
      let last = 1
      for (let d = 0; d <= 300; d += 0.25) {
        const a = skyAccess(d, falloff, floor)
        expect(a).toBeLessThanOrEqual(last + 1e-12)
        expect(a).toBeGreaterThanOrEqual(floor - 1e-12)
        last = a
      }
    }
  })
})

describe('sky access in real caves', () => {
  // Worlds with caverns of several kinds: hillside caverns, through tunnels, volcano chambers.
  for (const [planet, seed] of [['alpine', 1], ['volcanic', 3], ['archipelago', 1]] as const) {
    it(`on ${planet} ${seed}: 1 in open air, never brighter deeper in, dark at the back`, () => {
      const data = world(planet, seed)
      const caverns = data.caverns ?? []
      if (caverns.length === 0 && (data.caves?.length ?? 0) === 0) return
      const grids = buildAccessGrids(data)
      // Every enclosed space has a grid: each cavern placement, then each welded spring hood.
      expect(grids.length).toBe(caverns.length + (data.caves?.length ?? 0))
      const w = { x: 0, z: 0 }
      let deepest = 1
      caverns.forEach((c, k) => {
        // Above the hill over the cave, and well out in front of the mouth: open air.
        const mid = hasChamber(c) ? chamberCentreS(c) : c.length * 0.5
        toWorld(c, mid, centreline(c, mid), w)
        expect(skyAccessAt(grids, w.x, cavernRoofAt(data, c, w.x, w.z) + 3, w.z, L, FLOOR)).toBe(1)
        toWorld(c, -c.apron - 30, 0, w)
        expect(skyAccessAt(grids, w.x, floorAt(c, -c.apron) + 1, w.z, L, FLOOR)).toBe(1)
        // Along the floor from each opening toward the deepest point: never rising when no
        // overhead skylight (#805) or interconnecting loop opens a shorter path to the sky.
        const hasSkyOrLoop = Boolean((c.skylights?.length ?? 0) > 0 || (c.loops?.length ?? 0) > 0)
        const walk = (from: number, to: number) => {
          let last = 1
          const step = from < to ? 0.5 : -0.5
          for (let s = from; step > 0 ? s <= to : s >= to; s += step) {
            toWorld(c, s, centreline(c, s), w)
            const a = skyAccessAt([grids[k]], w.x, floorAt(c, s) + 1, w.z, L, FLOOR)
            // Filtering between 1 m cells may wobble a hair; a rise any larger is light growing with depth.
            if (!hasSkyOrLoop) expect(a).toBeLessThanOrEqual(last + 0.02)
            last = Math.min(last, a)
            deepest = Math.min(deepest, a)
          }
        }
        // A dead-end side gallery's pocket (#705 phase 4) is never brighter than where it leaves
        // the bore unless an #805 skylight or interconnecting loop joins it to another light path.
        if (!hasSkyOrLoop) {
          type Branch = { startS: number; startT: number; dirS: number; dirT: number; length: number; pocketRadius?: number }
          for (const b of (c as { branches?: Branch[] }).branches ?? []) {
            const point = (along: number) => {
              const sv = b.startS + b.dirS * along, tv = b.startT + b.dirT * along
              toWorld(c, sv, tv, w)
              return skyAccessAt([grids[k]], w.x, floorAt(c, sv) + 1, w.z, L, FLOOR)
            }
            expect(point(b.length + (b.pocketRadius ?? 0) * 0.5)).toBeLessThanOrEqual(point(0) + 0.02)
          }
        }
        if (c.through && c.exitPortal !== undefined) {
          const middle = (c.portal + c.exitPortal) / 2
          walk(-c.apron, middle)
          walk(c.length + (c.exitApron ?? c.apron), middle)
        } else {
          walk(-c.apron, mid)
        }
      })
      // Spring hoods: 1 well out in front of the mouth and above the hill, never brighter walking in.
      ;(data.caves ?? []).forEach((c, k) => {
        const g = grids[caverns.length + k]
        const at = (lz: number) => ({ x: c.x + lz * c.dirX, z: c.z + lz * c.dirZ })
        const out = at(c.depthFront + 12)
        expect(skyAccessAt([g], out.x, c.y + 1, out.z, L, FLOOR)).toBe(1)
        let last = 1
        for (let lz = c.depthFront + 6; lz >= -c.poolCenterBack; lz -= 0.5) {
          const p = at(lz)
          const a = skyAccessAt([g], p.x, c.y + 1.5, p.z, L, FLOOR)
          expect(a).toBeLessThanOrEqual(last + 0.02)
          last = Math.min(last, a)
          deepest = Math.min(deepest, a)
        }
        const over = at(-c.poolCenterBack)
        expect(skyAccessAt([g], over.x, c.y + c.chamberHeight + 30, over.z, L, FLOOR)).toBe(1)
      })
      // At least one cave on the world is genuinely dark inside.
      expect(deepest).toBeLessThan(0.5)
      // Deep in a cave the headlights come on at any hour, and at the mouth they do not: the game's own
      // CPU read of sky access (what the headlight level uses) agrees with the grids.
      params.set(caveFalloff.def.id, L); params.set(caveFloor.def.id, FLOOR)
      setSkyAccessGrids(grids, data.size)
      try {
        let lampsDeep = 0
        caverns.forEach((c) => {
          const deep = hasChamber(c) ? chamberCentreS(c) : c.length * 0.5
          toWorld(c, deep, centreline(c, deep), w)
          lampsDeep = Math.max(lampsDeep, caveToHeadlights(skyAccessHere(w.x, floorAt(c, deep) + 1.5, w.z)))
          toWorld(c, -c.apron - 30, 0, w)
          expect(caveToHeadlights(skyAccessHere(w.x, floorAt(c, -c.apron) + 1.5, w.z))).toBe(0)
        })
        if (caverns.length > 0) expect(lampsDeep).toBe(1)
      } finally {
        setSkyAccessGrids([], 0)
        params.set(caveFalloff.def.id, caveFalloff.def.default); params.set(caveFloor.def.id, caveFloor.def.default)
      }
    }, 60_000)
  }
})

describe('the ground over and inside a cave', () => {
  // Fire's steepest walls stand over its caverns: this world had 1300 square metres of open slope drawn black.
  it('leaves the open mountainside over every cavern lit, and the carved floor inside dark', () => {
    const data = world('volcanic', 3), ground = new HeightSampler(data), w = { x: 0, z: 0 }
    expect(data.caverns?.length ?? 0).toBeGreaterThan(0)
    for (const c of data.caverns!) {
      const grid = buildAccessGrid(data, c), name = `${c.kind} at ${c.centreX.toFixed(0)}, ${c.centreZ.toFixed(0)}`
      // The hill as it is drawn from a distance, at the middle of every triangle and of its sides.
      const { positions: p, indices } = buildCavernVolume(data, c, 2).ground
      let seen = 0, black = 0
      for (let i = 0; i < indices.length; i += 3) {
        for (const share of [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]]) {
          const at = (axis: number) => share.reduce((sum, f, k) => sum + f * p[indices[i + k] * 3 + axis], 0)
          const x = c.centreX + at(0), y = at(1), z = c.centreZ + at(2), native = ground.heightAt(x, z)
          if (native > y) continue
          seen++
          if (skyAccess(gridDistanceAt(grid, x, y, z, native), L, FLOOR) < 0.9) black++
        }
      }
      expect(seen, `${name}: hill drawn over it`).toBeGreaterThan(0)
      expect(black, `${name}: dark places on the open hill, of ${seen}`).toBe(0)
      const deep = hasChamber(c) ? chamberCentreS(c) : c.length * 0.5
      toWorld(c, deep, centreline(c, deep), w)
      const floor = ground.heightAt(w.x, w.z)
      expect(skyAccess(gridDistanceAt(grid, w.x, floor, w.z, floor), L, FLOOR), `${name}: its floor`).toBeLessThan(0.5)
    }
  }, 60_000)
})

describe('the ground inside a spring outlet', () => {
  // An outlet is cut tighter than other caves, so its ground climbs the foot of the walls: a rule that
  // knew the floor only by its height would leave lit patches in the dark at the back.
  it('is dark wherever the tunnel is, up the walls as well as on the floor', () => {
    const data = world('alpine', 3), ground = new HeightSampler(data), w = { x: 0, z: 0 }, rock = { value: 0, skin: 0 }
    const outlets = (data.caverns ?? []).filter(isSpringOutlet)
    expect(outlets.length, 'spring outlets in this world').toBeGreaterThan(0)
    for (const c of outlets) {
      const grid = buildAccessGrid(data, c)
      let seen = 0, climbing = 0, lit = 0
      for (let t = grid.t0; t < grid.t0 + grid.nt; t += 0.5) {
        for (let s = grid.s0; s < grid.s0 + grid.ns; s += 0.5) {
          toWorld(c, s, t, w)
          const y = ground.heightAt(w.x, w.z), hill = cavernRoofAt(data, c, w.x, w.z)
          // Ground under the hill, with the tunnel's air over it, further in than daylight reaches.
          if (y + ROOF_SKIN > hill || rockField(c, s, t, y + 0.3, hill, rock).value > 0) continue
          if (skyAccess(gridDistanceAt(grid, w.x, y, w.z), L, FLOOR) > 0.5) continue
          seen++
          if (y > floorAt(c, s) + c.tunnelHeight * 0.5) climbing++
          if (skyAccess(gridDistanceAt(grid, w.x, y, w.z, y), L, FLOOR) > 0.5) lit++
        }
      }
      expect(seen, 'ground deep inside').toBeGreaterThan(0)
      expect(climbing, 'ground up the walls').toBeGreaterThan(0)
      expect(lit, `lit places deep inside, of ${seen}`).toBe(0)
    }
  }, 60_000)
})

/** The fragment shader a material is really drawn with under one sky light. */
function shaderUnder(sky: THREE.Light, material: THREE.Material, Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder): string {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined }); Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
  scene.add(mesh, sky)
  const b = new Builder(mesh, renderer) as unknown as { scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; fragmentShader: string }
  b.scene = scene; b.camera = new THREE.PerspectiveCamera(); b.lightsNode = new THREE.LightsNode().setLights([sky])
  b.build()
  return b.fragmentShader
}

describe('emissive output keeps its light', () => {
  it('is not darkened by the sky light, which darkens lit surfaces once (#1138)', () => {
    const lookups = (shader: string) => (shader.match(/textureSampleLevel|textureLod/g) ?? []).length
    const basic = (o = {}) => new THREE.MeshBasicNodeMaterial({ fog: false, ...o })
    const byHand = basic({ transparent: true })
    byHand.colorNode = vec3(1).mul(caveSkyAccess(positionWorld))
    for (const Builder of [THREE.WGSLNodeBuilder, THREE.GLSLNodeBuilder]) {
      // The lookups our sky light adds to a material's shader, over three's own.
      const added = (material: THREE.Material) =>
        lookups(shaderUnder(new TerminatorSkyLight(0xffffff, 0xffffff, 1), material, Builder)) - lookups(shaderUnder(new THREE.HemisphereLight(), material, Builder))
      expect(added(basic()), 'opaque light').toBe(0)
      expect(added(basic({ transparent: true, blending: THREE.AdditiveBlending })), 'see-through light').toBe(0)
      expect(added(new THREE.MeshBasicMaterial({ fog: false })), 'light in a plain material').toBe(0)
      expect(added(createLavaMaterial().material), 'lava').toBe(0)
      // Spray and mist darken themselves; the sky light on top made it twice.
      expect(added(byHand), 'darkened by hand').toBe(0)
      expect(added(new THREE.MeshStandardNodeMaterial({ fog: false })), 'lit surface').toBeGreaterThan(0)
    }
  })

  it('never darkens the magma glow with the cave', () => {
    // It scales only the sunlight bounced in through the mouth, never the magma glow.
    const rock = readFileSync(new URL('../../src/world/terrain/caves/rockMaterial.ts', import.meta.url), 'utf8')
    const magma = rock.slice(rock.indexOf('.mul(lavaGlow).toVar()'), rock.indexOf('// Sunlight bounced in through a dry cavern'))
    expect(magma).toContain('lavaGlow')
    expect(magma).not.toMatch(/reach|caveSkyAccess/)
  })
})

describe('cave walls never go fully black (#715, the owner 15 December 2026)', () => {
  // "you also need to ensure that the walls never go 100% black under any circumstances."
  const grades = () => {
    const out: [string, { gain: number; lift: number; contrast: number }][] = [['no grade', { gain: 1, lift: 0, contrast: 0 }]]
    const sliders = { contrast: 0, saturation: 1, warmth: 0 }
    const looks: [string, Look][] = [...Object.entries(BIOME_LOOKS), ...Object.entries(LOOKS)]
    for (const [name, look] of looks) {
      const g = gradeFor(look, 1, sliders)
      const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
      out.push([name, { gain: lum(g.gain), lift: lum(g.lift), contrast: g.contrast }])
    }
    return out
  }
  // The curve the game ships with (AgX since 9 December 2026): sized for another one, caves showed at over
  // twice their setting (#1156).
  const tone = Number(postToneMap.def.default)
  it('shows the minimum on screen at its setting through every world\'s tone map and grade', () => {
    const target = caveMinimum.def.default
    // Edge-on rock shows the setting; rock facing the eye shows more (measured darkest blocks about 1.8 times it).
    expect(target, 'the shipped minimum is above black').toBeGreaterThan(3 / 255)
    for (const [name, g] of grades()) {
      const shown = caveMinimumShown(target, g, tone)
      // Within half an 8-bit step of the setting, or above it where a grade's own lift already is.
      expect(shown, `${name} grade`).toBeGreaterThanOrEqual(target - 0.5 / 255)
      expect(shown, `${name} grade`).toBeLessThanOrEqual(Math.max(target + 0.5 / 255, shownFor(0, g, tone)))
    }
  })
  it('is held whatever the exposure, at the deepest point of every enclosed space, at the darkest night level', () => {
    const target = caveMinimum.def.default
    // The shader adds exposedForShown(target) / exposure as radiance; the screen multiplies it back by the
    // exposure, so the exposure cancels: hold that for exposures from a noon (0.3) to the night's adapted (3).
    for (const exposure of [0.3, 1, 2.3, 3]) {
      for (const [name, g] of grades()) {
        const radiance = exposedForShown(target, g, tone) / exposure
        expect(shownFor(radiance * exposure, g, tone), `${name} at exposure ${exposure}`).toBeGreaterThanOrEqual(target - 0.5 / 255)
      }
    }
    // Every enclosed space the game builds reaches the minimum: the sky's light at the deepest point only adds to it.
    const kinds = new Set<string>()
    for (const [planet, seed] of [['alpine', 1], ['volcanic', 3], ['archipelago', 1], ['obsidian', 3], ['moon', 1]] as const) {
      const data = world(planet, seed)
      const grids = buildAccessGrids(data)
      const caverns = data.caverns ?? []
      grids.forEach((g, k) => {
        kinds.add(k < caverns.length ? (caverns[k].kind ?? 'cavern') : 'spring hood')
        let deepest = 0
        for (let i = 0; i < g.d.length; i++) deepest = Math.max(deepest, g.d[i])
        const access = skyAccess(deepest, caveFalloff.def.default, caveFloor.def.default)
        // The minimum applies wherever a point is inside a cave: all of it a short way past an opening.
        expect(Math.min(1, Math.max(0, (1 - access) * 10)), `${planet} ${seed} deepest at ${deepest.toFixed(0)} m`).toBe(1)
      })
    }
    expect([...kinds].length).toBeGreaterThan(1)
  }, 120_000)
})
