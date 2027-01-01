import { guest, instrument, type Patch } from './geckoSets'

/** A note owns its singer. All durations and offsets in a finished score are seconds. */
export const bellies = ['low', 'middle', 'high'] as const
export type Belly = typeof bellies[number]
export const roles = ['low', 'middle', 'snareClick', 'hihat', 'chirpLead', 'dancer', 'high'] as const
export type Role = typeof roles[number]
type Mouth = Exclude<Role, 'dancer'>
export type Hit = { patch?: Patch; at: number; role: Mouth; hz: number; level: number; kick: boolean; fill: boolean; duration: number; echo: number }
type Score = { name: string; bpm: number; bars: number; step: number; loop: number; notes: Hit[]; gain: number }
const tau = 2 * Math.PI
const hz = (key: number) => 440 * 2 ** ((key - 69) / 12)
export function isBelly(role: Role): role is Belly {
  return role === 'low' || role === 'middle' || role === 'high'
}

// Beat positions are sixteenths within a bar. The two voices of a bass
// conversation share no trigger, even when one note rings into the next.
type Line = [slot: number, midi: number, seconds: number][]
type Pattern = {
  name: string; bpm: number; bars: number; gain: number; swing: number; echo: number
  bass: Line[]; hook: Line[]; snaps: number[][]; ghosts: number[][]; hats: number[][]; whisper: number
  turn: number[]
}
function compose(p: Pattern): Score {
  const step = 15 / p.bpm, notes: Hit[] = []
  for (let bar = 0; bar < p.bars; bar++) {
    const answer = bar % 2, turn = bar % 4 === 3
    function add(slot: number, role: Mouth, pitch: number, level: number, duration: number, kick = false, fill = false) {
      const swing = Math.floor(slot) % 2 ? p.swing : 0
      notes.push({ at: (bar * 16 + slot + swing) * step, role, hz: pitch, level, duration, kick, fill, echo: p.echo })
    }
    for (const [s,key,length] of p.bass[bar % p.bass.length]) {
      const singer = key < 38 ? 'low' : key < 44 ? 'middle' : 'high'
      add(s, singer, hz(key), singer === 'low' ? .86 : .72, length, s === 0)
    }
    for (const s of p.snaps[answer]) {
      add(s, 'snareClick', 367, .87, .142)
      add(s+.19, 'snareClick', 702, .36, .085)
    }
    for (const s of p.ghosts[answer]) add(s, 'snareClick', s%3 ? 536 : 853, .44, .082)
    for (const s of p.hats[answer]) add(s, 'hihat', s%3 ? 2470 : 3210, p.whisper*(s%2 ? .59 : 1), .064)
    for (const [s,key,length] of p.hook[bar % p.hook.length]) {
      add(s, 'chirpLead', hz(key), .55, length)
    }
    if (turn) for (const s of p.turn) add(s, 'snareClick', bar === 3 ? 618 : 813, .46, .098)
    // Local replies to a parked listener or horn leave the shared bass line alone.
    for (const s of [5.24,5.6,13.32]) add(s,'snareClick',932,.34,.086,false,true)
    if (answer) add(14.45,'chirpLead',hz(p.hook[0][0][1]),.36,.17,false,true)
  }
  notes.sort((a,b) => a.at-b.at)
  return { name:p.name, bpm:p.bpm, bars:p.bars, step, loop:16*step*p.bars, notes, gain:p.gain }
}

export const scores = [compose({
  name:'Swamp strut', bpm:84, bars:8, gain:0.643618, swing:.24, echo:.085,
  bass:[
    [[0,33,.68],[6,40,.42],[10,45,.54]], [[0,33,.68],[7,36,.42],[11,40,.54]],
    [[0,29,.68],[6,40,.42],[10,45,.54]], [[0,31,.54],[5,38,.42],[9,40,.54],[13,43,.4]],
  ],
  hook:[
    [[2,76,.23],[3,79,.34],[7,81,.38],[11,76,.21]],
    [[2,74,.24],[3,72,.34],[7,69,.58]],
    [[2,76,.23],[3,79,.34],[7,81,.38],[11,84,.21]],
    [[1,83,.23],[3,79,.34],[6,76,.4],[10,74,.44]],
  ],
  snaps:[[4.12,12.12],[4.12,12.12]], ghosts:[[1,8.12,15],[6,9,14]],
  hats:[[0,2,6,8,10,14],[2,3,6,10,11,14]], whisper:.32, turn:[11,14.38,15.14],
}),
  guest('Gecko-Tek',156,.44,'acid'),
  guest('Tidepool',124,.455,'glass'),
  guest('Cricket-Funk',104,.48,'cricket'),
  guest('Abyssal',76,.56,'choir'),
] as const

