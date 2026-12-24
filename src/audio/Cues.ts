import { clampAudioHz } from './nyquist'
import { splashVolume } from './params'
export type GearCue = 'yoinkGrab' | 'yoinkFling' | 'yoinkGust' | 'bigRedCharge' | 'bigRedReady' | 'bigRedFizzle' | 'pesterLaunch' | 'pesterCatch' | 'thunderFire' | 'thunderBurst' | 'thunderCrackle'
export type Cue = 'capture'|'contested'|'lost'|'win'|'tick'|'tag'|'join'|'leave'|'click'|'deploy'|'retract'|'lava'|'splash'|'emerge'|'bungeeLaunch'|'bungeeAttach'|'bungeeRelease'|'portalPlace'|'portalTransit'|'beam'|'tagged'|'materialize'|'horn'|GearCue
const notes:Record<Exclude<Cue,'beam'|'tagged'|'materialize'|'emerge'|'splash'|'horn'|GearCue>,readonly number[]>={capture:[330,440,660],contested:[220,233,220],lost:[330,220],win:[262,330,392,523],tick:[660],tag:[520,260,780],join:[392,523],leave:[392,294],click:[880],deploy:[110,440],retract:[440,110],lava:[150,64,58,205],bungeeLaunch:[196,392,587],bungeeAttach:[147,98,196],bungeeRelease:[392,294,147],portalPlace:[294,440,659],portalTransit:[220,587,880,440]}
const TAGGED_FREQS = [587, 880, 1175] as const
const HUM_DETUNES = [-9, 9] as const
const CHIME_NOTES: readonly (readonly [number, number])[] = [[784, .09], [1176, .05]]

function stopSources(sources: readonly AudioScheduledSourceNode[]): void {
  for (let i = 0; i < sources.length; i++) {
    try { sources[i].stop() } catch { /* A completed source is already silent. */ }
  }
}

function disconnectNodes(nodes: readonly AudioNode[]): void {
  for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
}
export const MATERIALIZE_SECONDS = 1.4
const safeLevel = (v?: number) => (Number.isFinite(v) ? Math.max(0, Math.min(2, v!)) : 1)
const safeBuild = (v?: number) => (Number.isFinite(v) ? Math.min(8, Math.max(.4, v!)) : MATERIALIZE_SECONDS)
export interface CueOptions {
  /** Loudness relative to the cue's own, default 1: a skip's splash scales with how hard it hit. */
  level?: number
  /**
   * Materialize only: seconds the swoosh builds before the vehicle lands. Pass the length of
   * the spawn hold and the crackle and rise stretch to fill it (0.4 to 8 s).
   */
  seconds?: number
  /** Horn only: the pitch of its lower note in Hz, the root of the chord the music is on. */
  hz?: number
  /** Horn only: its upper note over its lower, HORN_MAJOR or HORN_MINOR to match the chord. */
  ratio?: number
}
/** A bounded one-shot graph. The returned cleanup also supports immediate shutdown. */
export function synthCue(context:BaseAudioContext,output:AudioNode,cue:Cue,noise:AudioBuffer,onEnd:()=>void=()=>{},options:CueOptions={}):()=>void {
  if(isGearCue(cue))return synthGearCue(context,output,cue,noise,onEnd)
  if(cue==='beam'||cue==='tagged'||cue==='materialize')return voiced(context,output,cue,noise,onEnd,options)
  if(cue==='emerge')return emerge(context,output,noise,onEnd,options)
  if(cue==='splash')return splash(context,output,noise,onEnd,options)
  if(cue==='horn')return horn(context,output,onEnd,options)
  const now=context.currentTime,sequence=notes[cue],step=cue==='win'?.18:cue==='lava'?.16:cue==='click'?.025:cue==='tick'?.045:.09
  const nodes:AudioNode[]=[],sources:AudioScheduledSourceNode[]=[]
  const gain=context.createGain();gain.gain.value=0;gain.connect(output);nodes.push(gain)
  // Lava is thick and sticky: a low gulp that ends in one rising bubble, not a sizzle.
  const duration=cue==='lava'?.75:sequence.length*step+.15
  const level=safeLevel(options.level)
  gain.gain.setValueAtTime(0,now);gain.gain.linearRampToValueAtTime((cue==='click'?.025:cue==='lava'?.34:.12)*level+1e-4,now+.008);gain.gain.exponentialRampToValueAtTime(.0001,now+duration)
  const o=context.createOscillator();o.type='sine';o.frequency.value=sequence[0];o.frequency.setValueAtTime(sequence[0],now)
  for(let i=0;i<sequence.length;i++)o.frequency.exponentialRampToValueAtTime(sequence[i],now+.008+i*step)
  o.connect(gain);o.start(now);o.stop(now+duration+.02);nodes.push(o);sources.push(o)
  if(cue==='lava') {const n=context.createBufferSource(),f=context.createBiquadFilter();n.buffer=noise;f.type='lowpass';f.frequency.value=240;f.Q.value=1;n.connect(f).connect(gain);n.start(now);n.stop(now+duration+.02);nodes.push(n,f);sources.push(n)}
  let ended=false
  const clean=()=>{if(ended)return;ended=true;disconnectNodes(nodes);onEnd()}
  o.onended=clean
  return ()=>{stopSources(sources);clean()}
}

