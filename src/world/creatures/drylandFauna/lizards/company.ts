import { personalityFor } from '../../../../bots/mind/personality'
import { hash2 } from '../../../terrain/noise'

/** A resident keeps its coat and strongest tastes. The other traits belong
 * to this particular animal, even across the two oases in the same world. */
const coats = [
  { name:'honey', size:.86, back:0xa16c23, stripe:0xffbc39, collar:0x21bbb4 },
  { name:'jade', size:.96, back:0x427869, stripe:0x78daba, collar:0xff9921 },
  { name:'rust', size:1.13, back:0xb5401d, stripe:0xf8aa59, collar:0x1ecbd0 },
  { name:'indigo', size:1.04, back:0x233d86, stripe:0x779cff, collar:0xffb236 },
]

const draw = (seed:number,occasion:number,salt:number) => hash2(occasion,salt,seed)/4294967296

export function residents(seed:number,shore=true) {
  return coats.map((coat,id)=>{
    const p=personalityFor('basilisk:'+seed+':'+id)
    const curiosity=id===0 ? .82+.18*p.curiosity : .8*p.curiosity
    const boldness=id===2 ? .78+.22*p.boldness : .78*p.boldness
    const water=id===1 ? .81+.19*p.mischief : .64*draw(seed,id,16)+.12*boldness
    const creativity=id===3 ? .8+.2*p.mischief : .46*p.mischief+.28*p.curiosity
    const social=id===3 ? .68+.32*p.sociability : p.sociability
    const rock=(hash2(seed,42,1389)+id)%4
    // Across the dune the same four families have warmer stripes.
    const paint=shore ? coat : {...coat,stripe:[0xffd675,0x48bcb4,0xf57b49,0x7883ea][id]}
    return { id,coat:paint,curiosity,boldness,water,creativity,social,patience:p.patience,rock,
      friend:(id+1+hash2(seed,id,91)%3)%4 }
  })
}
export type Resident = ReturnType<typeof residents>[number]

// Either experienced rider can lead a trip. Both are large enough to
// follow on a phone even on the walk before they pick up a leaf.
export const surfGuide=(a:Resident)=>a.coat.name==='rust' || a.coat.name==='indigo'

function affinity(a:Resident,b:Resident) {
  return .3*Number(a.friend===b.id)+.2*Number(b.friend===a.id)+.34*b.social
}

export type Activity='run'|'bowling'|'toss'|'grid'|'visit'|'surf'
/** Take turns inviting, with a fresh bid from each possible companion.
 * The clock names a decision, not the animals who win it. */
export function outing(pack:Resident[],seed:number,occasion:number,activity:Activity,shore:boolean) {
  function initiative(a:Resident) {
    switch(activity) {
      case 'surf': return .38*a.boldness+.26*a.creativity+.22*a.curiosity+.14*a.social
      case 'visit': return a.curiosity+.17*a.social
      case 'run': return .41*a.boldness+(shore ? .57*a.water : .42*a.curiosity)
      case 'grid': return .55*a.creativity+.36*a.patience
      case 'bowling': return .66*a.boldness
      case 'toss': return .52*a.social+.28*a.creativity
    }
  }
  const invite=activity==='visit'
  const scores=pack.map(a=>initiative(a)+(invite ? .19 : .88)*draw(seed,occasion,a.id))
  const first=pack[scores.indexOf(Math.max(...scores))]
  const bids=pack.map(a=>affinity(first,a)+.44*initiative(a)+draw(seed,occasion,10+a.id))
  const others=pack.filter(a=>a!==first).sort((a,b)=>bids[b.id]-bids[a.id])
  const members=[first.id,others[0].id]
  if (activity==='surf') {
    // Everyone joins in once in three rounds. On a trip for two,
    // a beginner invites the keenest guide to go with them.
    if ((occasion+seed)%3===0) members.push(others[1].id,others[2].id)
    else if (bids[others[1].id]>.98) members.push(others[1].id)
    else if (!members.some(id=>surfGuide(pack[id]))) members[1]=others.find(surfGuide)!.id
  }
  if ((invite || activity==='run') && bids[others[1].id]>.98) members.push(others[1].id)
  return members
}

/** A shelf has room for two. Reserve the seats together so the last
 * lizard to choose never ends up underneath its friend. */
export function sunning(pack:Resident[],seed:number,occasion:number) {
  const seats=pack.map(a=>({rock:a.rock,offset:0,mate:-1}))
  const order=pack.map(a=>a.id)
  const preference=order.map(i=>draw(seed,occasion,20+i))
  order.sort((a,b)=>preference[a]-preference[b])
  const free=new Set(order)
  for (const i of order) {
    if (!free.delete(i)) continue
    const a=pack[i]
    const want=(b:Resident)=>affinity(a,b)+.28*a.social+draw(seed,occasion,30+i*4+b.id)
    const friends=pack.filter(b=>free.has(b.id)).sort((b,c)=>want(c)-want(b))
    const b=friends[0]
    if (!b || want(b)<.77) continue
    free.delete(b.id)
    const rock=draw(seed,occasion,50+i)<.5+.34*(a.patience-b.patience) ? a.rock : b.rock
    seats[i]={rock,offset:-.51,mate:b.id}
    seats[b.id]={rock,offset:.51,mate:i}
  }
  return seats
}
