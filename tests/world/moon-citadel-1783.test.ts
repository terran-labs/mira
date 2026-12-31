import { beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { MoonAlienBase } from '../../src/world/moonAlienBase'
import { bays } from '../../src/world/moonAlienBase/bays'
import { Flight, arrival } from '../../src/world/moonAlienBase/flight'
import type { HeightSampler } from '../../src/world/terrain/sampler'

beforeAll(initPhysics)
const empty = { x: 500, y: 0, z: 0 }
const flat = () => 0

it('clears each pad and exchanges signals when the first vessel lands', () => {
  const f = new Flight()
  f.step(0,empty,flat)
  const prev = f.visitors.map(v => v.position.clone())
  const low = bays.map(() => Infinity), high = bays.map(() => 0)
  const calls = bays.map(() => -1), replies = bays.map(() => -1)
  let speed = 0
  for (let tick = 1; tick <= 60*60; tick++) {
    f.step(1/60,empty,flat)
    f.visitors.forEach((v,i) => {
      const bay = bays[i]
      speed = Math.max(speed, v.position.distanceTo(prev[i])*60)
      prev[i].copy(v.position)
      const gap = v.position.y-bay.y
      if (gap < 8) {
        const miss = Math.hypot(v.position.x-bay.r*Math.cos(bay.angle),v.position.z-bay.r*Math.sin(bay.angle))
        if (miss > 1) throw Error('Missed berth by ' + miss)
      }
      low[i] = Math.min(low[i],gap)
      high[i] = Math.max(high[i],gap)
      if (v.beacon > .5 && calls[i]<0) calls[i] = f.time
      if (v.reply > .5 && replies[i]<0) replies[i] = f.time
    })
  }
  expect(speed).toBeLessThan(30)
  for (const [i, min] of low.entries()) {
    expect(min).toBeGreaterThan(5)
    expect(min).toBeLessThan(7)
    expect(high[i]).toBeGreaterThan(60)
    expect(calls[i]).toBeGreaterThan(0)
  }
  expect(calls[0]).toBeLessThan(arrival)
  expect(replies[0]).toBeGreaterThan(calls[0])
  // The other docked ship answers first, the departing one echoes last.
  expect(replies[0]).toBeLessThan(replies[1])
  expect(replies[1]).toBeLessThan(replies[2])
})

it('greets a driver once on arrival and answers a later horn across the formation', () => {
  const f = new Flight(), driver = { x: 0, y: 1, z: 0 }
  f.step(0,empty,flat)
  expect(f.step(.1,driver,flat)).toBe(true)
  expect(f.step(.85,driver,flat)).toBe(false)
  expect(f.visitors[0].reply).toBeGreaterThan(f.visitors[2].reply)
  f.step(4,driver,flat)
  f.honk(240)
  expect(f.step(.01,driver,flat)).toBe(true)
  f.step(1.97,driver,flat)
  expect(f.visitors[2].reply).toBeGreaterThan(.9)
  expect(f.visitors[0].reply).toBe(0)
})

it('keeps solid docks and terraces at both distances without rebuilding geometry', () => {
  const world = createWorld(0), eye = new T.PerspectiveCamera(80)
  const ground = { heightAt: flat, data: { size: 4096 } } as unknown as HeightSampler
  const base = new MoonAlienBase(new T.Scene(), world, ground, eye, { x: 0, y: 0, z: 0 })
  try {
    world.step()
    const meshes = base.precompileMeshes(), geometry = meshes.map(m => m.geometry)
    const jewels = meshes.filter(m => m.name.includes('constellation'))
    expect(jewels.length).toBeGreaterThan(1)
    for (const m of jewels) expect(m.material).toMatchObject({ transparent: true, depthWrite: false })
    const triangles = () => meshes.reduce((n,m) => n+(m.visible ? m.geometry.index!.count/3 : 0),0)
    const near = triangles()
    for (const distance of [1200,20]) {
      eye.position.z = distance
      for (let i = 0; i < 12; i++) base.update(.3)
      expect(meshes.every((m,i) => m.geometry === geometry[i])).toBe(true)
      if (distance === 1200) expect(triangles()).toBeLessThan(near)
      else expect(triangles()).toBe(near)
      const surface = (angle: number, r: number, y: number) => {
        const ray = new RAPIER.Ray({ x: Math.cos(angle)*r, y, z: Math.sin(angle)*r },{ x:0, y:-1, z:0 })
        return y - world.castRay(ray,9,true)!.timeOfImpact
      }
      for (const b of bays) expect(surface(b.angle,b.r,b.y+3)).toBeCloseTo(b.y,3)
      for (const side of [-1,1]) expect(surface(Math.PI/2+side*.65,32,4)).toBeGreaterThan(0)
    }
  } finally {
    base.dispose()
    world.free()
  }
})