/** The horn's pitch with no music playing: G above middle C. */
export const HORN_HZ = 392
/** The horn lasts this long, in seconds. */
export const HORN_SECONDS = .25
/** The horn's upper note over its lower: a major third, or a minor one on a minor chord. */
export const HORN_MAJOR = 1.25, HORN_MINOR = 1.2
/**
 * The horn (#847): a compact two-tone horn, both notes at once, the given pitch and the third
 * above it. Pitched from the chord the music is on and given that chord's own third, it lands
 * in key. The first version played the two notes in turn; by ear (23 December 2026) that read
 * as a reward jingle and nagged by the twentieth press, and a fifth sounded hollow. Two saws
 * through a lowpass that opens and closes once; a highpass keeps it out of the motor's range.
 */
function horn(context:BaseAudioContext,output:AudioNode,onEnd:()=>void,options:CueOptions):()=>void {
  const now=context.currentTime,nodes:AudioNode[]=[],sources:AudioScheduledSourceNode[]=[]
  const root=clampAudioHz(context,Number.isFinite(options.hz)&&options.hz!>0?options.hz!:HORN_HZ,1)
  const ratio=Number.isFinite(options.ratio)&&options.ratio!>1&&options.ratio!<2?options.ratio!:HORN_MAJOR
  const level=safeLevel(options.level),end=now+HORN_SECONDS
  const gain=context.createGain(),tone=context.createBiquadFilter(),body=context.createBiquadFilter()
  body.type='highpass';body.frequency.value=210;body.Q.value=0
  tone.type='lowpass';tone.Q.value=-1
  tone.frequency.setValueAtTime(820,now);tone.frequency.exponentialRampToValueAtTime(1480,now+.025);tone.frequency.exponentialRampToValueAtTime(1190,now+.115);tone.frequency.exponentialRampToValueAtTime(680,now+.225)
  gain.gain.setValueAtTime(0,now);gain.gain.linearRampToValueAtTime(.091*level+1e-4,now+.012);gain.gain.linearRampToValueAtTime(.078*level+1e-4,now+.04)
  gain.gain.linearRampToValueAtTime(.071*level+1e-4,now+.148);gain.gain.linearRampToValueAtTime(.048*level+1e-4,now+.172);gain.gain.exponentialRampToValueAtTime(.0001,now+.242)
  tone.connect(body).connect(gain).connect(output);nodes.push(tone,body,gain)
  let last:OscillatorNode|undefined
  for(const [pitch,weight] of [[root,1],[clampAudioHz(context,root*ratio,1),.69]] as const) {
    const o=context.createOscillator(),g=context.createGain();o.type='sawtooth';g.gain.value=weight
    // A horn's pitch sags a little as it starts and as it lets go.
    o.frequency.setValueAtTime(pitch*.975,now);o.frequency.exponentialRampToValueAtTime(pitch,now+.018);o.frequency.exponentialRampToValueAtTime(pitch*.998,now+.142);o.frequency.exponentialRampToValueAtTime(pitch*.981,now+.21)
    o.connect(g).connect(tone);o.start(now);o.stop(end+.02);nodes.push(o,g);sources.push(o);last=o
  }
  let ended=false
  const clean=()=>{if(ended)return;ended=true;disconnectNodes(nodes);onEnd()}
  last!.onended=clean
  return ()=>{stopSources(sources);clean()}
}

