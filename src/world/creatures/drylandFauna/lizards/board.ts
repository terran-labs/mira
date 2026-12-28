import { randomStream } from '../../worldFauna/sculpt'
import { angleDiff, clamp, ease, sit } from './motion'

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

export const turnSeconds=3.8, contact=2.6
export const gridSeconds=9*turnSeconds+5
type Book=ReturnType<typeof matchbook>

export function boardAt(book:Book,time:number) {
  const active=Math.floor(time/turnSeconds), step=time-active*turnSeconds
  const placed=Math.min(book.turns.length,Math.max(0,active+Number(step>=contact)))
  return { active,step,placed,done:placed===book.turns.length }
}

// Meet a perimeter cell from outside. Approach the middle through the
// next empty square. If it's the last turn, step over the nearest mark.
function seat(book:Book,turn:number) {
  if (turn<0) return Math.PI
  const cell=book.turns[turn]
  const via=cell===4 ? book.turns[turn+1] ?? [0,2,6,8,1,3,5,7].find(n=>!book.turns.includes(n)) ?? 0 : cell
  const {u,v}=square(via)
  return Math.atan2(v,u)-(turn%2)*Math.PI
}

/** Keep the twigs and stone by the jaw that will pick them up. */
export function pickupAt(book:Book,turn:number,size:number) {
  const a=seat(book,turn-1)+(turn%2)*Math.PI, r=1.1-.338*size
  return {u:r*Math.cos(a),v:r*Math.sin(a)}
}

export function boardPlayer(book:Book,time:number,player:number,size:number) {
  const {active,step}=boardAt(book,time)
  const turn=Math.min(Math.max(0,active),book.turns.length-1)
  const from=seat(book,turn-1), delta=angleDiff(seat(book,turn)-from)
  const playing=active===turn
  const f=playing ? clamp((step-.4)/1.2) : 1
  const a=from+delta*ease(f)+player*Math.PI
  if (time>=gridSeconds-5) {
    // Both follow the perimeter to keep the last result legible.
    // The first one then sweeps along the grid with the tail behind.
    const s=clamp((time-gridSeconds+5)/3), finish=Math.atan2(-.53,.53)
    const arc=angleDiff(finish-seat(book,turn))
    const angle=a+arc*ease(s)
    const radius=1.1-(player ? 0 : .35)*ease(s)
    const sweep=clamp((time-gridSeconds+2)/2)
    const m=sit(radius*Math.cos(angle),radius*Math.sin(angle),
      angle+Math.PI+(player ? 0 : angleDiff(.54-finish-Math.PI)*ease(s)))
    if (!player) {
      m.v+=1.06*ease(sweep)
      m.heading-=1.08*ease(sweep)
    }
    m.speed=radius*Math.abs(arc)*2*s*(1-s)+(player ? 0 : 3.18*sweep*(1-sweep))
    return m
  }
  const dx=Math.cos(a),dz=Math.sin(a)
  const m=sit(dx*1.1,dz*1.1,a+Math.PI)
  m.speed=1.1*Math.abs(delta)*6*f*(1-f)/1.2
  m.heading-=Math.sign(delta)*1.25*Math.sin(Math.PI*f)*Math.min(1,Math.abs(delta))
  if (playing && player===turn%2) {
    const cell=square(book.turns[turn])
    const advance=clamp((step-1.6)/.88), back=clamp((step-contact-.17)/.96)
    const reach=ease(advance)-ease(back)
    const distance=1.1-Math.hypot(cell.u,cell.v)-.338*size
    m.u-=dx*distance*reach
    m.v-=dz*distance*reach
    m.speed+=distance*6*(advance*(1-advance)/.88+back*(1-back)/.96)
    if (!cell.u && !cell.v && active===8) m.hop=.083*Math.sin(Math.PI*reach)
    const tap=ease((step-2.25)/.34)*ease((3-step)/.32)
    m.nod=-.95*(tap+Math.sin(Math.PI*clamp(step/.4)))
    m.tilt=.23*Math.sin(Math.PI*reach)
  } else if (playing) {
    m.tilt=.24*Math.sin(Math.PI*step/turnSeconds)
    m.look=.26*Math.sin(step*Math.PI/turnSeconds)
  }
  return m
}
