import type { Hit } from './geckoJam'

export type Patch = 'skin' | 'acid' | 'pluck' | 'glass' | 'slap' | 'cricket' | 'choir' | 'drop'
type Singer = Hit['role']

/** Slots count sixteenths. The same hand percussion answers the three
 * bellies in every set, with different leads and different ways of playing. */
export function guest(name: string, bpm: number, gain: number, lead: Patch) {
  const step = 15/bpm, bars = 8
  let notes: Hit[] | undefined
  return { name, bpm, bars, gain, step, loop:16*step*bars,
    get notes() { return notes ??= arrange(bars,step,lead) } }
}

function arrange(bars: number, step: number, lead: Patch) {
  const notes: Hit[] = []
  for (let bar = 0; bar < bars; bar++) {
    const b = bar%4, reply = bar%2, turn = b===3
    const root = [33,29,36,31][b]
    function add(s: number, role: Singer, hz: number, level: number, duration: number,
      patch?: Patch, kick = false, fill = false) {
      const swing = lead==='cricket' && Math.floor(s)%2 ? .19 : 0
      notes.push({ at:(bar*16+s+swing)*step, role, hz, level, duration, kick, fill, patch,
        echo:patch==='choir' ? .27 : patch==='glass' ? .18 : .069 })
    }
    const pitch = (key: number) => 440*2**((key-69)/12)
    function bass(s: number, key: number, len: number, patch: Patch, level = .8) {
      add(s,key<38?'low':key<44?'middle':'high',pitch(key),level,len,patch)
    }
    function drum(s: number, level = .88) { add(s,'low',55,level,.29,'skin',true) }
    function sing(s: number, key: number, len: number, level = .56) {
      add(s,'chirpLead',pitch(key),level,len,lead)
    }
    function backbeat(snaps: number[], hats: number[]) {
      for (const s of snaps) add(s,'snareClick',351,.83,.14)
      for (const s of hats) add(s,'hihat',s%2?2670:3290,s%2 ? .21:.34,.066)
    }
    if (lead==='acid') {
      // Split break under a sixteenth-note squelch. Alternate the last
      // kick with a pair of ghost strokes on the high hand drum.
      for (const s of reply?[0,3,10]:[0,7,10,14]) drum(s,s===0 ? .93:.72)
      backbeat(reply?[4,9,12]:[4,12],[0,2,3,6,8,10,13,14])
      for (const s of [2,5,8,11,15]) add(s,s%2?'middle':'high',s%2?135:196,.53,.126,'skin')
      for (const s of turn?[1,3,6,9,12,13,14,15]:[1,4,6,9,11,14]) {
        const key = root+[0,12,7,0,19,12,10,7][(s+bar)%8]
        bass(s,key,s===6 ? .216:.103,'acid',.68)
      }
      if (reply) for (const s of [6.5,7.25,15]) add(s,'snareClick',672,.4,.077)
      sing(2,bar<4?69:76,.14,.3)
      sing(2.75,72,.086,.21)
    } else if (lead==='glass') {
      // Offbeat bass, a wide ninth above each change and a bell which
      // answers a dotted eighth later in the second half.
      for (const s of [0,4,8,12]) { drum(s); bass(s+2,root,.214,'pluck') }
      backbeat([4,12],[2,6,10,14])
      const chord = [[60,64,71],[57,64,67],[59,64,67],[57,62,71]][b]
      for (const key of chord) sing(1.5,key,1.32,.31)
      const line = [[76,79,83,81],[76,72,69,67],[71,74,79,76],[74,69,71,74]][b]
      for (let i=0;i<4;i++) sing([2,5,8,14][i],line[i],.54)
      if (bar>=4) sing(11,line[1]+12,.54,.38)
    } else if (lead==='cricket') {
      // Three against four. The chirp is cut into increasingly short
      // grains while the thumb pops the octave ahead of the snare.
      for (const s of reply?[0,6,11]:[0,3,9]) drum(s)
      backbeat([4,12],[2,5,7,10,13,15])
      for (const s of [0,3,6,7,10,14]) bass(s,root+(s%2?12:s===10?7:0),s%2 ? .088:.232,'slap')
      for (let i=0;i<3;i++) {
        const s = i*16/3
        add(s,'snareClick',825,.39,.063)
        const key = [76,72,79,81,69,74][(bar+i*2)%6]
        sing(s+1,key,.114)
        if (reply || i===2) sing(s+1.68,key+7,.073,.42)
        if (turn) sing(s+2.14,key+12,.052,.32)
      }
    } else {
      // Slow overlapping open vowels, a submerged half-time kick and
      // three soft reflected pings against each phrase.
      drum(0,.74)
      if (reply) drum(10,.54)
      bass(2,root,.83,'pluck')
      bass(9,root+7,.83,'pluck',.61)
      add(8,'snareClick',276,.41,.14)
      for (const s of [3,7,11,15]) add(s,'hihat',2130,.17,.09)
      const chord = [[57,64,71],[57,60,67],[55,64,72],[55,62,69]][b]
      chord.forEach((key,i)=>sing(i*.8,key,3.54,.55))
      for (const s of [5,10,15]) add(s,'chirpLead',pitch(chord[reply]+12),.25,.63,'glass')
    }
    for (const s of [5.24,5.6,13.32]) add(s,'snareClick',932,.34,.086,undefined,false,true)
  }
  notes.sort((a,b)=>a.at-b.at)
  return notes
}