/**
 * The three sounds that used to be recordings, synthesised (owner's rule, 15 November 2026:
 * no audio files ship). `beam` is the tag beam leaving, `tagged` confirms a tag, and
 * `materialize` is a vehicle arriving: a swoosh that builds with electric crackle, then lands.
 */
function voiced(context:BaseAudioContext,output:AudioNode,cue:'beam'|'tagged'|'materialize',noise:AudioBuffer,onEnd:()=>void,options:CueOptions):()=>void {
  const now=context.currentTime,nodes:AudioNode[]=[],sources:AudioScheduledSourceNode[]=[]
  const out=context.createGain();out.connect(output);nodes.push(out)
  const keep=<T extends AudioNode>(node:T):T=>{nodes.push(node);return node}
  const tone=(type:OscillatorType,to:AudioNode,stop:number)=>{const o=keep(context.createOscillator());o.type=type;o.connect(to);o.start(now);o.stop(stop);sources.push(o);return o}
  // The shared noise buffer loops, and each use starts somewhere else in it.
  const hiss=(to:AudioNode,stop:number)=>{const n=keep(context.createBufferSource());n.buffer=noise;n.loop=true;n.connect(to);n.start(now,Math.random()*Math.max(0,noise.duration-.1));n.stop(stop);sources.push(n);return n}
  const env=(to:AudioNode)=>{const g=keep(context.createGain());g.gain.value=0;g.connect(to);return g}
  const filter=(type:BiquadFilterType,frequency:number,q:number,to:AudioNode)=>{const f=keep(context.createBiquadFilter());f.type=type;f.frequency.value=clampAudioHz(context,frequency,1);f.Q.value=q;f.connect(to);return f}
  let end:number
  if(cue==='beam') {
    // A bright falling chirp: a filtered saw with a sine an octave above it.
    end=now+.26
    const g=env(out);g.gain.setValueAtTime(0,now);g.gain.linearRampToValueAtTime(.42,now+.004);g.gain.exponentialRampToValueAtTime(.0001,now+.24)
    const band=filter('bandpass',1400,1.6,g);band.frequency.setValueAtTime(clampAudioHz(context,2400,1),now);band.frequency.exponentialRampToValueAtTime(clampAudioHz(context,500,1),now+.2)
    const saw=tone('sawtooth',band,end);saw.frequency.setValueAtTime(clampAudioHz(context,1700,1),now);saw.frequency.exponentialRampToValueAtTime(clampAudioHz(context,260,1),now+.2)
    const top=env(g);top.gain.setValueAtTime(.5,now)
    const sine=tone('sine',top,end);sine.frequency.setValueAtTime(clampAudioHz(context,3400,1),now);sine.frequency.exponentialRampToValueAtTime(clampAudioHz(context,520,1),now+.16)
  } else if(cue==='tagged') {
    // A confirmation: a short spark, then three rising bell tones that ring out.
    end=now+.6
    const spark=env(out);spark.gain.setValueAtTime(.22,now);spark.gain.exponentialRampToValueAtTime(.0001,now+.05)
    hiss(filter('bandpass',2800,.8,spark),now+.08)
    for(let i=0;i<TAGGED_FREQS.length;i++){
      const frequency=TAGGED_FREQS[i],at=now+i*.065,g=env(out);g.gain.setValueAtTime(0,at);g.gain.linearRampToValueAtTime(.13,at+.006);g.gain.exponentialRampToValueAtTime(.0001,at+.4)
      const o=tone('sine',g,end);o.frequency.value=clampAudioHz(context,frequency,1)
      const partial=env(g);partial.gain.setValueAtTime(.25,now);tone('sine',partial,end).frequency.value=clampAudioHz(context,frequency*2.76,1)
    }
  } else {
    // A vehicle arriving. Air rushes in and rises in pitch, sparks crackle faster as it
    // builds, and it lands with a soft low thump and a chime. `seconds` stretches the build.
    const build=safeBuild(options.seconds),land=now+build;end=land+.7
    const swoosh=env(out);swoosh.gain.setValueAtTime(.0001,now);swoosh.gain.exponentialRampToValueAtTime(.26,land-.03);swoosh.gain.exponentialRampToValueAtTime(.0001,land+.28)
    const sweep=filter('bandpass',300,1.1,swoosh);sweep.frequency.setValueAtTime(clampAudioHz(context,260,1),now);sweep.frequency.exponentialRampToValueAtTime(clampAudioHz(context,3600,1),land);sweep.frequency.exponentialRampToValueAtTime(clampAudioHz(context,500,1),land+.25)
    hiss(sweep,end)
    const hum=env(out);hum.gain.setValueAtTime(.0001,now);hum.gain.exponentialRampToValueAtTime(.07,land-.03);hum.gain.exponentialRampToValueAtTime(.0001,land+.12)
    for(let i=0;i<HUM_DETUNES.length;i++){const o=tone('triangle',hum,land+.2);o.detune.value=HUM_DETUNES[i];o.frequency.setValueAtTime(98,now);o.frequency.exponentialRampToValueAtTime(392,land)}
    // Crackle: brief bursts of bright noise, sparse at first and crowding toward the landing.
    const crackle=env(out);hiss(filter('highpass',4200,.7,crackle),land+.1)
    const sparks=Math.min(90,Math.round(8+build*11))
    for(let i=0;i<sparks;i++){const at=now+build*Math.sqrt((i+Math.random())/sparks),level=.05+.2*Math.random()*((at-now)/build);crackle.gain.setValueAtTime(level,at);crackle.gain.setTargetAtTime(0,at+.002,.004+Math.random()*.008)}
    crackle.gain.setValueAtTime(0,land+.05)
    const thump=env(out);thump.gain.setValueAtTime(.0001,land-.01);thump.gain.linearRampToValueAtTime(.3,land+.006);thump.gain.exponentialRampToValueAtTime(.0001,land+.32)
    const low=tone('sine',thump,land+.36);low.frequency.setValueAtTime(140,land-.01);low.frequency.exponentialRampToValueAtTime(52,land+.2)
    for(let i=0;i<CHIME_NOTES.length;i++){const [frequency,level]=CHIME_NOTES[i],g=env(out);g.gain.setValueAtTime(0,land);g.gain.linearRampToValueAtTime(level,land+.008);g.gain.exponentialRampToValueAtTime(.0001,land+.62);tone('sine',g,end).frequency.value=frequency}
  }
  let ended=false
  const clean=()=>{if(ended)return;ended=true;clearTimeout(timer);disconnectNodes(nodes);onEnd()}
  // An offline render never reaches this timer and is discarded whole; a live context cleans up here.
  const timer=setTimeout(clean,Math.max(0,(end-now)*1000+80))
  return ()=>{stopSources(sources);clean()}
}


