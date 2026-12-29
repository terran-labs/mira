/**
 * A cave mouth is an opening in its hill, never a shell standing in front of it (#1383).
 *
 * The bug this catches: a band of rock built round a cave's mouth to dress it. The land caves lost theirs in #705,
 * while the tide grottos, the caves under water and the magma chambers kept it, and on public Glacial a scalloped
 * hoop of ice stood alone on the frozen sea with the hill behind it. The owner's words for such mouths: "pre-stamped
 * igloos". So no rock a cave draws may stand above the hillside that was there before the cave was cut.
 *
 * And the hill's own ground runs round the lip: no cave stone in front of the portal, where the roof first covers the
 * way in. Without that the stone meets the hill in a cut, as if stamped with a cookie cutter. Under water, on Glacial
 * and on Tropic that ground is silt, snow or sand and hung on the upright cut like wet clay, so there it runs over the
 * brow and the wall below is stone or ice: steep, never a plate of stone lying on the hill. The ground of a lip is lit like
 * the hill: it once took the throat's shade out in the open, and a dark patch with stepped edges lay round the mouth.
 * And it turns over the brow as one worn edge: lit by each metre cell of the mesh, a flight of bright steps ran over
 * Fire's magma mouth at low sun. Where the hill's own mesh takes over, a lip has not begun to turn: half turned there, it
 * ended Fire's pale beds along a dead straight edge (#1364).
 */
