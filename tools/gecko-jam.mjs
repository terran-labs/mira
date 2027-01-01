// Render one exact Swamp Strut loop including tails
// from the previous bar. No browser, downloaded sounds or audio dependencies.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { loudness } from './gecko-loudness.mjs'
const { scores, mouth, isBelly, voiceKey, rate } = await tsImport('../src/audio/geckoJam.ts',import.meta.url)

const out = process.argv[2] ?? process.env.NEXUS_OUT ?? '.'
await mkdir(out,{recursive:true})
const results = []
const svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="1290" height="172" viewBox="0 0 1290 172"><rect width="100%" height="100%" fill="#071d1b"/>']
const mean = xs=>xs.reduce((x,y)=>x+y,0)/xs.length
for(const [index,s] of scores.slice(0,1).entries()){
  const n=Math.round(rate*s.loop), stereo=[new Float32Array(n),new Float32Array(n)], cache=new Map()
  const notes=s.notes.filter(h=>!h.fill), bass=notes.filter(h=>isBelly(h.role))
  for(const h of notes){
    const key=voiceKey(h)
    if(!cache.has(key))cache.set(key,mouth(h))
    const voice=cache.get(key), at=Math.round(h.at*rate)
    for(let c=0;c<2;c++)for(let i=0;i<voice[c].length;i++)stereo[c][(at+i)%n]+=voice[c][i]*h.level*s.gain
  }
  const lufs=loudness(stereo,rate), gain=10**((-22-lufs)/20), bytes=Buffer.alloc(44+4*n)
  bytes.write('RIFF'); bytes.write('WAVEfmt ',8); bytes.write('data',36)
  for(const [i,v] of [[4,bytes.length-8],[16,16],[24,rate],[28,4*rate],[40,4*n]])bytes.writeUInt32LE(v,i)
  for(const [i,v] of [[20,1],[22,2],[32,4],[34,16]])bytes.writeUInt16LE(v,i)
  let peak=0
  const wave=new Float32Array(1200)
  for(let i=0;i<n;i++)for(let c=0;c<2;c++){
    const x=stereo[c][i]*gain, k=Math.floor(i*wave.length/n)
    if(!Number.isFinite(x)||Math.abs(x)>=1)throw Error('Invalid peak in '+s.name)
    peak=Math.max(peak,Math.abs(x))
    wave[k]=Math.max(wave[k],Math.abs(x))
    bytes.writeInt16LE(Math.round(32767*x),44+4*i+2*c)
  }
  const file=s.name+'.wav'
  await writeFile(join(out,file),bytes)
  const y=96+index*162
  svg.push('<text fill="#e4fff1" font-family="sans-serif" font-size="23" x="45" y="'+(y-55)+'">'+s.name+' · '+s.bpm+' BPM · '+s.bars+' bars</text>')
  for(let j=0;j<=s.bars;j++){
    const x=45+1200*j/s.bars
    svg.push('<path stroke="#649387" d="M'+x+' '+(y-48)+'v108"/>')
  }
  let line=''
  wave.forEach((v,i)=>{const h=(v*78).toFixed(1);line+='M'+(45+i)+' '+(y-h)+'v'+2*h})
  svg.push('<path stroke="#7df8c5" d="'+line+'"/>')
  for(const h of bass)svg.push('<path stroke="#ffc675" stroke-width="3" d="M'+(45+1200*h.at/s.loop)+' '+(y+52)+'h'+(1200*h.duration/s.loop)+'"/>')
  results.push({file,bpm:s.bpm,bars:s.bars,seconds:n/rate,bassPerBar:bass.length/s.bars,meanDuration:mean(bass.map(h=>h.duration)),peak,rawLUFS:lufs,gain,LUFS:lufs+20*Math.log10(gain)})
}
await writeFile(join(out,'waves.svg'),svg.join('')+'</svg>')
await writeFile(join(out,'measurements.json'),JSON.stringify(results,null,2))
console.table(results)