interface GearVoice { seconds: number; from: number; to: number; tone: OscillatorType; gain: number; air: number }
/** Short event cues. Charge is a pickup sound; the ready cue marks the actual full charge. */
const gearVoices: Record<GearCue, GearVoice> = {
  yoinkGrab: { seconds: .48, from: 110, to: 440, tone: 'sine', gain: .2, air: .04 },
  yoinkFling: { seconds: .32, from: 540, to: 130, tone: 'triangle', gain: .2, air: .12 },
  yoinkGust: { seconds: .3, from: 350, to: 90, tone: 'sine', gain: .1, air: .25 },
  bigRedCharge: { seconds: .55, from: 65, to: 196, tone: 'triangle', gain: .18, air: .03 },
  bigRedReady: { seconds: .4, from: 392, to: 587, tone: 'sine', gain: .18, air: .02 },
  bigRedFizzle: { seconds: .28, from: 180, to: 45, tone: 'triangle', gain: .12, air: .13 },
  pesterLaunch: { seconds: .45, from: 660, to: 990, tone: 'sine', gain: .11, air: .08 },
  pesterCatch: { seconds: .4, from: 880, to: 1760, tone: 'sine', gain: .12, air: .15 },
  thunderFire: { seconds: .7, from: 145, to: 38, tone: 'sine', gain: .36, air: .28 },
  // Plasma Thunder's firework: a deep whump as it bursts, then a dry crackle of its twinkles.
  thunderBurst: { seconds: 1.4, from: 95, to: 28, tone: 'sine', gain: .42, air: .34 },
  thunderCrackle: { seconds: .9, from: 2600, to: 1900, tone: 'square', gain: .035, air: .3 },
}
function isGearCue(cue: Cue): cue is GearCue { return Object.hasOwn(gearVoices, cue) }

