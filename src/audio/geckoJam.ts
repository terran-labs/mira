/** A note owns its singer. All durations and offsets in a finished score are seconds. */
export const bellies = ['low', 'middle', 'high'] as const
export type Belly = typeof bellies[number]
export const roles = ['low', 'middle', 'snareClick', 'hihat', 'chirpLead', 'dancer', 'high'] as const
export type Role = typeof roles[number]
type Mouth = Exclude<Role, 'dancer'>
export type Hit = { at: number; role: Mouth; hz: number; level: number; kick: boolean; fill: boolean; duration: number; echo: number }
export type Score = { name: string; bpm: number; bars: number; step: number; loop: number; notes: Hit[]; gain: number }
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
      add(s, singer, hz(key), singer === 'low' ? .86 : .72, length, s === 0 || s === 8)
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

export const strut = () => compose({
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
})
export const dub = () => compose({
  name:'Pond dub', bpm:72, bars:8, gain:0.720153, swing:.04, echo:.313,
  bass:[
    [[2,41,.77],[8,34,.89]], [[8,34,.89],[13,46,.53]],
    [[2,39,.77],[8,32,.89]], [[8,29,.89],[12,36,.62]],
  ],
  hook:[[[4,70,.53],[6,65,.28]],[[1,68,.4],[4,65,.62]],[[11,63,.39],[13,65,.28]],[[2,68,.38],[5,70,.58]]],
  snaps:[[8],[8]], ghosts:[[2,11],[3,6,14]], hats:[[6,14],[2,10]], whisper:.23, turn:[10,10.45,15],
})
export const glide = () => compose({
  name:'Half-time glide', bpm:80, bars:8, gain:0.663682, swing:.035, echo:.14,
  bass:[
    [[0,30,.88],[10,37,.6]], [[0,33,.82],[4,40,.41],[11,45,.72]],
    [[0,35,.88],[10,42,.6]], [[0,37,.82],[10,40,.41],[13,45,.45]],
  ],
  hook:[
    [[0,66,.48],[3,73,.41],[10,76,.37],[13,73,.35]],
    [[1,69,.61],[12,64,.45]], [[0,66,.48],[3,73,.41],[10,78,.56]],
    [[0,76,.46],[3,73,.32],[11,68,.31],[14,69,.28]],
  ],
  snaps:[[8.05],[8.05]], ghosts:[[3,9,14],[2,10,13]],
  hats:[[0,1,2,3,4,9,10,11,12,14,15],[0,2,3,4,8,9,10,12,13,14,15]], whisper:.135, turn:[12.4,14.3,15.4],
})
export const bounce = () => compose({
  name:'Lily bounce', bpm:98, bars:10, gain:0.669121, swing:.16, echo:.075,
  bass:[
    [[0,36,.47],[3,48,.39],[7,43,.52]], [[1,36,.47],[5,45,.39],[8,48,.39]],
    [[0,31,.47],[3,43,.39],[7,47,.52]], [[1,33,.47],[5,40,.39],[8,45,.39]],
  ],
  hook:[
    [[9,72,.18],[11,76,.22],[13,79,.27]], [[10,81,.24],[12,79,.19],[14,76,.24]],
    [[9,71,.18],[11,74,.22],[13,79,.27]], [[10,76,.24],[12,74,.19],[14,72,.24]],
  ],
  snaps:[[5,11],[3,12]], ghosts:[[2,6,10,15],[0,7,13]], hats:[[1,4,7,12],[3,6,9,15]], whisper:.29, turn:[4,6.25,15],
})
// Only compose the selected pieces. Standby arrangements cost no voices.
export const scores = [strut, dub].map(make => make())

/** Sites are generated in stable order, caves first. Rotate the set by seed so
 * even a two-band world gets both tunes, regardless of who arrives first. */
export function scoreForSite(seed: number, index: number) {
  return scores[((seed >>> 0) + index) % scores.length]
}

const ease = (u: number) => u*u*(3-2*u)
export function pulse(seconds: number, cheering: boolean, score: Score = scores[0]) {
  const { loop, step } = score
  const phase = ((seconds % loop)+loop)%loop
  const beatAngle = tau*phase/(4*step)
  const bounce = .5+.5*Math.cos(beatAngle)
  const beat = { step, low:0, middle:0, high:0, snareClick:0, hihat:0, chirpLead:0,
    kick:0, dancer:bounce, bounce, sway:Math.sin(beatAngle/2), wave:0, bass:0,
    belly:{ low:0, middle:0, high:0 } }
  // Evaluate the previous tail and the coming breath across the loop seam.
  // Close notes share pressure without summing their peaks.
  let newest = Infinity
  for (const h of score.notes) {
    if (h.fill && !cheering) continue
    let age = phase-h.at
    if (age < -1e-6) age += loop
    age = Math.max(0,age)
    const role = h.role
    if (isBelly(role)) {
      const until = loop-age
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
export const voiceKey = (h: Hit) => [h.role,h.hz,h.duration,h.kick,h.echo].join('/')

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
  const b = Math.round(a*1.17), wet = bass ? .095 : h.echo>.2 ? .42 : .19
  for (let i=a;i<left.length;i++) {
    const fade = Math.min(1,(left.length-i)/340)
    left[i] += right[i-a]*wet*fade
    if (i>=b) right[i] += left[i-b]*wet*.92*fade
  }
  return [left,right]
}
