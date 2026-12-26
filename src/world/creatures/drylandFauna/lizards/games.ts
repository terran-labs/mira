import { CREATURE_SOUND_CLATTER, CREATURE_SOUND_GIGGLE } from '../../../creatureSounds'
import { hash2 } from '../../../terrain/noise'
import { bowling } from './bowling'
import { randomStream } from '../../worldFauna/sculpt'
import { angleDiff, clamp, ease, lap, track, TAU, type Move } from './motion'

export const chaseSeconds=9.6, tagRound=14, courtStart=3*tagRound
export const period=courtStart+46
export const tossStart=courtStart+10, gridStart=tossStart+12, restStart=gridStart+18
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
export function toss(t:number,side:number,miss=0) {
  const f=clamp(t/1.05)
  const slide=ease((t-1.05)/.45)
  const drop=miss ? .139*ease((t-1.18)*5) : .18*ease((t-1.05)*7)
  return { f, u:side*(1.99-3.47*f+.27*slide*Math.abs(miss)), v:2+miss*(.21*f+.25*slide),
    height:.12+.14*f+4*1.3*f*(1-f)-drop }
}

export function schedule(seed:number) {
  return { seed, books:Array.from({length:8},(_,i)=>matchbook(seed+i*177)), roll:bowling(seed) }
}

function sit(u:number,v:number,heading:number):Move {
  return { u,v,heading,speed:0,hop:0,joy:0,tilt:0,nod:0,look:0 }
}
function ring(i:number,r=.63) {
  const a=i*TAU/4+.44
  return sit(Math.cos(a)*r,Math.sin(a)*r,a+Math.PI)
}

export function blend(m:Move,from:Move,f:number) {
  if (f>=1) return
  const k=ease(f)
  m.u=from.u+(m.u-from.u)*k
  m.v=from.v+(m.v-from.v)*k
  m.hop=from.hop+(m.hop-from.hop)*k
  m.heading=from.heading+angleDiff(m.heading-from.heading)*k
  m.speed=Math.max(m.speed*k,5*Math.sin(Math.PI*k))
}

function race(m:Move,dist:number,speed:number,side:number) {
  const a=track(dist), b=track(dist+.08)
  m.heading=Math.atan2(b.v-a.v,b.u-a.u)
  const turn=track(dist+.65)
  m.lean=clamp(Math.abs(angleDiff(Math.atan2(turn.v-b.v,turn.u-b.u)-m.heading))*2)
    *Math.sign(angleDiff(Math.atan2(turn.v-b.v,turn.u-b.u)-m.heading))*.29
  m.u=a.u-Math.sin(m.heading)*side
  m.v=a.v+Math.cos(m.heading)*side
  m.speed=speed
}

// Four laps. The second harmonic trades speed in the two hairpins
// for speed on the straights while preserving distance at the handoff.
export function pace(elapsed:number) {
  const f=elapsed*4/chaseSeconds, phase=2*TAU*f
  return {distance:lap*(f-.26*Math.sin(phase)/(2*TAU)),speed:lap*4/chaseSeconds*(1-.26*Math.cos(phase))}
}

