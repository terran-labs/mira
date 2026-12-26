import { CREATURE_SOUND_CLATTER, CREATURE_SOUND_GIGGLE } from '../../../creatureSounds'
import { randomStream } from '../../worldFauna/sculpt'
import { angleDiff, clamp, ease, lap, track, TAU, type Move } from './motion'

export const period=64
const lines=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]]
export function winner(board:readonly number[]) {
  for (const [a,b,c] of lines) if (board[a] && board[a]===board[b] && board[b]===board[c]) return board[a]
  return 0
}

/** Prefer a win, then block a rival's pair, then pick among open squares. */
export function matchbook(seed:number) {
  const random=randomStream(seed), board=Array<number>(9).fill(0), turns:number[]=[]
  while (turns.length<9 && !winner(board)) {
    const next=1+turns.length%2
    const open=board.map((_,i)=>i).filter(i=>!board[i])
    function completes(i:number,player:number) {
      board[i]=player
      const win=winner(board)
      board[i]=0
      return !!win
    }
    const cell=open.find(i=>completes(i,next)) ?? open.find(i=>completes(i,3-next)) ?? open[Math.floor(random()*open.length)]
    board[cell]=next
    turns.push(cell)
  }
  return { turns, result:winner(board) }
}

export function square(i:number) { return { u:(i%3-1)*.4,v:(Math.floor(i/3)-1)*.4 } }
export function toss(t:number,side:number) {
  const f=clamp(t/1.05)
  return { f, u:side*(1.99-3.47*f), v:2, height:.12+.14*f+4*1.3*f*(1-f)-.2*ease((t-1.05)*7) }
}

// Integrate the six pins and the ball once at fixed steps. Each impulse
// passes through the rack in order of contact. Sample the same roll on
// every client, even after a pause or a late join.
function roll() {
  const bodies=[{u:-1.55,v:-2.025,du:3.3,dv:0,r:.125,m:4,hit:-1}]
  for (let row=0;row<3;row++) for (let j=0;j<=row;j++)
    bodies.push({u:.91+row*.19,v:-2+.219*(j-row*.5),du:0,dv:0,r:.091,m:1,hit:-1})
  const frames=[]
  const dt=1/120
  for (let frame=0;frame<=240;frame++) {
    const t=frame*dt
    for (const b of bodies) {
      b.u+=b.du*dt; b.v+=b.dv*dt
      b.du*=b.hit<0 ? 1 : .976; b.dv*=.976
    }
    for (let i=0;i<bodies.length;i++) for (let j=i+1;j<bodies.length;j++) {
      const a=bodies[i], b=bodies[j], x=b.u-a.u,z=b.v-a.v
      const d=Math.hypot(x,z)
      if (d>=a.r+b.r || !d) continue
      const speed=((a.du-b.du)*x+(a.dv-b.dv)*z)/d
      if (speed<=0) continue
      const impulse=1.73*speed/(1/a.m+1/b.m)
      a.du-=x/d*impulse/a.m; a.dv-=z/d*impulse/a.m
      b.du+=x/d*impulse/b.m; b.dv+=z/d*impulse/b.m
      if (a.hit<0) a.hit=t
      if (b.hit<0) b.hit=t
    }
    frames.push(bodies.map(b=>({ ...b })))
  }
  return frames
}

export function schedule(seed:number) {
  return { seed, books:Array.from({length:8},(_,i)=>matchbook(seed+i*177)), roll:roll() }
}

function sit(u:number,v:number,heading:number):Move {
  return { u,v,heading,speed:0,hop:0,joy:0,tilt:0,nod:0,look:0 }
}
function ring(i:number,r=.63) {
  const a=i*TAU/4+.44
  return sit(Math.cos(a)*r,Math.sin(a)*r,a+Math.PI)
}

function blend(m:Move,from:Move,f:number) {
  if (f>=1) return
  const k=ease(f)
  m.u=from.u+(m.u-from.u)*k
  m.v=from.v+(m.v-from.v)*k
  m.heading=from.heading+angleDiff(m.heading-from.heading)*k
  m.speed=Math.max(m.speed*k,5*Math.sin(Math.PI*k))
}

function race(m:Move,dist:number,speed:number,side:number) {
  const a=track(dist), b=track(dist+.08)
  m.heading=Math.atan2(b.v-a.v,b.u-a.u)
  m.u=a.u-Math.sin(m.heading)*side
  m.v=a.v+Math.cos(m.heading)*side
  m.speed=speed
}

export function scatter(m:Move,i:number,t:number,sign:number) {
  const from={...m}, f=clamp((t-i*.028)/3.2)
  race(m,f*lap,lap/3.2,sign*(i-1.5)*.34)
  if (f<.1) blend(m,from,f*10)
  if (f>=1) {
    const resting=ring(i,1.35)
    const halt=sit(0,0,0)
    race(halt,lap,0,sign*(i-1.5)*.34)
    blend(resting,halt,(t-3.2-i*.028)/.22)
    const back=ease((t-3.51)/.39)
    Object.assign(m,from)
    blend(m,resting,back)
    m.look=(1-back)*1.09
  }
}

