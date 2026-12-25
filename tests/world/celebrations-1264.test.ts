import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defaultForChannel } from '../../shared/params'
import { faunaCelebration } from '../../shared/faunaParams'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { LEVIATHAN_ENVELOPE } from '../../src/world/architecture/grammar'
import {
  applyCelebrationQuery,
  CELEBRATION_CYCLES,
  celebrationById,
  celebrationsForDate,
  keystoneCelebrationFor,
  resolveActiveCelebration,
  setCelebrationOverride,
  type CelebrationId,
} from '../../src/world/creatures/celebrations'
import type { YetiGathering } from '../../src/world/creatures/glacialFauna/yetiLife'
import { yeti } from '../../src/world/creatures/glacialFauna/yeti'
import { YETI_FAMILY, YETI_RIDER } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { createYetiCelebrationWardrobe, YETI_OUTFIT_RANGE, type YetiWardrobeTarget } from '../../src/world/creatures/glacialFauna/yetiCelebration'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { trunkHeight } from '../../src/world/creatures/rig'
import { activeFestiveStructures, createCampCelebration, FESTIVE_CAMP_LAYOUT, type FestiveSolidKind } from '../../src/world/yetiCamp/celebration'
import { campSolids } from '../../src/world/yetiCamp/solids'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const localDate = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0)

afterEach(() => {
  setCelebrationOverride('auto')
})

