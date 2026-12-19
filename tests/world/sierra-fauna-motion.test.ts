import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { createSierraDeerMotion, createSierraDeerPose, type DeerPose } from '../../src/world/terrain/sierraFauna/motion'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'

const family = ['buck', 'doe', 'fawn'] as const
const scales = [1.01, .91, .57]
const radii = [.76, .70, .48]
const sockets = [[.34, .075], [.34, -.075], [-.356, .080], [-.356, -.080]]
const tolerance = 1e-7

function toeHeight(hoof: DeerPose['hooves'][number], scale: number, side: number) {
  const c = Math.cos(hoof.yaw), s = Math.sin(hoof.yaw)
  const x = scale * (.065 * c + side * .017 * s)
  const z = scale * (-.065 * s + side * .017 * c)
  return { x: hoof.x + x, z: hoof.z + z, y: hoof.y - (hoof.nx * x + hoof.nz * z) / hoof.ny }
}

it.each([1, 373048])('walks and feeds the whole deer family with planted toes on native seed %i', seed => {
  const terrain = generateTerrain(seed, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const motion = createSierraDeerMotion({ seed, ground })
  const late = createSierraDeerMotion({ seed, ground })
  let current = family.map(createSierraDeerPose), previous = family.map(createSierraDeerPose)
  const snapshot = createSierraDeerPose()
  const origins = family.map(() => ({ x: 0, z: 0 }))
  const traveled = [0, 0, 0], feeding = [false, false, false], plantedInTurn = [false, false, false]

  for (let frame = 0; frame < 2400; frame++) {
    const seconds = 1_800_000_000 + frame / 40
    for (const [i, kind] of family.entries()) {
      const pose = current[i], old = previous[i], scale = scales[i]
      const label = `${kind}, seed ${seed}, frame ${frame}`
      if (!motion.sample(kind, seconds, pose)) throw Error(`No usable pose for ${label}`)
      if (!frame) origins[i] = { x: pose.x, z: pose.z }
      traveled[i] = Math.max(traveled[i], Math.hypot(pose.x - origins[i].x, pose.z - origins[i].z))
      if (pose.feed > .5 && pose.speed === 0 && pose.hooves.every(foot => foot.stance === 1)) feeding[i] = true
      if (!(Math.hypot(pose.x - 9, pose.z - 3) + radii[i] <= 4.8)) throw Error(`Body outside meadow for ${label}`)
      if (frame && Math.hypot(pose.x - old.x, pose.z - old.z) > .07) throw Error(`Body jumped for ${label}`)
      if (pose.pitch || pose.roll) throw Error(`Unexpected pelvis tilt for ${label}`)
      const cos = Math.cos(pose.yaw), sin = Math.sin(pose.yaw)
      for (const [j, hoof] of pose.hooves.entries()) {
        if (!(Math.hypot(hoof.x - 9, hoof.z - 3) + .09 * scale <= 4.8)) throw Error(`Hoof outside meadow for ${label}, leg ${j}`)
        for (const side of [-1, 1]) {
          const tip = toeHeight(hoof, scale, side)
          if (!(tip.y + tolerance >= ground(tip.x, tip.z) && ground(tip.x, tip.z) > .05)) {
            throw Error(`Unsupported or penetrating toe for ${label}, leg ${j}`)
          }
        }
        const [hx, hz] = sockets[j]
        const hipX = pose.x + scale * (hx * cos + hz * sin)
        const hipZ = pose.z + scale * (hz * cos - hx * sin)
        const hipY = pose.y + pose.bodyLift + .822 * scale
        const ankle = .054 * scale
        const reach = Math.hypot(hipX - hoof.x - ankle * hoof.nx,
          hipY - hoof.y - ankle * hoof.ny, hipZ - hoof.z - ankle * hoof.nz) / scale
        const fore = j < 2, upper = fore ? .390 : .412, lower = fore ? .407 : .416
        const flex = (fore ? 55 : 70) * Math.PI / 180
        const min = Math.sqrt(upper ** 2 + lower ** 2 + 2 * upper * lower * Math.cos(flex))
        if (!(reach >= min - tolerance && reach <= upper + lower - .004 + tolerance)) {
          throw Error(`Unreachable hoof for ${label}, leg ${j}: ${reach}`)
        }
        const prior = old.hooves[j]
        if (frame && hoof.stance && prior.stance) {
          if (hoof.x !== prior.x || hoof.y !== prior.y || hoof.z !== prior.z || hoof.yaw !== prior.yaw ||
            hoof.nx !== prior.nx || hoof.ny !== prior.ny || hoof.nz !== prior.nz) {
            throw Error(`Planted toe moved for ${label}, leg ${j}`)
          }
          if (Math.abs(Math.sin(pose.yaw - old.yaw)) > .005) plantedInTurn[i] = true
        }
      }
      if (frame % 239 === 0) {
        expect(late.sample(kind, seconds, snapshot), label).toBe(true)
        expect(snapshot, label).toEqual(pose)
      }
    }
    for (let i = 0; i < family.length - 1; i++) {
      for (let j = i + 1; j < family.length; j++) {
        if (!(Math.hypot(current[i].x - current[j].x, current[i].z - current[j].z) > radii[i] + radii[j])) {
          throw Error(`Deer clearance lost for ${family[i]} and ${family[j]}, seed ${seed}, frame ${frame}`)
        }
      }
    }
    const next = previous
    previous = current
    current = next
  }
  for (const [i, kind] of family.entries()) {
    expect(traveled[i], `${kind} displacement`).toBeGreaterThan(1)
    expect(feeding[i], `${kind} feeding rest`).toBe(true)
    expect(plantedInTurn[i], `${kind} planted toe through turn`).toBe(true)
  }
})

it('keeps visible dry parks when a static obstacle blocks the travel corridor', () => {
  const motion = createSierraDeerMotion({ seed: 1, ground: () => 2.45, isClear: (x, _, radius) => x + radius < 8.7 })
  const a = createSierraDeerPose(), b = createSierraDeerPose()
  for (const kind of family) {
    expect(motion.sample(kind, 7, a), kind).toBe(true)
    expect(motion.sample(kind, 19, b), kind).toBe(true)
    expect([b.x, b.y, b.z, b.yaw]).toEqual([a.x, a.y, a.z, a.yaw])
    expect([a.speed, b.speed]).toEqual([0, 0])
    expect(b.hooves).toEqual(a.hooves)
    expect(b.hooves.every(hoof => hoof.stance === 1)).toBe(true)
  }
})