/** Three bounded sources per event. The final source owns cleanup, including offline renders. */
function synthGearCue(context: BaseAudioContext, output: AudioNode, cue: GearCue, noise: AudioBuffer, onEnd: () => void): () => void {
  const voice = gearVoices[cue], now = context.currentTime, end = now + voice.seconds
  const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = []
  const keep = <T extends AudioNode>(node: T): T => { nodes.push(node); return node }
  const envelope = (level: number): GainNode => {
    const gain = keep(context.createGain())
    gain.connect(output)
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(level, now + .012)
    gain.gain.exponentialRampToValueAtTime(.0001, end)
    return gain
  }
  const body = envelope(voice.gain)
  const fundamental = keep(context.createOscillator())
  fundamental.type = voice.tone
  fundamental.frequency.setValueAtTime(clampAudioHz(context, voice.from, 1), now)
  fundamental.frequency.exponentialRampToValueAtTime(clampAudioHz(context, voice.to, 1), end - .02)
  fundamental.connect(body)
  const harmonicGain = keep(context.createGain())
  harmonicGain.gain.value = .22
  harmonicGain.connect(body)
  const harmonic = keep(context.createOscillator())
  harmonic.type = 'sine'
  harmonic.frequency.setValueAtTime(clampAudioHz(context, voice.from * 2.01, 1), now)
  harmonic.frequency.exponentialRampToValueAtTime(clampAudioHz(context, voice.to * 2, 1), end - .02)
  harmonic.connect(harmonicGain)
  const air = envelope(voice.air), filter = keep(context.createBiquadFilter())
  filter.type = cue === 'thunderFire' || cue === 'thunderBurst' ? 'lowpass' : 'bandpass'
  filter.Q.value = .7
  filter.frequency.setValueAtTime(clampAudioHz(context, cue === 'thunderFire' || cue === 'thunderBurst' ? 650 : voice.from * 3, 1), now)
  filter.frequency.exponentialRampToValueAtTime(clampAudioHz(context, cue === 'thunderFire' || cue === 'thunderBurst' ? 110 : Math.max(100, voice.to * 2), 1), end)
  filter.connect(air)
  const hiss = keep(context.createBufferSource())
  hiss.buffer = noise
  hiss.loop = true
  hiss.connect(filter)
  sources.push(fundamental, harmonic, hiss)
  let ended = false
  const clean = () => { if (ended) return; ended = true; disconnectNodes(nodes); onEnd() }
  hiss.onended = clean
  for (let i = 0; i < sources.length; i++) { sources[i].start(now); sources[i].stop(end + .02) }
  return () => { stopSources(sources); clean() }
}

/**
 * Something coming up out of the water: no plop, a rush of water pouring off it. Noise through a
 * band that opens upward as the body clears and falls back as the run-off thins, with a low swell
 * under it; quieter than the entry splash and twice as long.
 */
function emerge(context:BaseAudioContext,output:AudioNode,noise:AudioBuffer,onEnd:()=>void,options:CueOptions):()=>void {
  const now=context.currentTime,duration=.85,level=safeLevel(options.level)
  const gain=context.createGain();gain.gain.setValueAtTime(0,now)
  gain.gain.linearRampToValueAtTime(.11*level+1e-4,now+.06);gain.gain.exponentialRampToValueAtTime(.0001,now+duration);gain.connect(output)
  const n=context.createBufferSource(),band=context.createBiquadFilter();n.buffer=noise;n.loop=true
  band.type='bandpass';band.Q.value=.9;band.frequency.setValueAtTime(clampAudioHz(context,500,1),now);band.frequency.exponentialRampToValueAtTime(clampAudioHz(context,2400,1),now+.18);band.frequency.exponentialRampToValueAtTime(clampAudioHz(context,900,1),now+duration)
  const low=context.createOscillator(),lowGain=context.createGain();low.type='sine';low.frequency.setValueAtTime(140,now);low.frequency.exponentialRampToValueAtTime(70,now+duration);lowGain.gain.value=.35
  n.connect(band).connect(gain);low.connect(lowGain).connect(gain)
  n.start(now);low.start(now);n.stop(now+duration+.02);low.stop(now+duration+.02)
  const nodes:AudioNode[]=[gain,n,band,low,lowGain]
  const sources:AudioScheduledSourceNode[]=[n,low]
  let ended=false
  const clean=()=>{if(ended)return;ended=true;disconnectNodes(nodes);onEnd()}
  low.onended=clean
  return ()=>{stopSources(sources);clean()}
}

