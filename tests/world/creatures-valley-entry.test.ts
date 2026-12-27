import * as THREE from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import type { Game, System } from '../../src/core/Game'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sierraWorld } from './sierraWorlds'

function valley() {
  const { ground, frame, world } = sierraWorld(373048,1)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.set(frame.lake.centre.x,3,frame.lake.centre.z)
  const systems = new Set<System>()
  const game = {scene,camera,isPaused:false,worldInView:false,
    add:(s:System)=>systems.add(s),remove:(s:System)=>systems.delete(s)}
  const animals = createAlpineFauna(game as unknown as Game,ground,()=>0,true,world.clear,frame)
  const warm = [...systems].find(s=>s.warmCpuDuringBatch)!
  return {animals,scene,systems,game,warm}
}

it('can find the river and bank residents before their coats and shields are ready',async()=>{
  const {animals,scene,warm} = valley()
  try {
    const ids:string[] = []
    forEachWildlife((_x,_y,_z,_r,_b,id)=>{ if (id) ids.push(id) })
    expect(ids).toContain('alpine-river-otter')
    expect(ids).toContain('sierra-small:2')
    expect(ids).toContain('sierra-beaver-swim')
    const shaders = [...warm.precompileMeshes!()].filter((m):m is THREE.SkinnedMesh=>m instanceof THREE.SkinnedMesh)
    expect(shaders.length).toBeGreaterThan(0)
    expect(scene.getObjectByName('River otter, near coat')).toBeUndefined()
    await warm.warmCpuDuringBatch!(async()=>{})
    for (const name of ['River otter','Young river otter','Beaver on the bank','Swimming beaver']) {
      expect(scene.getObjectByName(name)?.userData.shieldBounds).toBeDefined()
      const skin = scene.getObjectByName(name+', near coat') as THREE.SkinnedMesh
      expect(shaders.some(m=>m.material===skin.material && m.skeleton.bones.length===skin.skeleton.bones.length)).toBe(true)
    }
  } finally { animals.dispose() }
})

it('finishes missed entry work in play and drops unfinished coats on departure',async()=>{
  const a = valley()
  try {
    a.game.worldInView = true
    a.animals.update(1)
    await vi.waitFor(()=>expect(a.scene.getObjectByName('River otter')?.userData.shieldBounds).toBeDefined())
    a.animals.update(2)
    expect(a.scene.getObjectByName('Swimming beaver, near coat')).toBeInstanceOf(THREE.SkinnedMesh)
  } finally { a.animals.dispose() }
  const b = valley()
  b.animals.dispose()
  await b.warm.warmCpuDuringBatch!(async()=>{})
  expect(b.systems.size).toBe(0)
  expect(b.scene.getObjectByName('Sierra wildlife')).toBeUndefined()
})
