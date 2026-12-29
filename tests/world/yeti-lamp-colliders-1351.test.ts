/**
 * Issue #1351: Multi-seed physics collider & clearance invariants for Yeti village lamps.
 *
 * Invariants held across seeds 827566, 526290, 1, 42, and 7:
 *  1. Every exterior snow-approach lamp post AND every interior cave totem post registers solid
 *     RAPIER.RoundCylinder colliders (trunk + base cairn, never sharp boxes), activating well
 *     beyond the interior 56 m cutoff when vehicles approach from outside.
 *  2. Driving a real MiraBuggy straight at an exterior lamp post is physically halted by its
 *     round-cylinder collider (zero ghost pass-through).
 *  3. The full drive corridor from exterior arrival -> outdoor campfire -> cave hall remains
 *     completely unobstructed for the Omega / Leviathan envelope.
 *  4. No exterior or interior lamp post creates an Omega wedging trap against a Yeti hut/lodge
 *     or outdoor camp shelter/tent.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, TIMBER_GROUPS, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { LEVIATHAN_ENVELOPE } from '../../src/world/architecture/grammar'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { sunDayLength } from '../../src/world/sky/skyParams'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { findYetiHomeCavern } from '../../src/world/terrain/caves/yetiHomeCave'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { timberImpact } from '../../src/world/terrain/timber'
import { blankSolid, treeCollider, treeSolidsOf } from '../../src/world/terrain/trees'
import { yetiHallAccess } from '../../src/world/yetiCamp/cave/access'
import { planApproachLamps } from '../../src/world/yetiCamp/cave/approachLamps'
import { planInteriorVillage } from '../../src/world/yetiCamp/cave/layout'
import { interiorVillageSolids } from '../../src/world/yetiCamp/cave/solids'
import { campSolids } from '../../src/world/yetiCamp/solids'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const SEEDS = [827566, 526290, 1, 42, 7] as const
/** Widest vehicle outer track width (Omega / Leviathan envelope, m). */
const OMEGA_WIDTH = LEVIATHAN_ENVELOPE.width // 2.8 m

function buildGlacial(seed: number) {
  const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  return { data, sampler }
}

