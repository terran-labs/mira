/**
 * Issue 715: caves darken the further in you go, by sky access (src/world/terrain/caves/skyAccess.ts).
 * What must stay true, each named for the bug it holds off:
 *
 *  - Open air is exactly as it was: sky access is 1 outside every cave, above the hill over a cave,
 *    and at the mouth, so nothing outside a cave changes brightness.
 *  - Light never increases with depth: walking from an opening toward the back of a cave, sky access
 *    never rises (a through tunnel is brightest at both ends and darkest between them).
 *  - Deep inside a cave really is darker than the mouth (the feature does something).
 *  - Emissive output is untouched: sky access reaches the shaders only through the sky light's
 *    occlusion, the night's starlight key and the fog (terminatorNodes.ts), plus the cave rock's
 *    sunlight bounced in through the mouth (rockMaterial.ts). Anything that glows (crystals, magma,
 *    glowing life, headlights, lamps) never reads it, so it stays the light inside a dark cave.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { centreline, chamberCentreS, floorAt, hasChamber, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { buildAccessGrids, skyAccess, skyAccessAt } from '../../src/world/terrain/caves/skyAccess'

afterEach(() => { applyPlanet('volcanic', 1, { nameSeed: 0 }); params.set(terrainCaves.def.id, terrainCaves.def.default) })

const L = 10, FLOOR = 0.03

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings()); sealSeam(data)
  return data
}

describe('the sky access curve', () => {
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
      if (caverns.length === 0) return
      const grids = buildAccessGrids(data)
      expect(grids.length).toBe(caverns.length)
      const w = { x: 0, z: 0 }
      let deepest = 1
      caverns.forEach((c, k) => {
        // Above the hill over the cave, and well out in front of the mouth: open air.
        const mid = hasChamber(c) ? chamberCentreS(c) : c.length * 0.5
        toWorld(c, mid, centreline(c, mid), w)
        expect(skyAccessAt(grids, w.x, cavernRoofAt(data, c, w.x, w.z) + 3, w.z, L, FLOOR)).toBe(1)
        toWorld(c, -c.apron - 30, 0, w)
        expect(skyAccessAt(grids, w.x, floorAt(c, -c.apron) + 1, w.z, L, FLOOR)).toBe(1)
        // Along the floor from each opening toward the deepest point: never rising.
        const walk = (from: number, to: number) => {
          let last = 1
          const step = from < to ? 0.5 : -0.5
          for (let s = from; step > 0 ? s <= to : s >= to; s += step) {
            toWorld(c, s, centreline(c, s), w)
            const a = skyAccessAt([grids[k]], w.x, floorAt(c, s) + 1, w.z, L, FLOOR)
            // Filtering between 1 m cells may wobble a hair; a rise any larger is light growing with depth.
            expect(a).toBeLessThanOrEqual(last + 0.02)
            last = Math.min(last, a)
            deepest = Math.min(deepest, a)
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
      // At least one cave on the world is genuinely dark inside.
      expect(deepest).toBeLessThan(0.5)
    }, 60_000)
  }
})

describe('emissive output keeps its light', () => {
  it('reads sky access only in the sky light, the starlight key, the fog and the rock bounce fill', () => {
    const root = join(__dirname, '../../src')
    const users: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (p.endsWith('.ts') && /caveSkyAccess\s*\(|caveAccessHere\s*\(/.test(readFileSync(p, 'utf8'))) users.push(relative(root, p))
      }
    }
    walk(root)
    // Adding a reader means checking it multiplies sky light only, never an emissive or a headlight.
    expect(users.sort()).toEqual([
      'world/sky/terminatorNodes.ts',
      'world/terrain/caves/rockMaterial.ts',
      'world/terrain/caves/skyAccessNodes.ts',
    ])
    // In the rock material it scales only the sunlight bounced in through the mouth, never the magma glow.
    const rock = readFileSync(join(root, 'world/terrain/caves/rockMaterial.ts'), 'utf8')
    const magma = rock.slice(rock.indexOf('const g = glow.mul(lavaGlow)'), rock.indexOf('// Sunlight bounced in through a dry cavern'))
    expect(magma).not.toMatch(/reach|caveSkyAccess/)
  })
})