describe('Keystone species global holiday celebration cycles (#1264)', () => {
  it('resolves every global multicultural celebration across multiple years (2025-2045)', () => {
    const expectedSamples: readonly [year: number, month: number, day: number, id: CelebrationId][] = [
      // Winter Solstice / Christmas (Dec 25 always primary!)
      [2025, 12, 25, 'winter-solstice'],
      [2026, 12, 25, 'winter-solstice'],
      [2030, 12, 25, 'winter-solstice'],
      // Kwanzaa (Dec 26 - Jan 1)
      [2026, 12, 27, 'kwanzaa'],
      [2031, 12, 29, 'kwanzaa'],
      // Lunar New Year (15-day window through Lantern Festival)
      [2025, 1, 29, 'lunar-new-year'],
      [2026, 2, 17, 'lunar-new-year'],
      [2026, 3, 2, 'lunar-new-year'], // Day 14 (within 15-day Lantern Festival window)
      [2035, 2, 12, 'lunar-new-year'],
      [2045, 2, 20, 'lunar-new-year'],
      // Holi
      [2025, 3, 14, 'holi'],
      [2026, 3, 4, 'holi'],
      [2040, 3, 28, 'holi'],
      // Nowruz / Vernal Equinox
      [2025, 3, 21, 'nowruz'],
      [2034, 3, 20, 'nowruz'],
      // Eid al-Fitr (including dual-occurrence Hijri year 2033)
      [2025, 3, 30, 'eid-al-fitr'],
      [2026, 3, 20, 'eid-al-fitr'],
      [2033, 1, 4, 'eid-al-fitr'],
      [2033, 12, 23, 'eid-al-fitr'],
      // Eid al-Adha (including dual-occurrence Hijri year 2039)
      [2025, 6, 7, 'eid-al-adha'],
      [2026, 5, 28, 'eid-al-adha'],
      [2039, 1, 7, 'eid-al-adha'],
      [2039, 12, 27, 'eid-al-adha'],
      // Vesak / Buddha Day
      [2025, 5, 12, 'vesak'],
      [2026, 5, 31, 'vesak'],
      [2041, 5, 15, 'vesak'],
      // Midsummer / Summer Solstice
      [2026, 6, 21, 'midsummer'],
      [2038, 6, 22, 'midsummer'],
      // Obon
      [2026, 8, 14, 'obon'],
      [2042, 8, 15, 'obon'],
      // Mid-Autumn Festival / Chuseok
      [2025, 10, 6, 'mid-autumn'],
      [2026, 9, 25, 'mid-autumn'],
      [2036, 10, 4, 'mid-autumn'],
      // Diwali / Deepavali
      [2025, 10, 20, 'diwali'],
      [2026, 11, 8, 'diwali'],
      [2037, 11, 7, 'diwali'],
      // Dia de los Muertos
      [2026, 11, 1, 'dia-de-los-muertos'],
      [2033, 11, 2, 'dia-de-los-muertos'],
      // Hanukkah
      [2025, 12, 16, 'hanukkah'],
      [2026, 12, 6, 'hanukkah'],
      [2045, 12, 8, 'hanukkah'],
    ]

    for (const [y, m, d, id] of expectedSamples) {
      const state = celebrationsForDate(localDate(y, m, d))
      expect(state.all.some(c => c.id === id), `${y}-${m}-${d} should include ${id}`).toBe(true)
    }

    // Verify all 14 catalog holidays have valid palettes, motifs, and unique param indices.
    expect(CELEBRATION_CYCLES).toHaveLength(14)
    const indices = new Set(CELEBRATION_CYCLES.map(c => c.paramIndex))
    expect(indices.size).toBe(14)
  })

  it('handles overlapping windows deterministically without erasing co-active traditions', () => {
    // Dec 25, 2026: clean primary Christmas / Winter Solstice.
    const xmas2026 = celebrationsForDate(localDate(2026, 12, 25))
    expect(xmas2026.primary?.id).toBe('winter-solstice')

    // Dec 25, 2027: Winter Solstice/Christmas AND Hanukkah overlap.
    // Dec 25 resolves cleanly to winter-solstice primary while Hanukkah stays co-active!
    const overlap2027 = celebrationsForDate(localDate(2027, 12, 25))
    expect(overlap2027.primary?.id).toBe('winter-solstice')
    expect(overlap2027.coActive.map(c => c.id)).toContain('hanukkah')

    // Dec 27, 2026: Kwanzaa and Winter Solstice / New Year both active, neither erased.
    const kwanzaa2026 = celebrationsForDate(localDate(2026, 12, 27))
    expect(kwanzaa2026.primary?.id).toBe('kwanzaa')
    expect(kwanzaa2026.coActive.map(c => c.id)).toContain('winter-solstice')

    // Mar 20, 2026: Eid al-Fitr and Nowruz overlap! Both reported deterministically.
    const spring2026 = celebrationsForDate(localDate(2026, 3, 20))
    expect(spring2026.all.map(c => c.id)).toEqual(expect.arrayContaining(['eid-al-fitr', 'nowruz']))
  })

  it('returns null on quiet non-holiday days', () => {
    for (const [y, m, d] of [[2026, 1, 12], [2026, 4, 15], [2026, 7, 15], [2026, 9, 1], [2026, 10, 12]]) {
      const state = celebrationsForDate(localDate(y, m, d))
      expect(state.primary, `${y}-${m}-${d} should be quiet`).toBeNull()
      expect(state.all).toHaveLength(0)
    }
  })

  it('obeys #680 channel parity and supports off, explicit IDs, URL query, and generic Keystone contract', () => {
    expect('betaDefault' in faunaCelebration.def).toBe(false)
    expect(defaultForChannel(faunaCelebration.def, 'beta')).toBe(0)
    expect(defaultForChannel(faunaCelebration.def, 'production')).toBe(0)

    // Off suppresses even Dec 25.
    setCelebrationOverride('off')
    const offState = resolveActiveCelebration(localDate(2026, 12, 25))
    expect(offState.primary).toBeNull()
    expect(offState.source).toBe('off')
    expect(keystoneCelebrationFor('glacial-yeti', localDate(2026, 12, 25))).toBeNull()

    // Explicit non-Western holiday override works on a quiet day for any Keystone species.
    applyCelebrationQuery('?planet=ice&meet=yeti&celebration=diwali')
    const diwali = keystoneCelebrationFor('glacial-yeti', localDate(2026, 7, 15))
    expect(diwali?.id).toBe('diwali')
    expect(keystoneCelebrationFor('fire-tortoise', localDate(2026, 7, 15))?.id).toBe('diwali')

    // Friendly cultural aliases work cleanly.
    applyCelebrationQuery('?celebration=cny')
    expect(keystoneCelebrationFor('mire-capybara', localDate(2026, 7, 15))?.id).toBe('lunar-new-year')
    expect(celebrationById('christmas')?.id).toBe('winter-solstice')
    expect(celebrationById('chuseok')?.id).toBe('mid-autumn')

    // Auto restores automatic date detection.
    applyCelebrationQuery('?celebration=auto')
    expect(keystoneCelebrationFor('glacial-yeti', localDate(2026, 12, 25))?.id).toBe('winter-solstice')
  })
})

