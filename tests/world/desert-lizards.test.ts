import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { matchbook, play, scatter, schedule, toss, winner } from '../../src/world/creatures/drylandFauna/lizards/games'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { newPose, stand, visit, watch } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const games=schedule(5)
const site={x:0,y:1,z:0,dx:1,dz:0,seed:5,shore:true}

describe('Desert lizards',()=>{
  it('plans both habitats and never constructs lizard materials on other planets',()=>{
    const settings=settingsForRecipe(PLANETS.find(p=>p.id==='desert')!)
    const data=sharedTerrain(856324,settings), sampler=new HeightSampler(data)
    const ctx={data,sampler,...faunaGround(sampler,0),liquidHeightAt:()=>0}
    const sites=[...territories(ctx)]
    expect(sites.map(s=>s.shore)).toEqual([true,false])
    expect([...territories(ctx)]).toEqual(sites)
    for (const look of [2,4,6]) {
      const other={...data,settings:{...settings,look}}
      expect(LIZARDS.matches(other)).toBe(false)
      expect([...territories({...ctx,data:other})]).toEqual([])
    }
    const before=wildlifeSourceCount(), scene=new T.Scene(), camera=new T.PerspectiveCamera()
    camera.position.set(sites[0].x,sites[0].y+1,sites[0].z)
    const h=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      expect(wildlifeSourceCount()).toBeGreaterThan(before)
      scene.updateMatrixWorld(true)
      const top=scene.getObjectByName('Desert Lizards')!
      console.info('Triangles per lizard',top.userData.fauna.batch.triangles.map((n:number)=>n/8))
      top.traverse(o=>{
        expect(o.matrixWorld.elements.every(Number.isFinite)).toBe(true)
        if (o instanceof T.SkinnedMesh) expect(o.geometry.attributes.position.array.every(Number.isFinite)).toBe(true)
      })
    } finally { h.dispose() }
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.children).toHaveLength(0)
  })

  it('peeks at a parked car, steps closer, then makes way for fast traffic',()=>{
    const car={id:1,x:7,y:1,z:0,vx:0}, m=play(games,61).moves[0], u=m.u
    const calm=visit(site,[car],1024)
    expect(calm.rush).toBe(false)
    watch(m,calm,1,1)
    expect(m.tilt).not.toBe(0)
    expect(m.u).toBeGreaterThan(u)
    expect(visit(site,[{...car,vx:-18}],1024).rush).toBe(true)
    scatter(m,0,.8,1)
    expect(m.speed).toBeGreaterThan(4)
  })

  it('rears up over a pool, working alternate feet at the waterline, then lands',()=>{
    const p=newPose(), strikes:number[]=[]
    let dry=false,wet=false
    for (let i=0;i<=145;i++) {
      const t=1+i/60, move=play(games,t).moves[games.seed%4]
      stand(p,site,move,t,x=>x>7 ? -1 : 1,()=>.25,(_,y,__,side)=>{
        expect(y).toBe(.25)
        strikes.push(side)
      })
      expect(Object.values(p).every(n=>typeof n!=='number'||Number.isFinite(n))).toBe(true)
      if (p.wet) {
        expect(p.pitch).toBeGreaterThan(Math.PI/4)
        expect(p.y).toBe(.25)
        wet=true
      } else if (wet) dry=true
    }
    expect(dry).toBe(true)
    expect(strikes.length).toBeGreaterThan(2)
    expect(strikes.every((s,i)=>!i || s!==strikes[i-1])).toBe(true)
  })

  it('huddles and laughs after a chase and hands the pebble to a different runner',()=>{
    const chase=play(games,2), huddle=play(games,4)
    expect(chase.moves.every(m=>m.speed>0)).toBe(true)
    expect(huddle.joy && huddle.sound>0).toBe(true)
    expect(huddle.moves.every(m=>Math.hypot(m.u,m.v)<1)).toBe(true)
    expect(play(games,8).runner).not.toBe(chase.runner)
    expect(play(games,2)).toEqual(chase)
  })

  it('scatters the rack on impact and resets it before the next bowl',()=>{
    const rack=play(games,19).pins.slice(1), scattered=play(games,20.6).pins.slice(1)
    expect(scattered.some((p,i)=>p.hit>=0 && p.v!==rack[i].v)).toBe(true)
    expect(play(games,23).pins.slice(1)).toEqual(rack)
  })

  it('lobs both directions, clearing the board before dropping through the hole',()=>{
    for (const side of [-1,1]) {
      const start=toss(0,side), top=toss(.525,side), end=toss(1.25,side)
      expect(start.u*end.u).toBeLessThan(0)
      expect(top.height).toBeGreaterThan(Math.max(start.height,end.height))
      expect(end.height).toBeLessThan(toss(1.05,side).height)
    }
  })

  it('alternates legal moves until the first winning line or a filled board',()=>{
    expect(winner([1,0,0,0,1,0,0,0,1])).toBe(1)
    expect(winner([0,2,0,0,2,0,0,2,0])).toBe(2)
    for (let seed=0;seed<32;seed++) {
      const {turns,result}=matchbook(seed*173)
      const board=Array(9).fill(0)
      turns.forEach((cell,i)=>{
        expect(winner(board)).toBe(0)
        expect(board[cell]).toBe(0)
        board[cell]=1+i%2
      })
      expect(winner(board)).toBe(result)
      if (!result) expect(turns).toHaveLength(9)
    }
  })
})