describe('Yeti village lamp round-cylinder colliders & clearance (#1351)', () => {
  it.each(SEEDS)('registers round-cylinder colliders for all exterior & interior lamps and keeps corridor + Omega clearance clean on seed %i', seed => {
    const { data, sampler } = buildGlacial(seed)
    const cavern = findYetiHomeCavern(data)!
    expect(cavern?.yetiSanctuary?.snowApproach).toBeTruthy()
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const lamps = planApproachLamps(cavern, seed, heightAt)
    const plan = planInteriorVillage(cavern)!
    expect(lamps.length).toBeGreaterThanOrEqual(4)
    expect(plan.posts.length).toBeGreaterThanOrEqual(2)

    const { world } = harness(0, false)
    const solids = interiorVillageSolids(world, cavern, data.size, heightAt, seed)!
    expect(solids).not.toBeNull()
    try {
      // 1. Activate from the outermost exterior lamp post (often > 60 m from interior hearth).
      const farLamp = lamps.find(l => l.li === 2) ?? lamps[0]
      const outerProbe = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(farLamp.worldX + 8, farLamp.worldY + 1.5, farLamp.worldZ),
      )
      solids.syncColliders(outerProbe, [])
      world.step()

      // Every exterior lamp must block horizontal rays at BOTH trunk height and cairn height with RoundCylinder shapes.
      for (const lamp of lamps) {
        const trunkRay = new RAPIER.Ray(
          { x: lamp.worldX - 4, y: lamp.worldY + Math.min(1.1, lamp.height * 0.6), z: lamp.worldZ },
          { x: 1, y: 0, z: 0 },
        )
        const trunkHit = world.castRay(trunkRay, 8, true)
        expect(trunkHit, `seed ${seed} exterior lamp li=${lamp.li} side=${lamp.sideSign} trunk hit`).not.toBeNull()
        expect(trunkHit!.collider.shape).toBeInstanceOf(RAPIER.RoundCylinder)
        expect(trunkHit!.collider.collisionGroups()).toBe(TIMBER_GROUPS)

        const cairnRay = new RAPIER.Ray(
          { x: lamp.worldX - 4, y: lamp.worldY + 0.06, z: lamp.worldZ },
          { x: 1, y: 0, z: 0 },
        )
        const cairnHit = world.castRay(cairnRay, 8, true)
        expect(cairnHit, `seed ${seed} exterior lamp li=${lamp.li} side=${lamp.sideSign} cairn hit`).not.toBeNull()
        expect(cairnHit!.collider.shape).toBeInstanceOf(RAPIER.RoundCylinder)
        expect(cairnHit!.timeOfImpact, `seed ${seed} cairn radius`).toBeLessThanOrEqual(4 - lamp.cairnRadius + 0.14)
      }

      // 2. Audit parity: every interior cave totem lamp post has an active RoundCylinder collider.
      const innerProbe = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(plan.hearthX, plan.hearthY + 10, plan.hearthZ),
      )
      solids.syncColliders(innerProbe, [])
      world.step()
      for (const post of plan.posts) {
        // Cast a short ray from the clear hearth side (1.0 m away) so a perimeter hut behind the post cannot shadow it.
        const toHearthX = plan.hearthX - post.worldX
        const toHearthZ = plan.hearthZ - post.worldZ
        const toHearthLen = Math.hypot(toHearthX, toHearthZ) || 1
        const dx = toHearthX / toHearthLen, dz = toHearthZ / toHearthLen
        const ray = new RAPIER.Ray(
          { x: post.worldX + dx * 1.0, y: post.worldY + 1.2, z: post.worldZ + dz * 1.0 },
          { x: -dx, y: 0, z: -dz },
        )
        const hit = world.castRay(ray, 2.0, true)
        expect(hit, `seed ${seed} interior post (${post.role}) hit`).not.toBeNull()
        expect(hit!.collider.shape).toBeInstanceOf(RAPIER.RoundCylinder)
        expect(hit!.timeOfImpact, `seed ${seed} interior post radius`).toBeCloseTo(1.0 - post.radius, 1)
      }

      // 3. Full drive corridor (exterior arrival -> sill -> cave hall -> campfire) stays completely open for Omega.
      const access = yetiHallAccess(data, sampler)!
      expect(access).toBeTruthy()
      const omegaHull = new RAPIER.Cuboid(
        LEVIATHAN_ENVELOPE.width / 2,
        LEVIATHAN_ENVELOPE.height / 2,
        LEVIATHAN_ENVELOPE.length / 2,
      )
      const q = new THREE.Quaternion()
      for (let i = 0; i < access.lane.length; i += 2) {
        const cur = access.lane[i]
        const next = access.lane[Math.min(access.lane.length - 1, i + 1)]
        const prev = access.lane[Math.max(0, i - 1)]
        const yaw = Math.atan2(next.x - prev.x, next.z - prev.z)
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
        const at = { x: cur.x, y: cur.y + LEVIATHAN_ENVELOPE.height / 2 + 0.15, z: cur.z }
        world.forEachCollider(col => {
          if (col.isEnabled() && col.intersectsShape(omegaHull, at, q)) {
            throw new Error(`seed ${seed}: lamp/village collider blocks arrival->hall corridor at lane[${i}]`)
          }
        })
      }

      // 4. Exterior lamp posts never overlap or entangle any outdoor camp obstacle or interior hut,
      // and leave >= 2.8 m clearance from interior lodges (tight outer-camp flank gaps are verified
      // physically with a real Rapier Omega drive-in/reverse-out test below).
      const residents = planResidents(data, sampler)
      if (residents.gathering) {
        const outdoor = campSolids(world, residents.gathering, data.size, heightAt)
        try {
          const outdoorObs = outdoor.obstacles ?? []
          for (const lamp of lamps) {
            for (const obs of outdoorObs) {
              const gap = Math.hypot(lamp.worldX - obs.x, lamp.worldZ - obs.z) - lamp.cairnRadius - obs.radius
              expect(
                gap,
                `seed ${seed}: exterior lamp li=${lamp.li} side=${lamp.sideSign} overlaps outdoor camp obstacle (${gap.toFixed(2)} m)`,
              ).toBeGreaterThan(0.5)
            }
          }
        } finally {
          outdoor.dispose()
        }
      }
      for (const lamp of lamps) {
        for (const hut of plan.huts) {
          const hutR = hut.radius * (hut.ledge ? 1 : 0.92)
          const gap = Math.hypot(lamp.worldX - hut.worldX, lamp.worldZ - hut.worldZ) - lamp.cairnRadius - hutR
          expect(
            gap,
            `seed ${seed}: exterior lamp li=${lamp.li} side=${lamp.sideSign} too close (${gap.toFixed(2)} m) to interior hut ${hut.index}`,
          ).toBeGreaterThanOrEqual(OMEGA_WIDTH)
        }
      }
    } finally {
      solids.dispose()
      world.free()
    }
  }, 60_000)

  it.each(SEEDS)('physically stops a MiraBuggy driven straight into an exterior lamp post on seed %i', seed => {
    const { data, sampler } = buildGlacial(seed)
    const cavern = findYetiHomeCavern(data)!
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const lamps = planApproachLamps(cavern, seed, heightAt)
    const target = lamps.find(l => l.li === 2) ?? lamps[0]
    const postY = target.worldY

    const h = harness(9.81, false)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(60, 0.5, 60)
        .setTranslation(target.worldX, postY - 0.5, target.worldZ)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    Object.assign(h.terrain, { size: data.size, heightAt: () => postY })
    h.world.step()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const solids = interiorVillageSolids(h.world, cavern, data.size, () => postY, seed)!
    const startZ = target.worldZ + 7.5
    const buggy = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(target.worldX, postY + 1.0, startZ), 0, 0, false)
    buggy.isLocal = true
    try {
      let minZ = Infinity
      for (let i = 0; i < 320; i++) {
        solids.syncColliders(buggy.body, [])
        input.state.y = i >= 45 ? 1 : 0
        h.step(buggy)
        minZ = Math.min(minZ, buggy.body.translation().z)
      }
      // Buggy must drive forward toward the lamp post and be physically stopped before passing its center.
      expect(minZ, `seed ${seed}: buggy drove toward lamp`).toBeLessThan(startZ - 3.0)
      expect(minZ, `seed ${seed}: buggy stopped by lamp collider`).toBeGreaterThan(target.worldZ + 0.5)
    } finally {
      buggy.dispose()
      solids.dispose()
      h.world.free()
    }
  }, 60_000)

  it('keeps full-speed Buggy and Omega lamp impacts within live solid tree trunk lift (straight & wheel over stones)', () => {
    const { data, sampler } = buildGlacial(827566)
    const cavern = findYetiHomeCavern(data)!
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const lamps = planApproachLamps(cavern, 827566, heightAt)
    const tall = lamps.filter(l => l.li === 2).sort((a, b) => b.cairnHeight - a.cairnHeight)[0]
    const short = lamps.filter(l => l.li === 0).sort((a, b) => b.cairnHeight - a.cairnHeight)[0]
    const wheelHalf: Record<'buggy' | 'omega', number> = { buggy: 1.1, omega: 1.12 }

    const runFullSpeed = (
      kind: 'buggy' | 'omega',
      targetX: number,
      targetY: number,
      targetZ: number,
      headingRad: number,
      lateralOffset: number,
      plant: (world: RAPIER.World) => { dispose?: () => void },
    ) => {
      const h = harness(9.81, false)
      const floor = h.world.createCollider(
        RAPIER.ColliderDesc.cuboid(140, 0.5, 140)
          .setTranslation(targetX, targetY - 0.5, targetZ)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.9),
      )
      Object.assign(h.terrain, { size: data.size, heightAt: () => targetY })
      const planted = plant(h.world)
      // Keep only the floor and the target lamp/trunk colliders so the 85 m run-up is clear from all 4 headings.
      const toRemove: RAPIER.Collider[] = []
      h.world.forEachCollider(col => {
        if (col.handle === floor.handle) return
        const t = col.translation()
        if (Math.hypot(t.x - targetX, t.z - targetZ) > 1.5) toRemove.push(col)
      })
      for (const col of toRemove) h.world.removeCollider(col, false)
      h.world.step()

      const runUp = 85
      const fx = -Math.sin(headingRad), fz = -Math.cos(headingRad)
      const rx = Math.cos(headingRad), rz = -Math.sin(headingRad)
      const sx = targetX - fx * runUp + rx * lateralOffset
      const sz = targetZ - fz * runUp + rz * lateralOffset
      const car = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(sx, targetY + 1.0, sz), headingRad, 0, false)
      car.isLocal = false
      try {
        h.step(car, 45)
        const restY = car.body.translation().y
        let maxLift = 0, minUpright = 1, maxAlong = -Infinity, peakSpeed = 0
        let contactStep = -1, speedAfter = 0
        for (let i = 0; i < 420; i++) {
          car.input.y = 1
          timberImpact(h.world, car.body, FIXED_DT, car.zorbed)
          h.step(car)
          const p = car.body.translation(), lv = car.body.linvel(), q = car.body.rotation()
          const spd = Math.hypot(lv.x, lv.z)
          const along = (p.x - targetX) * fx + (p.z - targetZ) * fz
          if (contactStep < 0) {
            peakSpeed = Math.max(peakSpeed, spd)
            const dist = Math.hypot(p.x - targetX, p.z - targetZ)
            if (dist < 4.5 && (car.touchingSolid(false) || spd < peakSpeed * 0.92 || p.y - restY > 0.04 || along > 0)) {
              contactStep = i
              speedAfter = spd
            }
          } else if (i === contactStep + 25) {
            speedAfter = spd
          }
          maxLift = Math.max(maxLift, p.y - restY)
          minUpright = Math.min(minUpright, 1 - 2 * (q.x * q.x + q.z * q.z))
          maxAlong = Math.max(maxAlong, along)
          if (contactStep >= 0 && i >= contactStep + 60) break
          if (along > 18) break
        }
        return { peakSpeed, maxLift, minUpright, maxAlong, speedAfter }
      } finally {
        car.dispose()
        planted.dispose?.()
        h.world.free()
      }
    }

    const plantConifer = (world: RAPIER.World) => {
      const trees = new Float32Array(TREE_STRIDE)
      trees[3] = 1
      trees[4] = SPECIES.conifer
      const stem = blankSolid()
      treeSolidsOf({ trees, treeOriginalSlots: undefined, seed: 1 }, 0, 0, 0, false, [stem, blankSolid()])
      world.createCollider(treeCollider(stem, true))
      return {}
    }

    const plantLampFromSolids = (lamp: typeof tall) => (world: RAPIER.World) => {
      const solids = interiorVillageSolids(world, cavern, data.size, () => lamp.worldY, 827566)!
      const probe = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(lamp.worldX + 6, lamp.worldY + 1.5, lamp.worldZ),
      )
      solids.syncColliders(probe, [])
      world.removeRigidBody(probe)
      return { dispose: () => solids.dispose() }
    }

    // Derive per-vehicle lift ceiling directly from live v26.12.2601 solid conifer trunks.
    const trunkLift = {
      buggy: runFullSpeed('buggy', 0, 0, 0, 0, 0, plantConifer).maxLift,
      omega: runFullSpeed('omega', 0, 0, 0, 0, 0, plantConifer).maxLift,
    }

    // Worst-case full-speed lamp checks using real interiorVillageSolids (tall + short, straight + wheel over stones, 4 headings).
    const headings = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]
    const cases: Array<{ kind: 'buggy' | 'omega'; lamp: typeof tall; offset: number; straight: boolean; label: string }> = [
      { kind: 'buggy', lamp: tall, offset: 0, straight: true, label: 'buggy tall straight' },
      { kind: 'buggy', lamp: tall, offset: wheelHalf.buggy + (tall.postRadius + tall.cairnRadius) * 0.5, straight: false, label: 'buggy tall wheelOverStones' },
      { kind: 'buggy', lamp: short, offset: 0, straight: true, label: 'buggy short straight' },
      { kind: 'buggy', lamp: short, offset: wheelHalf.buggy + (short.postRadius + short.cairnRadius) * 0.5, straight: false, label: 'buggy short wheelOverStones' },
      { kind: 'omega', lamp: tall, offset: 0, straight: true, label: 'omega tall straight' },
      { kind: 'omega', lamp: tall, offset: wheelHalf.omega + (tall.postRadius + tall.cairnRadius) * 0.5, straight: false, label: 'omega tall wheelOverStones' },
      { kind: 'omega', lamp: short, offset: 0, straight: true, label: 'omega short straight' },
      { kind: 'omega', lamp: short, offset: wheelHalf.omega + (short.postRadius + short.cairnRadius) * 0.5, straight: false, label: 'omega short wheelOverStones' },
    ]
    const rows: string[] = [`conifer baseline: buggy=${trunkLift.buggy.toFixed(3)}m omega=${trunkLift.omega.toFixed(3)}m`]
    for (const c of cases) {
      let worstLift = 0, worstPeak = 0
      const lifts: string[] = [], afters: string[] = []
      for (const hd of headings) {
        const r = runFullSpeed(c.kind, c.lamp.worldX, c.lamp.worldY, c.lamp.worldZ, hd, c.offset, plantLampFromSolids(c.lamp))
        const tag = `${c.label} @ ${Math.round((hd * 180) / Math.PI)}°`
        expect(r.peakSpeed, `${tag}: reached full speed`).toBeGreaterThan(25)
        expect(r.maxLift, `${tag}: lift (${r.maxLift.toFixed(3)} m) vs conifer trunk (${trunkLift[c.kind].toFixed(3)} m)`).toBeLessThanOrEqual(trunkLift[c.kind] + 0.02)
        expect(r.minUpright, `${tag}: stays upright`).toBeGreaterThan(0.5)
        if (c.straight) expect(r.maxAlong, `${tag}: physically stopped before crossing post`).toBeLessThan(-0.5)
        worstLift = Math.max(worstLift, r.maxLift)
        worstPeak = Math.max(worstPeak, r.peakSpeed)
        lifts.push(r.maxLift.toFixed(3))
        afters.push(r.speedAfter.toFixed(1))
      }
      rows.push(`${c.label}: peak=${worstPeak.toFixed(1)}m/s maxLift=${worstLift.toFixed(3)}m lifts=[${lifts.join(',')}] speedAfter=[${afters.join(',')}]`)
    }
    console.log('FULL_SPEED_LAMP_MATRIX\n' + rows.join('\n'))
  }, 60_000)

  it('keeps real Yeti hall-walk routes from outdoor fire to cave hall clear of all six approach lamps across all 5 seeds', () => {
    const saved = sunDayLength.value
    try {
      sunDayLength.value = 1200
      for (const seed of SEEDS) {
        const { data, sampler } = buildGlacial(seed)
        const cavern = findYetiHomeCavern(data)!
        const lamps = planApproachLamps(cavern, seed, (x, z) => sampler.heightAt(x, z))
        const plants = planGlacialFlora(sampler).map(glacialFootprint)
        const plans = planResidents(data, sampler, 1, undefined, undefined, plants)
        plans.syncCamp!()
        const hall = plans.hall!
        expect(hall.trip.active, `seed ${seed}: hall trip active`).toBe(true)
        const group = plans.yeti!.group
        const visitors = group.members.flatMap((_, i) => hall.trip.includes(i) ? [i] : [])
        expect(visitors.length, `seed ${seed}: 3 hall visitors`).toBeGreaterThanOrEqual(3)

        const pose = newCreaturePose(2)
        for (const i of visitors) {
          const r = coatRadius(i)
          const legs = group.members[i].legs.filter(l => !l.still)
          // The evening musician can be a hall visitor. Check both errands against the lamps.
          const player = plans.harp?.player
          const hallLegs = legs.filter(l => l.path !== player?.out.path && l.path !== player?.back.path)
          expect(hallLegs.length, `seed ${seed} walker ${i}: hall outward + return legs`).toBe(2)
          for (const leg of legs) {
            const line = Array.from(leg.path.x, (x, k) => ({ x, z: leg.path.z[k] }))
            for (const lamp of lamps) {
              const obsR = Math.max(lamp.cairnRadius, lamp.postRadius + Math.hypot(lamp.leanX, lamp.leanZ))
              const dist = distanceToPolyline(line, false, lamp.worldX, lamp.worldZ)
              expect(
                dist - r - obsR,
                `seed ${seed} walker ${i} clears lamp li=${lamp.li} side=${lamp.sideSign}`,
              ).toBeGreaterThan(0)
            }
            const tEnd = leg.start + leg.pre + leg.move + leg.post
            for (let t = leg.start; t <= tEnd; t += 0.5) {
              creaturePose(plans.yetiPlan, 0, i, t - group.phase, hall.access.floorAt, pose)
              for (const lamp of lamps) {
                const dist = Math.hypot(pose.x - lamp.worldX, pose.z - lamp.worldZ)
                expect(dist - r - lamp.cairnRadius, `seed ${seed} walker ${i} pose at t=${t.toFixed(1)}`).toBeGreaterThan(0)
              }
            }
          }
        }
      }
    } finally {
      sunDayLength.value = saved
    }
  }, 60_000)

  it.each([827566, 42])('never wedges an Omega between the tightest lamp post and adjacent Yeti lodge on seed %i', seed => {
    const { data, sampler } = buildGlacial(seed)
    const cavern = findYetiHomeCavern(data)!
    const plan = planInteriorVillage(cavern)!
    // Find the tightest (interior totem post, perimeter hut) gap on this seed.
    let best: { post: typeof plan.posts[number]; hut: typeof plan.huts[number]; gap: number } | null = null
    for (const post of plan.posts) {
      for (const hut of plan.huts) {
        const hutR = hut.radius * (hut.ledge ? 1 : 0.92)
        const gap = Math.hypot(post.worldX - hut.worldX, post.worldZ - hut.worldZ) - post.radius - hutR
        if (!best || gap < best.gap) best = { post, hut, gap }
      }
    }
    expect(best).not.toBeNull()
    const { post, hut } = best!
    const midX = (post.worldX + hut.worldX) * 0.5
    const midZ = (post.worldZ + hut.worldZ) * 0.5
    const floorY = post.worldY
    // Approach from the hearth/plaza side directly into the gap midpoint, then reverse cleanly back out.
    const fromX = plan.hearthX - midX, fromZ = plan.hearthZ - midZ
    const fromLen = Math.hypot(fromX, fromZ) || 1
    const nx = fromX / fromLen, nz = fromZ / fromLen
    const startX = midX + nx * 6.5, startZ = midZ + nz * 6.5
    // Vehicle forward is (-sin(heading), -cos(heading)), so aim along (-nx, -nz) into the gap.
    const heading = Math.atan2(nx, nz)

    const h = harness(9.81, false)
    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(80, 0.5, 80)
        .setTranslation(plan.hearthX, floorY - 0.5, plan.hearthZ)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    Object.assign(h.terrain, { size: data.size, heightAt: () => floorY })
    h.world.step()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const solids = interiorVillageSolids(h.world, cavern, data.size, (x, z) => sampler.heightAt(x, z), seed)!
    const omega = createVehicle(h.game, h.terrain, 'omega', new THREE.Vector3(startX, floorY + 1.2, startZ), heading, 0, false)
    omega.isLocal = true
    try {
      // Settle, drive straight into the post-hut gap, then reverse back toward the plaza.
      for (let i = 0; i < 200; i++) {
        solids.syncColliders(omega.body, [])
        input.state.y = i >= 45 ? 1 : 0
        h.step(omega)
      }
      const contactPos = omega.body.translation()
      const distAtContact = Math.hypot(contactPos.x - midX, contactPos.z - midZ)
      for (let i = 0; i < 180; i++) {
        solids.syncColliders(omega.body, [])
        input.state.y = -1
        h.step(omega)
      }
      const exitPos = omega.body.translation()
      const distAfterReverse = Math.hypot(exitPos.x - midX, exitPos.z - midZ)
      // Smooth round-cylinder post + hut colliders must let Omega back straight out without wedging.
      expect(distAfterReverse, `seed ${seed}: Omega backs cleanly out of post-hut gap`).toBeGreaterThan(distAtContact + 2.0)
    } finally {
      omega.dispose()
      solids.dispose()
      h.world.free()
    }
  }, 60_000)

  it('never wedges an Omega between the tightest exterior lamp post and adjacent outdoor camp structure on seed 7', () => {
    const { data, sampler } = buildGlacial(7)
    const cavern = findYetiHomeCavern(data)!
    const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
    const lamps = planApproachLamps(cavern, 7, heightAt)
    const residents = planResidents(data, sampler)
    expect(residents.gathering).toBeTruthy()
    const gathering = residents.gathering!

    const h = harness(9.81, false)
    const probeSolids = campSolids(h.world, gathering, data.size, heightAt)
    const obsList = probeSolids.obstacles ?? []
    let tight: { lamp: typeof lamps[number]; obs: typeof obsList[number]; gap: number } | null = null
    for (const lamp of lamps) {
      for (const obs of obsList) {
        const gap = Math.hypot(lamp.worldX - obs.x, lamp.worldZ - obs.z) - lamp.cairnRadius - obs.radius
        if (!tight || gap < tight.gap) tight = { lamp, obs, gap }
      }
    }
    probeSolids.dispose()
    expect(tight).not.toBeNull()

    const { lamp, obs } = tight!
    const midX = (lamp.worldX + obs.x) * 0.5
    const midZ = (lamp.worldZ + obs.z) * 0.5
    const floorY = lamp.worldY
    // Approach perpendicular to the lamp-to-obstacle chord directly into the gap, then reverse cleanly out.
    const cx = obs.x - lamp.worldX, cz = obs.z - lamp.worldZ
    const clen = Math.hypot(cx, cz) || 1
    const nx = -cz / clen, nz = cx / clen
    const startX = midX + nx * 6.5, startZ = midZ + nz * 6.5
    const heading = Math.atan2(nx, nz)

    h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(80, 0.5, 80)
        .setTranslation(midX, floorY - 0.5, midZ)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    Object.assign(h.terrain, { size: data.size, heightAt: () => floorY })
    h.world.step()
    const input = new Input(new EventTarget() as unknown as Window)
    Object.assign(h.game, { input, time: 0 })
    const caveSolids = interiorVillageSolids(h.world, cavern, data.size, () => floorY, 7)!
    const outdoorSolids = campSolids(h.world, gathering, data.size, () => floorY)
    const omega = createVehicle(h.game, h.terrain, 'omega', new THREE.Vector3(startX, floorY + 1.2, startZ), heading, 0, false)
    omega.isLocal = true
    try {
      for (let i = 0; i < 200; i++) {
        caveSolids.syncColliders(omega.body, [])
        outdoorSolids.syncColliders(omega.body, [])
        input.state.y = i >= 45 ? 1 : 0
        h.step(omega)
      }
      const contactPos = omega.body.translation()
      const distAtContact = Math.hypot(contactPos.x - midX, contactPos.z - midZ)
      for (let i = 0; i < 180; i++) {
        caveSolids.syncColliders(omega.body, [])
        outdoorSolids.syncColliders(omega.body, [])
        input.state.y = -1
        h.step(omega)
      }
      const exitPos = omega.body.translation()
      const distAfterReverse = Math.hypot(exitPos.x - midX, exitPos.z - midZ)
      expect(distAfterReverse, 'seed 7: Omega backs cleanly out of tightest exterior lamp-to-camp gap').toBeGreaterThan(distAtContact + 2.0)
    } finally {
      omega.dispose()
      caveSolids.dispose()
      outdoorSolids.dispose()
      h.world.free()
    }
  }, 60_000)
})