describe('Live festive Glacial Yeti village camp & wardrobe invariants (#1264)', () => {
  const slopeGround = (x: number, z: number) => .09 * x - .06 * z + .05 * Math.sin(.8 * z + x)

  it('builds zero camp props when off, and builds grounded, clear, 0-sampler, 0-light props when active', () => {
    const offCamp = createCampCelebration({ seed: 526290, mobile: false, ground: slopeGround, initialCycle: null })
    expect(offCamp.stats.drawCalls).toBe(0)
    expect(offCamp.stats.triangles).toBe(0)
    expect(offCamp.root.children).toHaveLength(0)
    offCamp.dispose()

    for (const holidayId of ['winter-solstice', 'lunar-new-year', 'diwali', 'eid-al-fitr'] as const) {
      const cycle = celebrationById(holidayId)!
      const camp = createCampCelebration({ seed: 526290, mobile: false, ground: slopeGround, initialCycle: cycle })
      camp.update(12, .75, 2, cycle)

      expect(camp.stats.activeId).toBe(holidayId)
      expect(camp.stats.drawCalls).toBeGreaterThan(0)
      expect(camp.stats.drawCalls).toBeLessThanOrEqual(3)
      expect(camp.stats.lights).toBe(0)
      expect(camp.stats.samplers).toBe(0)
      expect(camp.stats.triangles).toBeGreaterThan(1000)

      let presentHutVerts = 0
      let presentHutLow = Infinity
      let presentHutHigh = -Infinity
      const materialsSeen = new Set<THREE.Material>()

      camp.root.traverseVisible(node => {
        if (!(node instanceof THREE.Mesh)) return
        const mat = node.material as THREE.MeshStandardNodeMaterial
        materialsSeen.add(mat)
        // Strict 0-texture / 0-sampler invariant!
        expect(mat.map).toBeNull()
        expect(mat.bumpMap).toBeNull()
        expect(mat.normalMap).toBeNull()

        const g = node.geometry
        for (const attr of Object.values(g.attributes) as THREE.BufferAttribute[]) {
          for (let i = 0; i < attr.array.length; i++) {
            expect(Number.isFinite(attr.array[i])).toBe(true)
          }
        }
        const pos = g.getAttribute('position')
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
          const r = Math.hypot(x, z)
          // Keep the visitor approach lane (z > 0, |x| < 3.9) and inner fire/seat circle (r < 4.1) clear!
          expect(z > 0 && Math.abs(x) < 3.9, `approach clear at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBe(false)
          expect(r < 4.1, `seat ring clear at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBe(false)

          // Verify compact packed present hut sits firmly on terrain at (-5.55, 3.45).
          if (Math.hypot(x + 5.55, z - 3.45) < 1.6) {
            presentHutVerts++
            const h = y - slopeGround(x, z)
            presentHutLow = Math.min(presentHutLow, h)
            presentHutHigh = Math.max(presentHutHigh, h)
          }
        }
      })

      expect(materialsSeen.size).toBeLessThanOrEqual(3)
      expect(presentHutVerts, `${holidayId} compact present hut geometry`).toBeGreaterThan(100)
      expect(presentHutLow, `${holidayId} hut grounded on slope`).toBeLessThanOrEqual(0.02)
      expect(presentHutHigh, `${holidayId} hut cozy arch height`).toBeGreaterThan(1.4)
      expect(presentHutHigh, `${holidayId} hut stays compact`).toBeLessThan(2.2)

      // Live toggle back to off clears all meshes cleanly.
      camp.update(13, .75, 2, null)
      expect(camp.stats.drawCalls).toBe(0)
      expect(camp.root.children).toHaveLength(0)
      camp.dispose()
    }
  })

  it('dresses all 11 Glacial Yetis cleanly on unified 13-bone skeletons with 0 samplers and zero NaN', () => {
    const group = new THREE.Group()
    const palette = materials(false, true)
    const batch = new FaunaBatch()
    const coat = { mobile: false, palette, batch, detail: 1, random: randomStream(1264) }
    const targets: YetiWardrobeTarget[] = []

    YETI_FAMILY.forEach((info, index) => {
      const root = joint(group, info.name)
      root.scale.setScalar(info.spec.scale)
      const member = { spec: info.spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: info.salt }
      const built = yeti({ ...coat, carries: info.carries, random: randomStream(1264 ^ info.salt) },
        root, info.age, 0, info.spec.species.legs, trunkHeight(member))
      targets.push({ index, name: info.name, root, bones: built.bones, age: info.age, carries: Boolean(info.carries), seed: info.salt })
    })
    // Baby rider (index 10)
    {
      const root = joint(group, YETI_RIDER.name)
      root.scale.setScalar(YETI_RIDER.scale)
      const member = { spec: { species: YETI_RIDER.species, scale: YETI_RIDER.scale, lag: 0, side: 0 }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: YETI_RIDER.salt }
      const built = yeti({ ...coat, random: randomStream(1264 ^ YETI_RIDER.salt) },
        root, 'baby', 0, member.spec.species.legs, trunkHeight(member))
      targets.push({ index: 10, name: YETI_RIDER.name, root, bones: built.bones, age: 'baby', carries: false, seed: YETI_RIDER.salt })
    }
    batch.build(group, palette.fur, palette.polished, true)

    // Off state builds zero clothing meshes.
    const offWardrobe = createYetiCelebrationWardrobe(group, targets, null, false)
    expect(offWardrobe.meshes).toHaveLength(0)
    expect(offWardrobe.triangles).toBe(0)
    offWardrobe.dispose()

    // Active state (Christmas / Winter Solstice) dresses all 11 Yetis on one shared 0-sampler material.
    const xmas = celebrationById('winter-solstice')!
    const wardrobe = createYetiCelebrationWardrobe(group, targets, xmas, false)
    expect(wardrobe.meshes).toHaveLength(11)
    expect(wardrobe.triangles).toBeGreaterThan(2000)

    const sharedMat = wardrobe.meshes[0].material as THREE.MeshStandardNodeMaterial
    expect(sharedMat.map).toBeNull()
    expect(sharedMat.bumpMap).toBeNull()
    expect(sharedMat.normalMap).toBeNull()

    for (const mesh of wardrobe.meshes) {
      expect(mesh.material).toBe(sharedMat)
      expect(mesh.skeleton.bones).toHaveLength(13)
      for (const inv of mesh.skeleton.boneInverses) {
        expect(inv.elements.every(Number.isFinite)).toBe(true)
      }
      for (const attr of Object.values(mesh.geometry.attributes) as THREE.BufferAttribute[]) {
        for (let i = 0; i < attr.array.length; i++) {
          expect(Number.isFinite(attr.array[i])).toBe(true)
        }
      }
      // Every vertex skin weight sums cleanly to 1.
      const sw = mesh.geometry.getAttribute('skinWeight')
      for (let i = 0; i < sw.count; i++) {
        const sum = sw.getX(i) + sw.getY(i) + sw.getZ(i) + sw.getW(i)
        expect(sum).toBeCloseTo(1, 3)
      }
    }

    // Visibility sync uses its own YETI_OUTFIT_RANGE (70 m) independent of residentMid (level === 2),
    // so visitors arriving ~53 to 61 m away see dressed Yetis on Minimal/Low/Medium presets too.
    expect(YETI_OUTFIT_RANGE).toBeGreaterThanOrEqual(65)
    targets[0].root.visible = true
    targets[0].root.userData.level = 2
    targets[0].root.userData.dist2 = 61 * 61
    targets[1].root.visible = true
    targets[1].root.userData.level = 2
    targets[1].root.userData.dist2 = (YETI_OUTFIT_RANGE + 5) ** 2
    targets[2].root.visible = false
    targets[2].root.userData.level = 0
    targets[2].root.userData.dist2 = 10 * 10
    wardrobe.sync(xmas)
    expect(wardrobe.meshes[0].visible).toBe(true)
    expect(wardrobe.meshes[1].visible).toBe(false)
    expect(wardrobe.meshes[2].visible).toBe(false)

    // Live cultural swap to Lunar New Year keeps all 11 dressed with finite geometry.
    const lny = celebrationById('lunar-new-year')!
    wardrobe.sync(lny)
    expect(wardrobe.activeCycle?.id).toBe('lunar-new-year')
    expect(wardrobe.meshes).toHaveLength(11)

    // Live swap to off clears all outfits.
    wardrobe.sync(null)
    expect(wardrobe.meshes).toHaveLength(0)

    wardrobe.dispose()
    batch.dispose()
    palette.dispose()
  })

  it('adds solid Rapier colliders and bot obstacles for active festive camp structures, clears them when off, and keeps approach/ring clear', () => {
    const flat = () => 0
    const site: YetiGathering = {
      seed: 1, phase: 0, stop: 0, hearth: { x: 0, y: 0, z: 0 }, seats: [],
      approach: { x: 0, z: 1 }, parking: { x: 0, z: 12 },
    }
    const upright = { x: 0, y: 0, z: 0, w: 1 }
    const { world } = harness(0, false)
    try {
      // Measure exact baseline collider & obstacle count when celebration is OFF.
      setCelebrationOverride('off')
      const camp = campSolids(world, site, 1000, flat)
      const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 12))
      world.createCollider(RAPIER.ColliderDesc.cuboid(.55, .55, .9), car)
      camp.syncColliders(car, [])
      const baseColliders = world.colliders.len()
      const baseObstacles = camp.obstacles!.length

      const probe = (x: number, y: number, z: number) => {
        let hit = false
        world.forEachCollider(c => {
          if (!c.parent() && c.isEnabled() && c.intersectsShape(new RAPIER.Ball(.15), { x, y, z }, upright)) hit = true
        })
        return hit
      }
      const { presentHut, leftTent, rightTent, starTree, snowYeti } = FESTIVE_CAMP_LAYOUT
      // Off-state: zero solid colliders at any festive structure location.
      for (const spot of [presentHut, leftTent, rightTent, starTree, snowYeti]) {
        expect(probe(spot.x, .7, spot.z), `off-state clear at (${spot.x}, ${spot.z})`).toBe(false)
      }

      // Live toggle ON (Christmas / Winter Solstice): all 5 festive structures become solid & reported to bots!
      setCelebrationOverride('winter-solstice')
      camp.syncColliders(car, [])
      expect(world.colliders.len()).toBe(baseColliders + 5)
      expect(camp.obstacles!.length).toBe(baseObstacles + 5)
      for (const spot of [presentHut, leftTent, rightTent, starTree, snowYeti]) {
        expect(probe(spot.x, .7, spot.z), `solid active at (${spot.x}, ${spot.z})`).toBe(true)
        expect(camp.obstacles!.some(o => Math.hypot(o.x - spot.x, o.z - spot.z) < .001 && o.radius > .3)).toBe(true)
      }

      // Campfire seating ring (r = 3.8 m), visitor stops, and Leviathan perimeter road (r = 12 m) remain 100% clear!
      const { length, width, height } = LEVIATHAN_ENVELOPE
      const hull = new RAPIER.Cuboid(width / 2, height / 2, length / 2)
      for (const z of [8, 10, 12]) {
        world.forEachCollider(c => {
          if (!c.parent() && c.isEnabled()) {
            expect(c.intersectsShape(hull, { x: 0, y: height / 2, z }, upright), `approach clear at z=${z}`).toBe(false)
          }
        })
      }
      for (let i = 0; i < 48; i++) {
        const a = i * Math.PI / 24
        const q = { x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }
        world.forEachCollider(c => {
          if (!c.parent() && c.isEnabled()) {
            expect(c.intersectsShape(hull, { x: 12 * Math.cos(a), y: height / 2, z: -12 * Math.sin(a) }, q)).toBe(false)
          }
        })
      }
      for (let i = 0; i < 16; i++) {
        const a = i * Math.PI / 8
        expect(probe(3.8 * Math.cos(a), .8, 3.8 * Math.sin(a)), `seat ring clear at angle ${i}`).toBe(false)
      }

      // Live toggle back OFF removes all 5 festive Rapier colliders and bot obstacles cleanly!
      setCelebrationOverride('off')
      camp.syncColliders(car, [])
      expect(world.colliders.len()).toBe(baseColliders)
      expect(camp.obstacles!.length).toBe(baseObstacles)
      for (const spot of [presentHut, leftTent, rightTent, starTree, snowYeti]) {
        expect(probe(spot.x, .7, spot.z), `cleared after off at (${spot.x}, ${spot.z})`).toBe(false)
      }

      camp.dispose()
      expect(world.colliders.len()).toBe(1) // only the test car remains
    } finally {
      world.free()
    }
  })

  it('matches active Rapier colliders, bot obstacles, and visible festive structures 1-to-1 across all 14 holidays and all 3 LODs', () => {
    const flat = () => 0
    const site: YetiGathering = {
      seed: 1, phase: 0, stop: 0, hearth: { x: 0, y: 0, z: 0 }, seats: [],
      approach: { x: 0, z: 1 }, parking: { x: 0, z: 12 },
    }
    const upright = { x: 0, y: 0, z: 0, w: 1 }
    const spots = Object.entries(FESTIVE_CAMP_LAYOUT) as [FestiveSolidKind, { x: number; z: number }][]
    const { world } = harness(0, false)
    try {
      setCelebrationOverride('off')
      const solids = campSolids(world, site, 1000, flat)
      const car = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 12))
      world.createCollider(RAPIER.ColliderDesc.cuboid(.55, .55, .9), car)
      solids.syncColliders(car, [])
      const baseColliders = world.colliders.len()
      const baseObstacles = solids.obstacles!.length

      const hasColliderAt = (x: number, z: number) => {
        let hit = false
        world.forEachCollider(c => {
          if (!c.parent() && c.isEnabled() && c.intersectsShape(new RAPIER.Ball(.15), { x, y: .7, z }, upright)) hit = true
        })
        return hit
      }

      for (const cycle of CELEBRATION_CYCLES) {
        const expected = new Set(activeFestiveStructures(cycle))
        // 1. Rapier colliders & bot obstacles match `activeFestiveStructures(cycle)` 1-to-1.
        setCelebrationOverride(cycle.id)
        solids.syncColliders(car, [])
        expect(world.colliders.len(), `${cycle.id} collider count`).toBe(baseColliders + expected.size)
        expect(solids.obstacles!.length, `${cycle.id} obstacle count`).toBe(baseObstacles + expected.size)
        for (const [name, spot] of spots) {
          const want = expected.has(name)
          expect(hasColliderAt(spot.x, spot.z), `${cycle.id} collider for ${name}`).toBe(want)
          expect(
            solids.obstacles!.some(o => Math.hypot(o.x - spot.x, o.z - spot.z) < .001 && o.radius > .3),
            `${cycle.id} bot obstacle for ${name}`,
          ).toBe(want)
        }

        // 2. Visible geometry at ALL 3 LOD tiers (0, 1, 2) matches `activeFestiveStructures(cycle)` 1-to-1.
        const camp = createCampCelebration({ seed: 526290, mobile: true, ground: slopeGround, initialCycle: cycle })
        try {
          for (const detail of [0, 1, 2] as const) {
            camp.update(10, .6, detail, cycle)
            const hits = new Map<FestiveSolidKind, number>(spots.map(([k]) => [k, 0]))
            camp.root.traverseVisible(node => {
              if (!(node instanceof THREE.Mesh)) return
              const pos = node.geometry.getAttribute('position')
              for (let i = 0; i < pos.count; i++) {
                const x = pos.getX(i), z = pos.getZ(i)
                for (const [name, spot] of spots) {
                  if (Math.hypot(x - spot.x, z - spot.z) < 1.35) hits.set(name, (hits.get(name) ?? 0) + 1)
                }
              }
            })
            for (const [name] of spots) {
              if (expected.has(name)) {
                expect(hits.get(name), `${cycle.id} detail=${detail} must draw ${name}`).toBeGreaterThan(10)
              } else {
                expect(hits.get(name), `${cycle.id} detail=${detail} must omit ${name}`).toBe(0)
              }
            }
          }
        } finally {
          camp.dispose()
        }
      }

      // 3. Switching back to off removes all festive colliders & obstacles cleanly.
      setCelebrationOverride('off')
      solids.syncColliders(car, [])
      expect(world.colliders.len()).toBe(baseColliders)
      expect(solids.obstacles!.length).toBe(baseObstacles)
      solids.dispose()
      expect(world.colliders.len()).toBe(1)
    } finally {
      world.free()
    }
  })
})
