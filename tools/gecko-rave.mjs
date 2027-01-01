// node tools/gecko-rave.mjs [folder]
// Render the live stereo voices before spatialization and distance gain.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { loudness } from './gecko-loudness.mjs'
const { scores, deck, djTime, playBetween, rate, roomSeconds, setBeats, voice, voiceKey } =
  await tsImport('../src/audio/geckoJam.ts',import.meta.url)

const out = process.argv[2] ?? process.env.NEXUS_OUT ?? '.'
await mkdir(out,{recursive:true})
const results = []
const cache = new Map()
function sample(h) {
  const key = voiceKey(h)
  if (!cache.has(key)) {
    const job = voice(h)
    let part = job.next()
    while (!part.done) part = job.next()
    cache.set(key,part.value)
  }
  return cache.get(key)
}

// Web Audio lowpass, Q in dB. Evaluate the same controls every 128 samples
// instead of following a particular listener's display frame rate.
function blend(index, channels, start, stereo) {
  const state = [[0,0],[0,0]]
  for (let i=0;i<channels[0].length;i+=128) {
    const { dj, next, mix } = djTime(start+i/rate)
    const { gain, cutoff } = deck(index===dj ? 1-mix : index===next ? mix : 0)
    const k = Math.tan(Math.PI*cutoff/rate), q = 10**(-3/20)
    const z = 1+k/q+k*k, a = 2*(k*k-1)/z, b = (1-k/q+k*k)/z, g = k*k/z
    for (let c=0;c<2;c++) {
      let [u,w] = state[c]
      const end = Math.min(i+128,channels[c].length)
      for (let j=i;j<end;j++) {
        const x = channels[c][j]*g, y = x+u
        u = 2*x-a*y+w
        w = x-b*y
        stereo[c][j] += y*gain
      }
      state[c] = [u,w]
    }
  }
}

async function render(file, start, seconds) {
  const pre = 5, n = Math.round(rate*seconds)
  const pair = ()=>[new Float32Array(n+pre*rate),new Float32Array(n+pre*rate)]
  const buses = new Map(), stereo = pair()
  playBetween(start-pre,start+seconds,(at,index,h)=>{
    if (h.fill) return
    if (!buses.has(index)) buses.set(index,pair())
    const x = sample(h), bus = buses.get(index), offset = Math.round((at-start+pre)*rate)
    const count = Math.min(x[0].length,bus[0].length-offset)
    for (let c=0;c<2;c++) for (let i=0;i<count;i++) bus[c][offset+i] += x[c][i]*h.level*scores[index].gain
  })
  for (const [index,channels] of buses) blend(index,channels,start-pre,stereo)
  const audio = stereo.map(c=>c.subarray(pre*rate))
  const bytes = Buffer.alloc(44+4*n)
  bytes.write('RIFF'); bytes.write('WAVEfmt ',8); bytes.write('data',36)
  for(const [i,v] of [[4,bytes.length-8],[16,16],[24,rate],[28,4*rate],[40,4*n]])bytes.writeUInt32LE(v,i)
  for(const [i,v] of [[20,1],[22,2],[32,4],[34,16]])bytes.writeUInt16LE(v,i)
  let peak = 0
  for (let i=0;i<n;i++) for (let c=0;c<2;c++) {
    const x = audio[c][i]
    if (!Number.isFinite(x) || Math.abs(x)>=1) throw Error('Invalid peak in '+file+' at '+i/rate+'s: '+x)
    peak = Math.max(peak,Math.abs(x))
    // Eight milliseconds of edge protection for standalone clips.
    bytes.writeInt16LE(Math.round(32767*x*Math.min(1,i/(rate*.008),(n-1-i)/(rate*.008))),44+4*i+2*c)
  }
  const path = join(out,file)
  await writeFile(path,bytes)
  const wav = await readFile(path)
  if (!wav.equals(bytes) || wav.readUInt32LE(40)!==n*4 || wav.readUInt32LE(24)!==rate ||
      wav.readUInt16LE(22)!==2 || wav.readUInt16LE(34)!==16) throw Error('Invalid WAV '+file)
  const pcm = audio.map((channel,c)=>channel.map((_,i)=>wav.readInt16LE(44+4*i+2*c)/32768))
  const LUFS = loudness(pcm,rate)
  if (!Number.isFinite(LUFS) || !peak || pcm.some(channel=>!channel.some(Boolean))) throw Error('Silent clip '+file)
  results.push({ file,start,seconds:n/rate,peakDBFS:20*Math.log10(peak),LUFS })
}

const transitions = []
for (const [i,slug] of ['sub-belly','gecko-tek','tidepool','cricket-funk','abyssal'].entries()) {
  const first = i*setBeats, end = first+setBeats
  await render(slug+'.wav',roomSeconds(first+16),16)
  transitions.push({slug,bpm:scores[i].bpm,start:roomSeconds(first),mix:roomSeconds(end-16),end:roomSeconds(end)})
}
const { mix,end } = transitions[0]
await render('sub-belly-to-gecko-tek.wav',mix-3,end-mix+6)
console.table(transitions)
console.table(results)
await writeFile(join(out,'measurements.json'),JSON.stringify({transitions,results},null,2))
