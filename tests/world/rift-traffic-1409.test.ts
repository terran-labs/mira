import { describe, expect, it } from 'vitest'
import { Lane, traffic } from '../../src/world/riftTraffic/motion'
import { circuit } from '../../src/world/riftTraffic/tracks'
import type { WorldPerson } from '../../src/world/people'

const line=Array.from({length:201},(_,i)=>({x:i*5,z:0}))
const path=circuit(line)
const lane=new Lane({...path,town:line[0],port:line[200],townStop:path.town,portStop:path.port,rocks:[]})
const fleet=(now=0)=>traffic(lane,2048,()=>0,now)
const dt=1/60

describe('Rift traffic',()=>{
  it('keeps a convoy and two parked trucks on a common room clock',()=>{
    const sim=fleet()
    const parked=sim.trucks.filter(t=>t.parked).map(t=>t.pose)
    expect(parked).toHaveLength(2)
    expect(sim.trucks).toHaveLength(12)
    for(let i=1;i<=1800;i++)sim.tick(i*dt,dt,[])
    const late=fleet(30)
    for(const t of sim.trucks)expect(Math.abs(t.s-late.trucks[t.id].s)).toBeLessThan(.1)
    expect(sim.trucks.filter(t=>t.parked).map(t=>t.pose)).toEqual(parked)
    expect(sim.trucks[2].s-sim.trucks[0].s).toBeLessThan(sim.trucks[3].s-sim.trucks[2].s)
  })

  it('brakes before an overturned car across the seam, blinks, queues and pulls away',()=>{
    const sim=fleet()
    const car:WorldPerson={id:5,x:115-2048,z:3.6,y:.4,beam:1.2,long:3}
    let blink=false
    for(let i=1;i<=1200;i++){
      sim.tick(i*dt,dt,[car])
      blink ||= sim.trucks[2].blink
    }
    const [a,b,c]=sim.trucks
    expect(blink).toBe(true)
    expect(c.s).toBeLessThan(109)
    expect(c.s).toBeGreaterThan(98)
    expect(c.speed).toBe(0)
    expect(b.speed).toBe(0)
    expect(a.speed).toBe(0)
    expect(c.s-b.s).toBeGreaterThan(6)
    expect(b.s-a.s).toBeGreaterThan(6)
    const stop=c.s
    sim.tick(20+dt,dt,[])
    expect(c.s-stop).toBeLessThan(.01)
    for(let i=2;i<=300;i++)sim.tick(20+i*dt,dt,[])
    expect(c.s).toBeGreaterThan(115)
    expect(c.speed).toBeGreaterThan(0)
  })

  it('checks the lane through a turn and resumes after a long interruption',()=>{
    const sim=fleet(92)
    const lead=sim.trucks[2], s=lead.s
    const car={...lane.sample(s+19),id:4,y:1,radius:2.5}
    for(let i=1;i<=240;i++)sim.tick(92+i*dt,dt,[car])
    expect(lead.speed).toBe(0)
    expect(lead.s-s).toBeLessThan(14)
    const stop=lead.s
    for(let i=1;i<=180;i++)sim.tick(215+i*dt,dt,[])
    expect(lead.s-stop).toBeGreaterThan(0)
    expect(lead.s-stop).toBeLessThan(11)
  })
})
