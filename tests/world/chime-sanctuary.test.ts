import { describe, expect, it } from 'vitest'
import { Mesh, Scene, Vector3 } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { initPhysics, createWorld } from '../../src/core/physics'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { Choir } from '../../src/world/chime/choir'
import { ASH_REACH, figureFor, plateTuning } from '../../src/world/chime/figure'
import { chimeSites, chimeObstacles, singerPlace, TABLE_HEIGHT } from '../../src/world/chime/sites'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { chimeCue } from '../../src/world/creatures/obsidianFauna/chimeEncounter'

const settings = (id: string) => settingsForRecipe(PLANETS.find(p => p.id === id)!)

describe('Chime sanctuary', () => {
  it('never builds a sanctuary or a tribe on Alpine or Glacial', () => {
    for (const id of ['alpine','ice']) {
      const data = generateTerrain(1, settings(id))
      expect(chimeSites(data)).toHaveLength(0)
      expect(singerPlace(data)).toBeUndefined()
    }
  })

  it.each([1,4])('supports every level ash bed and leaves an open drive through the forks on Fire %i', async seed => {
    await initPhysics()
    const data = generateTerrain(seed, settings('volcanic'))
    const sampler = new HeightSampler(data), scene = new Scene(), world = createWorld(9.81)
    const plates = new ChimePlates({scene, world} as Game, {data})
    try {
      const sites = chimeSites(data), site = sites.find(s => s.sanctuary)!
      expect(sites.filter(s => s.sanctuary)).toHaveLength(1)
      const { choir, stones } = site.sanctuary!
      expect(choir.length).toBeGreaterThanOrEqual(4)
      expect(choir.length).toBeLessThanOrEqual(7)
      expect(new Set(choir.map(s => s.age))).toEqual(new Set(['child','adult','elder']))
      const obstacles = chimeObstacles(data,'steer')
      expect(obstacles.length).toBe(sites.flatMap(s => s.plates).length + stones.length)
      const collisions = [] as {x:number; y:number; z:number; radius:number}[]
      world.forEachCollider(c => collisions.push({...c.translation(),radius:c.radius()}))
      for (const p of obstacles) expect(collisions.some(c => Math.hypot(p.x-c.x,p.z-c.z) < .001 && Math.abs(p.radius-c.radius) < .001)).toBe(true)
      for (let v = 5; v <= 17; v++) {
        const x = site.x+Math.sin(site.yaw)*v, z = site.z+Math.cos(site.yaw)*v
        for (const p of obstacles) expect(Math.hypot(x-p.x,z-p.z)-p.radius).toBeGreaterThan(2)
      }
      scene.updateMatrixWorld(true)
      const groups = scene.getObjectByName('chime-plates')!.children.filter(g => g.getObjectByName('chime-plate'))
      const drums = sites.flatMap(s => s.plates)
      expect(groups).toHaveLength(drums.length)
      for (const [i,group] of groups.entries()) {
        const grain = group.getObjectByName('chime-ash-grains')!
        expect(new Vector3(0,1,0).transformDirection(grain.matrixWorld).y).toBeGreaterThanOrEqual(.9999)
        for (const name of ['chime-plate','chime-plate-far']) {
          const mesh = group.getObjectByName(name) as Mesh
          const {position,uv} = mesh.geometry.attributes
          let face = 0, foot = 0
          for (let j = 0; j < position.count; j++) {
            const p = new Vector3().fromBufferAttribute(position,j).applyMatrix4(mesh.matrixWorld)
            if (Math.hypot(uv.getX(j),uv.getY(j)) <= ASH_REACH + 1e-6) {
              face++
              if (Math.abs(p.y - drums[i].y - TABLE_HEIGHT) > .00001) throw Error('Tilted ash bed')
            }
            if (position.getY(j) < 0) {
              foot++
              if (p.y >= sampler.heightAt(p.x,p.z)) throw Error('Unsupported plinth')
            }
          }
          expect(face).toBeGreaterThan(3)
          expect(foot).toBeGreaterThan(3)
        }
      }

      const song = new Choir(site,data.size,seed,singerPlace(data)!.site)
      const writing = (time:number) => figureFor(plateTuning(seed),song.writing(time).notes.map(hz => ({ hz, gain: 1 })))
      expect(writing(1).key).not.toBe(writing(5).key)
      expect(writing(13).count).toBeGreaterThan(1)
      expect(new Set(song.chord.map((_,i) => song.seatFor(i,12))).size).toBe(3)
      const before = writing(13).key
      song.horn(12,{...site,x:site.x+100},392)
      expect(writing(14).key).toBe(before)
      song.horn(12,site,392)
      const answer = song.perform(14,[],chimeCue(10.58,14,3))
      expect(answer?.gain).toBeGreaterThan(0)
      expect(writing(14).key).not.toBe(before)
      expect(writing(14).data.every(Number.isFinite)).toBe(true)
      const car = {...site,id:7,vx:0,vz:0}
      song.perform(23,[car])
      expect(song.perform(25,[car])?.plate).toBe(3)
      expect(writing(27).count).toBeGreaterThan(1)
    } finally {
      plates.dispose()
      expect(world.colliders.len()).toBe(0)
      world.free()
    }
  })
})
