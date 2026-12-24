/**
 * The water in a frozen sea's open leads (#1019) is drawn only when some of it can be seen.
 *
 * Bugs these catch: a crack that shows an empty trench because its water was put away while in view; the
 * water drawn over solid ice everywhere, which copies the whole picture twice in every frame; and the walls,
 * the shelf or the water left out of the covered draw, so their shaders are built in view at the first crack.
 * And a camera low over solid ice taken for one at the water's surface: the open sea's swell, which a frozen
 * sea does not have and nobody draws, rose over the lens and turned the whole sky the green of deep water.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { updateCurve, overHorizon } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt, leadWallTiles, shelfGeometry } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { lensCoverNow, setLensCamera } from '../../src/world/water/drawnSurface'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { sharedTerrain } from '../world/sharedTerrain'

const SEED = 373048
beforeEach(() => { applyPlanet('ice', SEED); snapSeaLevel() })
afterEach(() => { setSeaLeads(false, () => Infinity, null); applyPlanet('badlands'); snapSeaLevel() })

/** The Glacial world's ice and leads, with a camera to put anywhere: `look` places it and reports whether the lead water is drawn. */
function glacial() {
  const data = sharedTerrain(SEED, currentTerrainSettings()), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const { plan, tops } = keeper
  setSeaLeads(true, (x, z) => leadEdgeAt(plan, x, z), shelfGeometry(data, plan, tops!), plan, leadWallTiles(plan))
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  const volcanics = new Volcanics(scene, new HeightSampler(data), () => 1, () => 1, camera)
  const inside = volcanics as unknown as { place(): void; leadClip: { group: THREE.Group } }
  const look = (x: number, z: number, yaw: number, up: number): boolean => {
    camera.position.set(x, seaLevel() + up, z)
    camera.rotation.set(0, yaw, 0)
    camera.updateMatrixWorld(true)
    updateCurve(camera.position, data.size)
    inside.place()
    return inside.leadClip.group.visible
  }
  return { data, plan, scene, camera, volcanics, look }
}

describe('the water in the open leads', () => {
  it('is drawn wherever any of it is in view, and not over ice with none in sight', () => {
    const { data, plan, volcanics, look } = glacial()
    try {
      let seen = 0, put = 0
      for (let k = 0; k < 72; k++) {
        const x = (((k * 0.6180339887) % 1) - 0.5) * data.size, z = (((k * 0.7548776662) % 1) - 0.5) * data.size
        const yaw = k * 2.399963, up = k % 6 === 5 ? 60 : 3
        const drawn = look(x, z, yaw, up), fx = -Math.sin(yaw), fz = -Math.cos(yaw)
        let water = 0
        // Points of open water inside the picture's width (45 degrees to each side) and this side of the horizon.
        for (let r = 6; r < 700 && !water; r += 8) for (let a = -0.76; a <= 0.76; a += Math.min(0.2, 9 / r)) {
          const c = Math.cos(a), s = Math.sin(a), px = x + (fx * c - fz * s) * r, pz = z + (fz * c + fx * s) * r
          if (leadEdgeAt(plan, px, pz) < 0 && !overHorizon(px, pz, 0, seaLevel())) { water++; break }
        }
        if (water) { seen++; expect(drawn, `view ${k} from (${x.toFixed(0)}, ${z.toFixed(0)})`).toBe(true) }
        if (!drawn) put++
      }
      expect(seen).toBeGreaterThan(8)
      expect(put).toBeGreaterThan(8)
    } finally { volcanics.dispose() }
  })

  it('is prepared under the cover with the walls and the shelf, though none is in sight', () => {
    const { scene, volcanics, look } = glacial()
    try {
      look(0, 0, 0, 2)
      // A place with no lead in range, wherever the leads of this world lie.
      const parts = (o: THREE.Object3D): boolean => /^(sea-lead-water|Sea lead shelf|Sea lead wall)$/.test(o.name)
      scene.traverse(o => { if (parts(o)) o.visible = false })
      // As core/Game.ts draws under the cover: read the whole list, showing what is hidden, and only then draw.
      for (const mesh of volcanics.precompileMeshes()) for (let o: THREE.Object3D | null = mesh; o && o !== scene; o = o.parent) if (!o.visible) o.visible = true
      const drawn = new Set<string>()
      scene.traverseVisible(o => { if (parts(o)) drawn.add(o.name) })
      expect([...drawn].sort().join(', ')).toBe('Sea lead shelf, Sea lead wall, sea-lead-water')
    } finally { volcanics.dispose() }
  })

  /** Forty places `fits` holds for, and where the picture lies against the water with the camera level, `up` metres over the sea there. */
  function lensAt(fits: (edge: number) => boolean, check: (cover: (up: number) => ReturnType<typeof lensCoverNow>, where: string) => void): void {
    const { data, plan, camera, volcanics } = glacial()
    setLensCamera(camera)
    try {
      let found = 0
      for (let k = 0; k < 4000 && found < 40; k++) {
        const x = (((k * 0.6180339887) % 1) - 0.5) * data.size, z = (((k * 0.7548776662) % 1) - 0.5) * data.size
        if (!fits(leadEdgeAt(plan, x, z))) continue
        found++
        check(up => {
          camera.position.set(x, seaLevel() + up, z)
          camera.updateMatrixWorld(true)
          volcanics.afterCamera()
          return lensCoverNow(camera)
        }, `(${x.toFixed(0)}, ${z.toFixed(0)})`)
      }
      expect(found).toBe(40)
    } finally { setLensCamera(null); volcanics.dispose() }
  }

  it('is never at the lens over solid ice, however low the camera', () => {
    lensAt(edge => edge > 5, (cover, where) => { for (const up of [0.3, 0.6, 1.2]) expect(cover(up), `${up} m over the ice at ${where}`).toBeNull() })
  })

  it('is calm at the lens inside a lead: half a metre is clear of it, either way', () => {
    lensAt(edge => edge < -12, (cover, where) => { expect(cover(0.5), where).toBe('above'); expect(cover(-0.5), where).toBe('under') })
  })
})