export function play(s:ReturnType<typeof schedule>,seconds:number) {
  const cycle=Math.floor(seconds/period), t=seconds-cycle*period
  const book=s.books[cycle&7]
  const turn=Math.floor(t/tagRound)
  const runner=(cycle*3+Math.min(2,turn)+s.seed)%4
  const leg=t%tagRound
  const chase=t<courtStart && leg>=1 && leg<1+chaseSeconds
  const game=t<courtStart ? chase ? 'chase' : 'huddle' : t<tossStart ? 'bowling' : t<gridStart ? 'toss' : t<restStart ? 'grid' : 'bask'
  const bowl=(t-courtStart)%5, flight=(t-tossStart)%3, side=Math.floor((t-tossStart)/3)%2 ? 1 : -1
  const tossIndex=Math.floor((t-tossStart)/3)
  const luck=hash2(cycle,s.seed,1389)
  const miss=tossIndex===(luck&3) ? (luck&4 ? 1 : -1) : 0
  const rollTime=clamp((bowl-1.22)/2)*2
  const pins=s.roll(cycle,t>=courtStart+5,game==='bowling' ? rollTime : -1)
  const clock=(t-gridStart)/1.62, active=Math.floor(clock), step=clock-active
  const placed=Math.min(book.turns.length,Math.max(0,active+Number(step>=.64)))
  // Approach perimeter squares from outside the board. Both players
  // and the two onlookers rotate together, so no one runs through a
  // standing piece or the player opposite. Reach the centre diagonally.
  function seat(turn:number) {
    const {u,v}=square(book.turns[turn])
    if (u || v) return Math.atan2(v,u)-(turn%2)*Math.PI
    const gap=book.turns[turn+1] ?? [0,2,6,8,1,3,5,7].find(n=>!book.turns.includes(n))
    if (gap===undefined) return Math.PI/4
    const open=square(gap)
    return Math.atan2(open.v,open.u)-(turn%2)*Math.PI
  }
  const done=clock>=book.turns.length
  const draw=done && !book.result
  const joy=t<courtStart ? leg>=chaseSeconds+1.11 && leg<chaseSeconds+2.37 : t<tossStart ? pins[0].hit>=0 && bowl>=1.96 && bowl<3.4
    : t<gridStart ? !miss && flight>1.81 && flight<2.6 : t<restStart && done && !draw && clock<book.turns.length+1.6
  const sound=game==='bowling' && pins[0].hit>=0 && rollTime-pins[0].hit<.18 ? CREATURE_SOUND_CLATTER
    : joy ? CREATURE_SOUND_GIGGLE : 0
  const moves=Array.from({length:4},(_,i)=>{
    const rank=(4+i-runner)%4
    const m=ring(i)
    const beat=seconds*16+i*1.4
    if (t<courtStart) {
      if (chase) {
        const f=(leg-1)/chaseSeconds, paceNow=pace(leg-1)
        // The closest chaser reaches the runner. The other two keep their lanes.
        const spacing=Math.min(1,f*42), catchUp=ease((f-.84)/.16)
        race(m,paceNow.distance-rank*(1.05-.57*catchUp)*spacing,paceNow.speed,
          (rank%2 ? .24 : -.24)*spacing*(1-.66*catchUp))
        if (f<.0125) blend(m,ring(i,i===runner ? .36 : .63),f*80)
      } else if (leg<1) {
        if (!rank) Object.assign(m,ring(i,.63-.27*ease(leg*2)))
        m.nod=-Math.sin(Math.PI*leg)
      } else if (leg<chaseSeconds+1.33) {
        const close=sit(0,0,Math.PI*.5)
        race(close,lap-rank*.48,0,(rank%2 ? .082 : -.082))
        blend(m,close,(leg-1-chaseSeconds)/.33)
      }
    } else if (game==='bowling') {
      const player=i===Math.floor((t-courtStart)/5)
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
      const turn=Math.min(active,book.turns.length-1)
      const last=turn ? seat(turn-1) : Math.PI
      const a=last+angleDiff(seat(turn)-last)*(done ? 1 : ease(step/.34))
        +[0,Math.PI,Math.PI/2,-Math.PI/2][i]
      const dx=Math.cos(a), dz=Math.sin(a)
      Object.assign(m,sit(dx*1.13,dz*1.13,a+Math.PI))
      if (!done && step<.34) m.speed=Math.min(3.9,Math.abs(angleDiff(seat(turn)-last))*Math.sin(Math.PI*step/.34)*3)
      if (!done && active%2===i) {
        const cell=square(book.turns[active])
        const reach=ease((step-.36)*3.9)*ease((1-step)*3.4)
        m.u+=(cell.u+dx*.36-m.u)*reach
        m.v+=(cell.v+dz*.36-m.v)*reach
        // The last empty square may be entirely surrounded. Hop over
        // the near piece with the token, then land back on the rim.
        if (!cell.u && !cell.v && active===8) m.hop=.16*ease(reach*2)
        m.nod=-reach
        m.tilt=.38*Math.sin(step*10)
        m.speed=Math.max(m.speed,reach*(1-reach)*12)
      } else if (draw) m.look=Math.sin(beat)*.5
      else m.tilt=.18*Math.sin(t*5+i)
    } else {
      Object.assign(m,ring(i,1.36))
      m.nod=Math.pow(Math.max(0,Math.cos(6*t+i)),4)
      m.tilt=.25*Math.tanh(Math.sin(t*3+i)*4)
    }
    // Meet at the middle between games. Never move an animal to the
    // opposite court in a single frame.
    if (t>=courtStart) {
      const [begin,end]=t<tossStart ? [courtStart,tossStart] : t<gridStart ? [tossStart,gridStart] : t<restStart ? [gridStart,restStart] : [restStart,period]
      blend(m,ring(i),Math.min(t-begin,end-t)*1.8)
    }
    if (joy) {
      m.joy=1
      m.hop=Math.max(0,Math.sin(beat))*(t<courtStart ? .024 : .123)
      m.nod=.53+.46*Math.cos(beat)
    }
    return m
  })
  return { game,t,cycle,moves,runner,leg,miss,pins,bowl,flight,side,book,placed,joy,sound }
}
export type Match=ReturnType<typeof play>
