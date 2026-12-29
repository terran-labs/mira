/**
 * The water in a frozen sea's open leads (#1019) is drawn only when some of it can be seen.
 *
 * Bugs these catch: a crack that shows an empty trench because its water was put away while in view; the
 * water drawn over solid ice everywhere, which copies the whole picture twice in every frame; and the walls,
 * the shelf or the water left out of the covered draw, or out of the one a climb in quality makes in play, so
 * their shaders are built in view at the first crack.
 * The first water of a visit built in open play, by a host who freezes the sea: its shader stops the game for everyone.
 * The shelf and the walls of the whole world made over again at a change of quality, which changes neither: a pause of a
 * quarter of a second on a slow device, at the moment it is given less to do because it is slow.
 * And a camera low over solid ice taken for one at the water's surface: the open sea's swell, which a frozen
 * sea does not have and nobody draws, rose over the lens and turned the whole sky the green of deep water.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { curveFactor, surfaceReach, updateCurve } from '../../src/world/curve'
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
    return rings().some(ring => ring.visible)
  }
  const rings = () => inside.leadClip.group.children as THREE.Mesh[]
  return { data, plan, scene, camera, volcanics, look, rings }
}

describe('the water in the open leads', () => {
  it('is drawn wherever any of it is in view, and not over ice with none in sight', () => {
    const { data, plan, volcanics, look, rings } = glacial()
    try {
      let seen = 0, put = 0
      for (let k = 0; k < 72; k++) {
        const x = (((k * 0.6180339887) % 1) - 0.5) * data.size, z = (((k * 0.7548776662) % 1) - 0.5) * data.size
        const yaw = k * 2.399963, up = k % 6 === 5 ? 60 : 3
        const drawn = look(x, z, yaw, up), fx = -Math.sin(yaw), fz = -Math.cos(yaw), R = 1 / curveFactor()
        let water = 0
        // Points of open water inside the picture's width (45 degrees to each side) that the round sheet of ice does not hide.
        for (let r = 6; r < 700; r += 8) for (let a = -0.76; a <= 0.76; a += Math.min(0.2, 9 / r)) {
          const c = Math.cos(a), s = Math.sin(a), px = x + (fx * c - fz * s) * r, pz = z + (fz * c + fx * s) * r
          if (r > R * Math.acos(R / (R + up)) || !(leadEdgeAt(plan, px, pz) < 0)) continue
          water++
          // The ring that covers the point is the finest whose square holds it.
          const ring = rings().find(m => { const { cell, half } = m.userData.clipmap; return Math.max(Math.abs(px - m.position.x), Math.abs(pz - m.position.z)) < cell * half })
          if (!ring?.visible) expect.fail(`view ${k}: no water drawn ${r} m away at (${px.toFixed(0)}, ${pz.toFixed(0)}), ring ${ring?.name}`)
        }
        if (water) { seen++; expect(drawn, `view ${k} from (${x.toFixed(0)}, ${z.toFixed(0)})`).toBe(true) }
        if (!drawn) put++
      }
      expect(seen).toBeGreaterThan(8)
      expect(put).toBeGreaterThan(8)
    } finally { volcanics.dispose() }
  })

  it('is put away once the ice hides it: from a driver\'s seat, well before a hundred metres', () => {
    const { data, plan, volcanics, look } = glacial()
    try {
      let places = 0
      for (let k = 0; k < 4000 && places < 40; k++) {
        const x = (((k * 0.6180339887) % 1) - 0.5) * data.size, z = (((k * 0.7548776662) % 1) - 0.5) * data.size
        let near = false
        for (let r = 0; r <= 110 && !near; r += 5) for (let a = 0; a < 6.28 && !near; a += r ? Math.min(0.5, 5 / r) : 7) near = leadEdgeAt(plan, x + Math.cos(a) * r, z + Math.sin(a) * r) < 0
        if (near) continue
        places++
        for (const yaw of [0, 1.57, 3.14, 4.71]) expect(look(x, z, yaw, 2.6), `(${x.toFixed(0)}, ${z.toFixed(0)}) facing ${yaw}`).toBe(false)
      }
      expect(places).toBe(40)
    } finally { volcanics.dispose() }
  })

  it('is kept as far as the round sheet of ice lets it be seen, at any height of the sea', () => {
    glacial().volcanics.dispose()
    const eye = new THREE.Vector3()
    for (const level of [-20, -2, 0, 6]) for (const up of [0.3, 1.5, 3, 20, 200]) for (const above of [0, 0.32]) {
      updateCurve(eye.set(0, level + up, 0), 2048)
      const R = 1 / curveFactor(), sheet = R + level
      const sight = R * (Math.acos(sheet / (sheet + up)) + Math.acos(sheet / (sheet + above)))
      expect(surfaceReach(level, above), `sea at ${level}, camera ${up} m over it, ${above} m tall`).toBeGreaterThan(sight)
    }
  })

  /** Every part of a lead hidden, as over ice with none in sight; `names` lists the parts a draw of the scene would hold. */
  function outOfSight() {
    const world = glacial(), { data, scene, look, rings } = world
    let away = false
    for (let k = 0; k < 400 && !away; k++) away = !look((((k * 0.6180339887) % 1) - 0.5) * data.size, (((k * 0.7548776662) % 1) - 0.5) * data.size, k * 2.4, 2)
    expect(away).toBe(true)
    const part = (o: THREE.Object3D): string => rings().includes(o as THREE.Mesh) ? 'water' : /^Sea lead (shelf|wall)$/.exec(o.name)?.[1] ?? ''
    // The walls and the shelf reach over the horizon a little before the water does.
    scene.traverse(o => { if (part(o)) o.visible = false })
    const names = () => { const drawn = new Set<string>(); scene.traverseVisible(o => { if (part(o)) drawn.add(part(o)) }); return [...drawn].sort().join(', ') }
    expect(names()).toBe('')
    return { ...world, names }
  }

  it('is prepared under the cover with the walls and the shelf, though none is in sight', () => {
    const { scene, volcanics, names } = outOfSight()
    try {
      // As core/Game.ts draws under the cover: read the whole list, showing what is hidden, and only then draw.
      for (const mesh of volcanics.precompileMeshes()) for (let o: THREE.Object3D | null = mesh; o && o !== scene; o = o.parent) if (!o.visible) o.visible = true
      expect(names()).toBe('shelf, wall, water')
    } finally { volcanics.dispose() }
  })

  it('starts building with the first covered draw, though none is in sight', () => {
    // On a Pixel 11 Pro it started last and the world took five seconds longer to appear.
    const { volcanics, rings, names } = outOfSight()
    try {
      const first = [...volcanics.precompileLongestMeshes()]
      expect(first).toHaveLength(1)
      expect(rings()).toContain(first[0])
      expect(names()).toBe('') // handed over as it is: the covered draw shows it and puts it away again
    } finally { volcanics.dispose() }
  })

  it('is first built behind the veil when the sea freezes in play, by the rebuild or the next frame, and once', () => {
    const { data, volcanics, plan } = glacial()
    volcanics.dispose()
    const freeze = () => setSeaLeads(true, (x, z) => leadEdgeAt(plan, x, z), null, plan, [])
    for (const how of ['rebuild', 'frame'] as const) {
      setSeaLeads(false, () => Infinity, null)
      const water = new Volcanics(new THREE.Scene(), new HeightSampler(data), () => 1, () => 1, new THREE.PerspectiveCamera())
      const inside = water as unknown as { leadClip: unknown; syncLeadWater(): void }, covered: (() => void)[] = []
      try {
        expect(inside.leadClip).toBeNull()
        water.veil = (_label, apply) => { covered.push(apply) }
        freeze()
        if (how === 'rebuild') water.rebuild()
        else inside.syncLeadWater()
        inside.syncLeadWater()
        expect(inside.leadClip, `${how}: built in view`).toBeNull()
        expect(covered, how).toHaveLength(1)
        covered[0]()
        expect(inside.leadClip, how).not.toBeNull()
        // The shaders are there: leads planned again are swapped at once.
        freeze(); inside.syncLeadWater()
        expect(covered, how).toHaveLength(1)
      } finally { water.dispose() }
    }
  })

  it('has its shelf and its walls kept through a change of quality, and made anew for a new plan', () => {
    const { data, volcanics, rings } = glacial()
    type Tiles = { mesh: THREE.Mesh }[]
    const inside = volcanics as unknown as { leadShelf: Tiles; leadWalls: Tiles; group: THREE.Group; rebuildSurfaces(qualityOnly: boolean): void; syncLeadWater(): void }
    const ice = () => [...inside.leadShelf, ...inside.leadWalls].map(t => t.mesh)
    try {
      const first = ice(), water = rings()[0]
      expect(inside.leadShelf.length * inside.leadWalls.length).toBeGreaterThan(0)
      inside.rebuildSurfaces(true)
      expect(rings()[0], 'the water has the new sea\'s rings').not.toBe(water)
      const kept = ice()
      expect(kept).toHaveLength(first.length)
      expect(kept.every((mesh, i) => mesh === first[i] && mesh.parent === inside.group)).toBe(true)

      const again = new LeadKeeper()
      again.sync(data, 1, true)
      const { plan: next, tops } = again
      setSeaLeads(true, (x, z) => leadEdgeAt(next, x, z), shelfGeometry(data, next, tops!), next, leadWallTiles(next))
      inside.rebuildSurfaces(true)
      const made = ice()
      expect(made.length).toBeGreaterThan(0)
      expect(made.some(mesh => first.includes(mesh))).toBe(false)
      expect(first.every(mesh => mesh.parent === null)).toBe(true)

      setSeaLeads(false, () => Infinity, null)
      inside.syncLeadWater()
      expect(ice()).toHaveLength(0)
    } finally { volcanics.dispose() }
  })

  it('is prepared with them when the quality climbs in play, though none is in sight', () => {
    const { scene, volcanics, names } = outOfSight()
    try {
      // As core/Game.ts prepareClimbedLevel does it: a hidden mesh is shown only if everything that holds it is.
      for (const mesh of volcanics.precompileQualityMeshes()) {
        let held = true
        for (let o = mesh.parent; o && o !== scene; o = o.parent) if (!o.visible) held = false
        if (held) mesh.visible = true
      }
      expect(names()).toBe('shelf, wall, water')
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