/**
 * Something going into water. It was a falling sine with a little hiss, which read as a laser
 * "pew" (owner, 30 November 2026: "Can you do an actual water splashing noise instead?"). A
 * real splash is four things at once, all synthesised here: the slap of the surface (a click of
 * bright noise), the sheet of spray (noise in a band that flares up and settles), the hollow
 * thump of the cavity closing (a falling low sine), and the bubbles that follow (short sine
 * blips that rise in pitch as each one rings, as air pockets do). `level` scales the whole of it
 * and also the size: a hard hit thumps lower and throws more bubbles. audio.splash sets its
 * loudness against the other cues.
 */
function splash(context:BaseAudioContext,output:AudioNode,noise:AudioBuffer,onEnd:()=>void,options:CueOptions):()=>void {
  const now=context.currentTime,level=safeLevel(options.level),size=Math.min(1.4,.6+.4*level)
  const duration=.55+.25*size
  const nodes:AudioNode[]=[],sources:AudioScheduledSourceNode[]=[]
  const keep=<T extends AudioNode>(node:T):T=>{nodes.push(node);return node}
  const out=keep(context.createGain());out.gain.value=.6*level*splashVolume.value;out.connect(output)
  const env=(peak:number,attack:number,end:number,at=now)=>{const g=keep(context.createGain());g.gain.setValueAtTime(0,at);g.gain.linearRampToValueAtTime(peak,at+attack);g.gain.exponentialRampToValueAtTime(.0001,at+end);g.connect(out);return g}
  const hiss=(to:AudioNode,stop:number)=>{const n=keep(context.createBufferSource());n.buffer=noise;n.loop=true;n.connect(to);n.start(now,Math.random()*Math.max(0,noise.duration-1));n.stop(stop);sources.push(n);return n}
  const filter=(type:BiquadFilterType,frequency:number,q:number,to:AudioNode)=>{const f=keep(context.createBiquadFilter());f.type=type;f.frequency.value=clampAudioHz(context,frequency,1);f.Q.value=q;f.connect(to);return f}
  // The slap: bright and over in a few tens of milliseconds.
  hiss(filter('highpass',700,.5,env(.9,.002,.07)),now+.09)
  // The spray: a band that flares up as the sheet is thrown and falls back as it rains down.
  const sprayBand=filter('bandpass',900,.6,env(.55,.03,duration))
  sprayBand.frequency.setValueAtTime(clampAudioHz(context,900,1),now);sprayBand.frequency.exponentialRampToValueAtTime(clampAudioHz(context,3200,1),now+.06);sprayBand.frequency.exponentialRampToValueAtTime(clampAudioHz(context,1300,1),now+duration)
  const spray=hiss(sprayBand,now+duration+.02)
  // The thump of the cavity closing, deeper for a bigger body.
  const thump=keep(context.createOscillator());thump.type='sine'
  thump.frequency.setValueAtTime(120/size,now+.02);thump.frequency.exponentialRampToValueAtTime(45/size,now+.2)
  thump.connect(env(.5*size,.012,.24,now+.02));thump.start(now+.02);thump.stop(now+.28);sources.push(thump)
  // The bubbles: each a short sine that rises as it rings.
  const count=Math.round(4+5*size)
  for(let i=0;i<count;i++) {
    const at=now+.05+Math.random()*(duration-.2),f=360+Math.random()*900,ring=.035+Math.random()*.05
    const b=keep(context.createOscillator());b.type='sine'
    b.frequency.setValueAtTime(f,at);b.frequency.exponentialRampToValueAtTime(f*(1.4+Math.random()*.5),at+ring)
    b.connect(env(.1+Math.random()*.14,.002,ring,at));b.start(at);b.stop(at+ring+.01);sources.push(b)
  }
  let ended=false
  const clean=()=>{if(ended)return;ended=true;disconnectNodes(nodes);onEnd()}
  spray.onended=clean
  return ()=>{stopSources(sources);clean()}
}