// Interpolate the duration of a beat over the last four bars. Integrating
// gives a quadratic in beats. Its inverse lets late arrivals join either
// side of a handoff without accumulating frame or audio clock error.
export const setBeats = 96
export const overlap = 16
const solo = setBeats-overlap
const periods = scores.map(s=>4*s.step)
const starts = [0]
const turns = periods.map((period,dj)=>{
  const next = (dj+1)%scores.length
  const slope = (periods[next]-period)/overlap
  const start = starts[dj]
  starts.push(start+solo*period+overlap*(period+periods[next])/2)
  return { start, next, period, slope }
})
const cycle = starts[scores.length], cycleBeats = setBeats*scores.length

export function roomSeconds(beat: number) {
  const lap = Math.floor(beat/cycleBeats)
  const local = beat-lap*cycleBeats, dj = Math.floor(local/setBeats)
  const elapsed = local-dj*setBeats
  const { start, period, slope } = turns[dj]
  return lap*cycle+start+period*elapsed+slope*Math.max(0,elapsed-solo)**2/2
}

export function djTime(seconds: number) {
  let lap = Math.floor(seconds/cycle)
  // Compare absolute boundaries before subtracting the large epoch. A
  // rounded subtraction can otherwise put a downbeat on the wrong deck.
  if (seconds >= (lap+1)*cycle) lap++
  else if (seconds < lap*cycle) lap--
  let dj = 0
  while (dj+1<scores.length && seconds>=lap*cycle+starts[dj+1]) dj++
  const { start, next, period, slope } = turns[dj]
  const dt = seconds-(lap*cycle+start), tail = dt-solo*period
  // Rationalized quadratic root also handles two DJs at the same tempo.
  const elapsed = tail<=0 ? dt/period : Math.min(setBeats,
    solo+2*tail/(period+Math.sqrt(period*period+2*slope*tail)))
  const remaining = setBeats-elapsed, mix = Math.max(0,1-remaining/overlap)
  return { dj, next, beat:lap*cycleBeats+dj*setBeats+elapsed, mix, remaining, elapsed }
}

/** The outgoing filter closes as the incoming one opens. Each gain follows
 * an equal power curve. These are also the offline renderer's deck controls. */
export function deck(weight: number) {
  return { gain:Math.sin(weight*Math.PI/2), cutoff:260*41**weight }
}

/** Half-open room interval shared by the renderer and live lookahead.
 * All loops divide a turn, so the guest's pickup plays the last four bars
 * of its loop before it takes the first downbeat. */
export function playBetween(from: number, end: number,
  play: (at: number, dj: number, h: Hit) => void) {
  const first = djTime(from).beat, last = djTime(end).beat
  for (let turn=Math.floor(first/setBeats);turn<=Math.floor(last/setBeats);turn++) {
    const dj = (turn%scores.length+scores.length)%scores.length
    const base = turn*setBeats
    function part(index: number, start: number) {
      const { bars, step, notes } = scores[index], length = bars*4
      for (let offset=Math.max(0,Math.floor((Math.max(first,start)-base)/length)*length);
        offset<setBeats && base+offset<=last;offset+=length) {
        for (const h of notes) {
          const beat = base+offset+h.at/(step*4)
          if (beat>last+1e-6) break
          if (beat<start || beat<first-1e-6) continue
          const at = roomSeconds(beat)
          if (at>=from && at<end) play(at,index,h)
        }
      }
    }
    part(dj,base)
    if (last>=base+solo) part(turns[dj].next,base+solo)
  }
}

export const drop: Hit = { at:0, role:'low', hz:55, level:.48, duration:1.16, kick:true,
  fill:true, echo:.09, patch:'drop' }

export function* voice(h: Hit) {
  return h.patch ? yield* instrument(h,rate) : mouth(h)
}

const blended = [...roles,'kick','bass'] as const
const ease = (u: number) => u*u*(3-2*u)
export function pulse(seconds: number, cheering: boolean) {
  const { dj, next, mix, elapsed } = djTime(seconds)
  const step = (periods[dj]*(1-mix)+periods[next]*mix)/4
  const current = songPulse(dj,elapsed,step,cheering)
  if (!mix) return current
  const incoming = songPulse(next,elapsed,step,cheering)
  for (const k of blended) current[k] += mix*(incoming[k]-current[k])
  for (const k of bellies) current.belly[k] += mix*(incoming.belly[k]-current.belly[k])
  const diff = incoming.wave-current.wave
  current.wave += mix*Math.atan2(Math.sin(diff),Math.cos(diff))
  return current
}

