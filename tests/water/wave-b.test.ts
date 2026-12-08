import { expect, it } from 'vitest'
import { Color, PerspectiveCamera, Scene, Vector2, Vector4 } from 'three/webgpu'
import { reactiveFauna, surfacingDrops, thermalVents } from '../../shared/previewParams'
import { Waterline, waterLensDrops } from '../../src/world/water/waterline'
import { fishSeparation } from '../../src/world/water/fishLamp'
import { BubbleField } from '../../src/world/water/bubbles'
import { placeThermalVents, ventLift } from '../../src/world/terrain/thermalVents'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wrapDelta } from '../../shared/wrap'
import type { TerrainData } from '../../src/world/terrain/generate'

it('enables the water previews by default', () => {
  for (const param of [reactiveFauna, thermalVents]) {

    expect(param.def.default).toBe(1)
  }
})

it('leaves the camera lens free of water drops by default, in production and in the beta (issue 457)', () => {
  // The owner turned them off: neither kind of drop is on unless a player asks, on either channel.
  for (const param of [surfacingDrops, waterLensDrops]) {
    expect(param.def.default, param.def.id).toBe(0)
    expect(param.def.betaDefault, param.def.id).toBeUndefined()
  }
})

it('keeps the lens dry until a water breach and clears it on reentry', () => {
  const wl = new Waterline(new Scene()), camera = new PerspectiveCamera(), tint = new Color()
  const prev = [surfacingDrops.value, waterLensDrops.value]
  const frame = (y:number, kind:'water'|'lava'|null, dt=0.016) => {
    camera.position.y = y
    wl.update(camera, kind ? 0 : -Infinity, kind, tint, dt, 0)
    return wl.mesh.visible
  }
  try {
    surfacingDrops.value = 1
    waterLensDrops.value = 0
    expect(frame(8,null)).toBe(false)
    frame(-8,'lava')
    expect(frame(8,null)).toBe(false)
    frame(-8,'water')
    expect(frame(8,null)).toBe(true)
    expect(frame(-8,'water')).toBe(false)
    expect(frame(8,'water')).toBe(true)
    expect(frame(8,'water',3)).toBe(false)
  } finally {
    ;[surfacingDrops.value, waterLensDrops.value] = prev
    wl.dispose()
  }
})

it('places the same submerged chimneys clear of reserved sites and each other', () => {
  const data = {seed:42, size:240, resolution:3, cell:120, heights:new Float32Array(9).fill(-18)} as TerrainData
  const bed = new HeightSampler(data)
  const place = () => {
    const occupancy = new SceneryOccupancy(data.size)
    occupancy.register({x:0,z:0,radius:30,clearance:2,category:'pad'})
    return placeThermalVents(data,bed,0,occupancy)
  }
  const sites = place()
  expect(sites).toEqual(place())
  expect(sites.length).toBeGreaterThan(0)
  for (const [i,s] of sites.entries()) {
    expect(s.y+s.height).toBeLessThan(0)
    expect(Math.hypot(s.x,s.z)).toBeGreaterThan(33)
    for (const b of sites.slice(0,i)) expect(Math.hypot(wrapDelta(s.x,b.x,240),wrapDelta(s.z,b.z,240))).toBeGreaterThan(6)
  }
  expect(ventLift(0,0,3,10)).toBeGreaterThan(0)
  for (const [dx,y,depth] of [[4,4,5],[0,-1,8],[0,20,2],[0,2,-1]]) expect(ventLift(dx,0,y,depth)).toBe(0)
})

it('keeps trail and vent bubbles bounded and below the surface', () => {
  const field = new BubbleField()
  const water = {heightAt:()=>-20, liquidHeightAt:()=>0, liquidKindAt:()=> 'water' as const}
  for(let step=0;step<300;step++) {
    field.emit(0,-8,0,2,1,water,12)
    field.emit(0,-10,0,2,1,water,12,true)
    field.step(0.05,{x:0,y:-8,z:0},water,12)
    expect(field.particles.length).toBeLessThanOrEqual(12)
    for (const p of field.particles) {
      expect(Number.isFinite(p.x+p.y+p.z+p.radius)).toBe(true)
      expect(p.y+p.radius).toBeLessThan(0)
    }
  }
})

it('parts fish out of a moving hull and an active headlight beam on either side', () => {
  const out = new Vector2(), lamp = new Vector4(0,0,-1,0)
  for (const side of [-1,1]) {
    lamp.w = 0
    fishSeparation(side,0,0,8,lamp,out)
    expect(side*out.x).toBeGreaterThan(0)
    fishSeparation(side,0,-10,0,lamp,out)
    expect(out.length()).toBe(0)
    lamp.w = 1
    fishSeparation(side,0,-10,0,lamp,out)
    expect(side*out.x).toBeGreaterThan(0)
    fishSeparation(side,0,10,0,lamp,out)
    expect(out.length()).toBe(0)
  }
  for (let x=-22;x<=22;x+=0.5) {
    fishSeparation(x,0,0,400,lamp,out)
    expect(Number.isFinite(out.length())).toBe(true)
    expect(out.length()).toBeLessThanOrEqual(5)
  }
})