export function play(s:ReturnType<typeof schedule>,seconds:number) {
  const cycle=Math.floor(seconds/period), t=seconds-cycle*period
  const book=s.books[cycle&7]
  const turn=Math.floor(t/6)
  const runner=(cycle*3+Math.min(2,turn)+s.seed)%4
  const leg=t%6
  const chase=t<18 && leg>=1 && leg<3.15
  const game=t<18 ? chase ? 'chase' : 'huddle' : t<28 ? 'bowling' : t<40 ? 'toss' : t<58 ? 'grid' : 'bask'
  const bowl=(t-18)%5, flight=(t-28)%3, side=Math.floor((t-28)/3)%2 ? 1 : -1
  const rollTime=clamp((bowl-1.22)/2)*2
  const pins=s.roll[Math.round(rollTime*120)]
  const clock=(t-40)/1.62, active=Math.floor(clock), step=clock-active
  const placed=Math.min(book.turns.length,Math.max(0,active+Number(step>=.64)))
  const done=clock>=book.turns.length
  const draw=done && !book.result
  const joy=t<18 ? leg>=3.26 && leg<4.52 : t<28 ? bowl>=1.96 && bowl<3.4
    : t<40 ? flight>1.81 && flight<2.6 : t<58 && done && !draw && clock<book.turns.length+1.6
  const sound=game==='bowling' && pins[0].hit>=0 && rollTime-pins[0].hit<.18 ? CREATURE_SOUND_CLATTER
    : joy ? CREATURE_SOUND_GIGGLE : 0
  const moves=Array.from({length:4},(_,i)=>{
    const rank=(4+i-runner)%4
    const m=ring(i)
    const beat=seconds*16+i*1.4
    if (t<18) {
      if (chase) {
        const f=(leg-1)/2.15
        // The closest chaser reaches the runner. The other two keep their lanes.
        const spacing=Math.min(1,f*11), catchUp=ease((f-.84)/.16)
        race(m,lap*f-rank*(1.05-.57*catchUp)*spacing,lap/2.15,
          (rank%2 ? .24 : -.24)*spacing*(1-.66*catchUp))
        if (f<.04) blend(m,ring(i,i===runner ? .36 : .63),f*25)
      } else if (leg<1) {
        if (!rank) Object.assign(m,ring(i,.63-.27*ease(leg*2)))
        m.nod=-Math.sin(Math.PI*leg)
      } else if (leg<3.48) {
        const close=sit(0,0,Math.PI*.5)
        race(close,lap-rank*.48,0,(rank%2 ? .082 : -.082))
        blend(m,close,(leg-3.15)/.33)
      }
    } else if (game==='bowling') {
      const player=i===Math.floor((t-18)/5)
      const wind=Math.sin(Math.PI*clamp((bowl-.38)/.87))
      Object.assign(m,player ? sit(-1.93-wind*.22,-2,0) : sit(-.68+i*.54,-1.14,-1.1))
      if (player) { m.nod=wind; m.tilt=-wind*.24 }
      else m.look=-angleDiff(Math.atan2(-.86,pins[0].u-m.u)-m.heading)*.55
      if (i<2) blend(m,ring(i),Math.min(bowl,5-bowl)*1.9)
    } else if (game==='toss') {
      Object.assign(m,i<2 ? sit(i ? 2.37 : -2.37,2,i ? Math.PI : 0) : sit((i-2.5)*1.4,1.19,1.59))
      m.nod=flight<.74 && (i===0 ? -1 : 1)===side ? -Math.sin(flight*6) : Math.sin(clamp((flight-.75)/1.05)*Math.PI)
      if (i>1) m.look=side*(.8-1.6*clamp((flight-.75)/1.05))
      else if ((i ? 1 : -1)===side) {
        m.u+=side*.16*Math.sin(Math.PI*clamp(flight/.75))
        m.tilt=side*.16*Math.sin(flight*5)
      }
    } else if (game==='grid') {
      Object.assign(m,i<2 ? sit(i ? 1.14 : -1.14,0,i ? Math.PI : 0) : sit(0,i===2 ? -1.02 : 1.02,i===2 ? Math.PI/2 : -Math.PI/2))
      if (!done && active%2===i) {
        const cell=square(book.turns[active]), sign=i ? 1 : -1
        const reach=ease((step-.32)*3.4)*ease((1-step)*3.4)
        m.u+=(cell.u+sign*.35-m.u)*reach
        m.v=cell.v*reach
        m.nod=-reach
        m.tilt=.38*Math.sin(step*10)
        m.speed=reach*(1-reach)*12
      } else if (draw) m.look=Math.sin(beat)*.5
      else m.tilt=.18*Math.sin(t*5+i)
    } else {
      Object.assign(m,ring(i,1.36))
      m.nod=Math.pow(Math.max(0,Math.cos(6*t+i)),4)
      m.tilt=.25*Math.tanh(Math.sin(t*3+i)*4)
    }
    // Meet at the middle between games. Never move an animal to the
    // opposite court in a single frame.
    if (t>=18) {
      const [begin,end]=t<28 ? [18,28] : t<40 ? [28,40] : t<58 ? [40,58] : [58,64]
      blend(m,ring(i),Math.min(t-begin,end-t)*1.8)
    }
    if (joy) {
      m.joy=1
      m.hop=Math.max(0,Math.sin(beat))*(t<18 ? .024 : .123)
      m.nod=.53+.46*Math.cos(beat)
    }
    return m
  })
  return { game,t,moves,runner,leg,pins,bowl,flight,side,book,placed,joy,sound }
}
export type Match=ReturnType<typeof play>