function songPulse(index: number, elapsed: number, step: number, cheering: boolean) {
  const { bars, notes } = scores[index]
  const loop = bars*4*periods[index], phase = (elapsed%(bars*4))*periods[index]
  const scale = step*4/periods[index]
  const beatAngle = tau*(elapsed%2)
  const bounce = .5+.5*Math.cos(beatAngle)
  const beat = { step, low:0, middle:0, high:0, snareClick:0, hihat:0, chirpLead:0,
    kick:0, dancer:bounce, bounce, sway:Math.sin(beatAngle/2), wave:0, bass:0,
    belly:{ low:0, middle:0, high:0 } }
  // Evaluate the previous tail and the coming breath across the loop seam.
  // Close notes share pressure without summing their peaks.
  let newest = Infinity
  for (const h of notes) {
    if (h.fill && !cheering) continue
    let age = phase-h.at
    if (age < -1e-6) age += loop
    age = Math.max(0,age)*scale
    const role = h.role
    if (isBelly(role)) {
      const until = loop*scale-age
      const breath = Math.min(.2,h.duration*.43)
      let fill = until < breath ? ease(1-until/breath) : 0
      if (age < h.duration) {
        const u = age/h.duration
        const hold = 1-.055*ease(Math.min(1,u*6))-.022*Math.sin(age*31)**2
        fill = hold*(1-.43*ease(Math.max(0,(u-.64)/.36)))
      } else if (age < h.duration+.22) {
        const end = (.945-.022*Math.sin(h.duration*31)**2)*.57
        fill = end*(1-ease((age-h.duration)/.22))
      }
      beat.belly[role] = Math.max(beat.belly[role],fill)
      if (age < newest) {
        newest = age
        beat.bass = Math.exp(-age/.46)
        beat.wave = tau*roles.indexOf(role)/roles.length-Math.PI/2+age*4.2
      }
    }
    if (age >= .38) continue
    const env = Math.min(1,h.level*(role==='hihat' ? 3 : 1.3))*Math.exp(-age/(role==='hihat' ? .045 : role==='snareClick' ? .075 : .13))
    beat[role] = Math.max(beat[role],env)
    if (h.kick) beat.kick = Math.max(beat.kick,env)
  }
  return beat
}
export type Pulse = ReturnType<typeof pulse>

export const rate = 24000
export const voiceKey = (h: Hit) => [h.patch,h.role,h.hz,h.duration,h.kick,h.echo].join('/')

/** Deterministic two-channel voice shared by the game and the offline renderer.
 * The extra space after a note holds cross-fed reflections from the two walls. */
export function mouth(h: Hit) {
  const bass = isBelly(h.role), snap = h.role === 'snareClick', hat = h.role === 'hihat'
  const n = Math.round(h.duration*rate)
  const left = new Float32Array(n+Math.round(rate*(bass ? .29 : 4*h.echo))), right = new Float32Array(left.length)
  let seed = Math.round(h.hz * 17), phase = 0, prev = 0, band = 0, low = 0
  const pan = bass ? 0 : .28 * Math.sin(h.hz * .1)
  for (let i=0;i<n;i++) {
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0
    const t = i/rate, u = i/n, noise = seed/2147483648-1
    const pitch = bass ? h.hz*(1+.21*Math.exp(-t*26)-.032*u+.008*Math.sin(32*t))+(h.kick ? 116*Math.exp(-t*72) : 0)
      : h.hz*(1+(snap ? 1.8 : hat ? .27 : -.19)*Math.exp(-t*88)+
        (snap || hat ? -.24*u : .019*Math.sin(34*t)-.08*u**5))
    phase += tau*pitch/rate
    const tone = Math.sin(phase)
    low += .71*band
    band += .71*(noise-low-.63*band)
    const air = .44*band+.22*(noise-prev)
    // The 3rd to 5th partials carry the lip buzz through a small speaker.
    const body = bass
      ? (.31*tone+.11*Math.sin(phase*2)+.14*Math.sin(phase*3)+.082*Math.sin(phase*4)+.055*Math.sin(phase*5))*
        (.82+.18*Math.cos(7*u)) * Math.exp(-u*1.55) + (h.kick ? .19*air*Math.exp(-t*150) : 0)
      : snap ? .91*Math.tanh(.58*tone*Math.exp(-t*73)+.62*air*Math.exp(-t*35)+.27*Math.sin(phase*.48)*Math.exp(-t*26))
      : hat ? (.32*(noise-prev*.7)+.22*air+.11*tone)*Math.exp(-t*84)
      : (.24*Math.sin(phase+.29*Math.sin(phase*2))+.036*Math.sin(phase*2)+.047*air)*
        Math.exp(-u*1.25)*(1+.11*Math.sin(t*37))
    prev = noise
    const v = body*Math.min(1,t*(bass ? 430 : snap || hat ? 2900 : 80),(1-u)*(bass ? 4 : 8))
    left[i] = v*(1-pan)
    right[i] = v*(1+pan)
  }
  const a = Math.round(rate*(bass ? .053 : h.echo))
  const b = Math.round(a*1.17), wet = bass ? .095 : .19
  for (let i=a;i<left.length;i++) {
    const fade = Math.min(1,(left.length-i)/340)
    left[i] += right[i-a]*wet*fade
    if (i>=b) right[i] += left[i-b]*wet*.92*fade
  }
  return [left,right]
}