import type { World } from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { afterAll, describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { AO_LEAST } from '../../src/world/terrain/cavity'
import { type CavernPlacement, floorAt, groundBefore, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { type SeaCavernPlacement } from '../../src/world/terrain/caves/seaCaveLayout'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** The mesh is drawn on a one metre grid, so on a sharp brow it may cut a corner by this much, metres. */
const GRID_ERROR = 0.4
/** Rock this close to the cave's own floor is the floor, which may lie over a dip in front of the mouth, metres. */
const FLOOR_BAND = 1
/** How fast the light may turn over a brow, degrees a metre, on all but the sharpest twentieth of its edges. By the mesh's own cells it was up to 49. */
const BROW_TURN = 40

/**
 * What lies in front of a cave's portal: how far out its own stone is still drawn, metres, 0 when the hill runs up to
 * the portal, and how flat the flattest of it lies, 1 level and 0 upright; and the least light the hill's ground takes
 * there where the atlas knows only the pit; and how fast the light turns over the brow, degrees a metre; and how far, 0 to 1, the lip has turned at the outline where the hill's own mesh takes over. A point on the join between the two is on the brow itself and leans half way
 * between wall and hill, so only stone past the join counts as lying on the hill.
 */
function inFront(data: TerrainData, c: CavernPlacement): { stone: number; flat: number; light: number; turn: number; hem: number } {
  const look = createTerrainMaterial(), rock = createCaveRock(look), clip = new THREE.MeshStandardNodeMaterial(), at = { s: 0, t: 0 }
  const caves = new Caverns(new THREE.Scene(), {} as World, new HeightSampler({ ...data, caverns: [c] }),
    new THREE.PerspectiveCamera(), look, rock, true, false, () => clip)
  const out = (s: number) => c.through && c.exitPortal !== undefined ? Math.max(c.portal - s, s - c.exitPortal) : c.portal - s
  let far = 0, stones = 0, flat = -1, light = 1, lip = 0, hem = 0
  const turns: number[] = []
  const spot = (p: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number) => `${p.getX(i)},${p.getY(i)},${p.getZ(i)}`, join = new Set<string>(), stone = new Set<string>()
  try {
    const meshes = [...caves.precompileMeshes()]
    for (const m of meshes) if (m.name.startsWith('cavern-outer-rock-')) { const p = m.geometry.getAttribute('position'); for (let i = 0; i < p.count; i++) join.add(spot(p, i)) }
    for (const m of meshes) if (m.name.startsWith('cavern-rock-')) { const p = m.geometry.getAttribute('position'); for (let i = 0; i < p.count; i++) stone.add(spot(p, i)) }
    for (const m of meshes) {
      const p = m.geometry.getAttribute('position')
      if (m.name.startsWith('cavern-outer-rock-')) {
        // w is the atlas's share, 0 to 1, and twice the vertex's own light in 255ths (Caverns.ts, insetGeometry).
        const frame = m.geometry.getAttribute('insetFrame')
        for (let i = 0; i < p.count; i++) {
          if (out(toLocal(c, p.getX(i) + c.centreX, p.getZ(i) + c.centreZ, at).s) < 0) continue
          lip++
          const w = frame.getW(i), own = Math.floor(w / 2) % 256
          if (w % 2 < 0.99) light = Math.min(light, own / 255)
        }
        const brow = (v: number): boolean => {
          const x = p.getX(v) + c.centreX, z = p.getZ(v) + c.centreZ, under = groundBefore(c, data.cell, data.size / 2, x, z) - p.getY(v)
          return p.getY(v) > floorAt(c, toLocal(c, x, z, at).s) + 1.5 && under > -0.5 && under < 2.5
        }
        const index = m.geometry.getIndex()!.array, a = new THREE.Vector3(), b = new THREE.Vector3()
        const used = new Map<string, number>(), edge = (u: number, v: number) => `${Math.min(u, v)},${Math.max(u, v)}`
        for (let i = 0; i < index.length; i++) { const e = edge(index[i], index[i % 3 === 2 ? i - 2 : i + 1]); used.set(e, (used.get(e) ?? 0) + 1) }
        for (let i = 0; i < index.length; i++) {
          const u = index[i], v = index[i % 3 === 2 ? i - 2 : i + 1]
          // An edge of one triangle only that is not on the stone lies on the outline: there the hill goes on.
          if (used.get(edge(u, v)) === 1) for (const q of [u, v]) if (brow(q) && !stone.has(spot(p, q))) hem = Math.max(hem, Math.floor(frame.getW(q) / 8192) / 7)
          if (!brow(u) || !brow(v)) continue
          const long = a.fromBufferAttribute(p, u).distanceTo(b.fromBufferAttribute(p, v))
          if (long > 0.3) turns.push(THREE.MathUtils.radToDeg(a.fromBufferAttribute(frame, u).angleTo(b.fromBufferAttribute(frame, v))) / long)
        }
      }
      if (!m.name.startsWith('cavern-rock-')) continue
      const up = m.geometry.getAttribute('normal')
      // Past the draw range lie the triangles that only cast the arch's shadow (Caverns.ts, castAlso).
      for (const i of new Set(m.geometry.getIndex()!.array.slice(0, m.geometry.drawRange.count))) {
        stones++
        const ahead = out(toLocal(c, p.getX(i) + c.centreX, p.getZ(i) + c.centreZ, at).s)
        far = Math.max(far, ahead)
        if (ahead > 0.01 && !join.has(spot(p, i))) flat = Math.max(flat, up.getY(i))
      }
    }
  } finally { caves.dispose(); rock.dispose(); clip.dispose(); look.dispose() }
  expect(stones).toBeGreaterThan(0)
  expect(lip).toBeGreaterThan(0)
  expect(turns.length).toBeGreaterThan(50)
  return { stone: far, flat, light, turn: turns.sort((p, q) => p - q)[Math.floor(turns.length * 0.95)], hem }
}

describe('cave mouths lie in their hill (#1383)', () => {
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  const seen = { grotto: 0, flooded: 0, magma: 0 }

  for (const id of ['alpine', 'ice', 'archipelago', 'swamp', 'volcanic']) {
    it(id, () => {
      const seed = canonicalSeed(id)
      applyPlanet(id, seed, { fresh: true, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings()), at = { s: 0, t: 0 }
      applyRealHoleOpenings(data)
      const here = new Set<string>()
      for (const [i, c] of (data.caverns ?? []).entries()) {
        // The land caves' mouths belong to the ground's own mesh; real-holes-705 holds those.
        if (c.realHole) continue
        const sea = c as SeaCavernPlacement, kind = sea.coastalGrotto ? 'grotto' : sea.submerged ? 'flooded' : c.magmaPool ? 'magma' : null
        // One of each kind a world is enough for the stone at the lip; the rock itself is looked at in every cave.
        if (kind && !here.has(kind)) {
          here.add(kind)
          const front = inFront(data, c)
          if (kind === 'flooded' || id === 'ice' || id === 'archipelago') expect(front.flat, `cave ${i}, stone lying on the hill in front of its portal`).toBeLessThan(0.6)
          else expect(front.stone, `cave ${i}, stone in front of its portal`).toBeLessThan(0.01)
          expect(front.light, `cave ${i}, light on the lip in front of its portal`).toBeGreaterThanOrEqual(AO_LEAST - 1 / 255)
          expect(front.hem, `cave ${i}, how far its lip has turned where the hill's own mesh takes over`).toBeLessThan(0.2)
          // Tropic's sand runs down to the stone by a rule of its own.
          if (id !== 'archipelago') expect(front.turn, `cave ${i}, how fast the light turns over its brow`).toBeLessThan(BROW_TURN)
        }
        if (kind) seen[kind]++
        const p = buildCavernVolume(data, c, 1).rock.positions
        let proud = 0, where = ''
        for (let v = 0; v < p.length; v += 3) {
          const x = c.centreX + p[v], y = p[v + 1], z = c.centreZ + p[v + 2]
          if (y < floorAt(c, toLocal(c, x, z, at).s) + FLOOR_BAND) continue
          const over = y - groundBefore(c, data.cell, data.size / 2, x, z)
          if (over > proud) { proud = over; where = `${at.s.toFixed(0)} m in, ${at.t.toFixed(0)} m across` }
        }
        expect(proud, `cave ${i} stands out of its hill, ${where}`).toBeLessThan(GRID_ERROR)
      }
    }, 60_000)
  }

  it('looked at every kind of cave that had the band', () => {
    expect(seen.grotto).toBeGreaterThan(0)
    expect(seen.flooded).toBeGreaterThan(0)
    expect(seen.magma).toBeGreaterThan(0)
  })
})
