import { expect, it } from 'vitest'
import { isBelly, scores, roles } from '../../src/audio/geckoJam'
import { company, fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { danceTime, reception, secondsPerBeat, soloAt, stride, visit } from '../../src/world/terrain/mireFlora/geckoDance'

const flat = { x:0,y:0,z:0,kind:'reef' as const,ground:()=>0 }
const cushions = [{x:3,z:0},{x:0,z:3},{x:-3,z:0},{x:0,z:-3}]
const party = company(flat,17,0,cushions)
const clock = (beat: number) => danceTime(beat*secondsPerBeat,-Infinity,0)

it('keeps friends and the little passenger in the same performance on both screens',()=>{
  const shared = party.filter(f=>f.id<fanCount(true))
  expect(shared.length).toBe(fanCount(true))
  for (const f of shared) {
    expect(f.friends.some(id=>shared.some(p=>p.id===id && p.friends.includes(f.id)))).toBe(true)
    expect(roles[f.favourite]).toBeDefined()
  }
  const [adult,young] = shared
  const ride = visit(young,adult,clock(18))
  expect(Math.hypot(ride.x-adult.x,ride.z-adult.z)).toBeLessThan(adult.size*.3)
  expect(ride.ride).toBeGreaterThan(0)
  expect(young.size).toBeLessThan(adult.size)
  expect(company({...flat,canStand:()=>false},17,0,cushions)).toEqual([])
})

it('waits a beat for the crowd, and passes the solo to the singer of the actual note',()=>{
  for (const note of scores[0].notes.filter(h=>isBelly(h.role))) {
    const singer = roles.indexOf(note.role)
    expect(soloAt(note.at).i).toBe(singer)
    expect(danceTime(note.at+secondsPerBeat,0,0).follow.i).toBe(singer)
    expect(soloAt(note.at+scores[0].loop).i).toBe(singer)
  }
  const horn = secondsPerBeat*.4
  expect(danceTime(.8*secondsPerBeat,horn,0).cheer).toBe(0)
  expect(danceTime(1.5*secondsPerBeat,horn,0).cheer).toBeGreaterThan(0)
})

it('keeps a diagonal planted during the advance and returns all four pads to their marks',()=>{
  for (const t of [0,1]) for (const pair of [-1,1]) expect(stride(t,pair).delta).toBe(0)
  for (let n=1;n<100;n++) {
    const t = n/100
    const [a,b] = [-1,1].map(side=>stride(t,side))
    expect(a.lift*b.lift).toBe(0)
    const planted = a.lift===0 ? a : b
    expect(t+planted.delta).toBeCloseTo(t<=.5 ? 0 : 1)
  }
})

it('lets a newcomer settle before dancing and a friend pick up a sway two beats later',()=>{
  const [first,friend] = party
  const moments = Array.from({length:128},(_,i)=>reception(first,44+i))
  const order = (['outside','look','greet','tap','bob','dance'] as const).map(k=>moments.findIndex(a=>a[k]>0))
  expect(order[0]).toBeGreaterThanOrEqual(0)
  for (let i=1;i<order.length;i++) expect(order[i]).toBeGreaterThan(order[i-1])
  for (let t=0;t<32;t++) expect(reception(first,t).copy).toBe(reception(friend,t+2).copy)
})

it('keeps both partners on their hind legs together and puts the rider down before a duet',()=>{
  const [adult,young] = party
  let duet = false
  for (let t=0;t<128;t+=.25) {
    const here=clock(t)
    const a=visit(adult,young,here), b=visit(young,adult,here)
    expect(a.up).toBe(b.up)
    if (b.ride===1 || b.greet>0) expect(a.up).toBe(0)
    if (a.up===1) duet=true
  }
  expect(duet).toBe(true)
})