/** The longer vowels are made in small pieces even when a listener arrives
 * during a handoff. Each instrument carries its own short cave reflection. */
export function* instrument(h: Hit, rate: number) {
  const { sin, exp, PI } = Math
  const n = Math.round(h.duration*rate), delay = Math.round(rate*h.echo)
  const left = new Float32Array(n+delay*4), right = new Float32Array(left.length)
  const choir = h.patch==='choir', bell = h.patch==='glass'
  const wide = choir || bell || h.patch==='cricket'
  const pan = wide ? .32*sin(h.hz) : 0, wet = choir ? .37 : bell ? .32 : .14
  let p = 0, low = 0, band = 0
  for (let i=0;i<left.length;i++) {
    if (i && i%4096===0) yield
    if (i<n) {
      const t = i/rate, u = i/n, f = 2*PI*h.hz/rate
      let body = 0
      switch (h.patch) {
        case 'skin':
          p += f*(1+2.9*exp(-65*t)-.1*u)
          body = (.58*sin(p)+.17*sin(p*1.61)+.09*sin(p*2.73))*exp(-4*u)
          break
        case 'acid': {
          p += f*(1+.14*exp(-36*t))
          // A short resonant sweep through a rounded saw.
          const cut = .055+.55*exp(-5*u)
          low += cut*band
          band += cut*(Math.tanh(2*sin(p)+sin(2*p))-low-.3*band)
          body = (.27*low+.14*sin(p))*exp(-1.4*u)
          break
        }
        case 'pluck':
          p += f*(1+.07*exp(-70*t))
          body = (.48*sin(p)+.19*sin(2*p)+.16*sin(3*p)*exp(-14*t))*exp(-2.3*u)
          break
        case 'glass':
          p += f
          body = (.26*sin(p+.73*exp(-9*t)*sin(p*3.016))+.09*sin(2.006*p))*exp(-3.5*u)
          break
        case 'slap':
          p += f*(1+.46*exp(-105*t)-.04*u)
          body = (.44*sin(p+1.9*exp(-21*t)*sin(p*2))+.21*sin(p*3)+.07*sin(p*6.03))*exp(-2.6*u)
          break
        case 'cricket':
          p += f*(.73+.7*u+.04*sin(t*190))
          body = (.25*sin(p)+.13*sin(p*2.01))*(.65+.35*sin(t*265))
          break
        case 'choir': {
          p += f*(1+.005*sin(29*t)-.025*exp(-9*t))
          const vowel = .5-.5*sin(PI*(u-.5))
          body = (.105*sin(p)+.081*sin(1.004*p)+.068*sin(2*p)
            +.059*vowel*sin(3*p)+.049*(1-vowel)*sin(5*p))*sin(PI*u)**2
          break
        }
        case 'drop':
          p += f*(.69+1.95*exp(-6*t))
          body = (.49*sin(p)+.21*sin(2*p)+.12*sin(3*p))*exp(-1.8*u)
      }
      const v = body*Math.min(1,t*(wide ? 270 : 800),8*(1-u))
      left[i] = v*(1-pan)
      right[i] = v*(1+pan)
    }
    const a = i-delay, b = i-Math.round(1.13*delay)
    const reflection = wet*Math.min(1,(left.length-i)/320)
    if (a>=0) left[i] += right[a]*reflection
    if (b>=0) right[i] += left[b]*reflection
  }
  return [left,right]
}
