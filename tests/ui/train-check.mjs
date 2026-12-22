import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
// The vehicles' engine sound, in a real browser's audio graph. Bugs caught: an engine still
// audible inside the Zorb ball, or silent after leaving it; the buggy's motor still running with
// its wings open; landing and wing cues sounding while zorbed. (The lobby's mode list and vehicle
// picker it once checked moved into play; discoverability.mjs checks the picker there.)
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs train-check
import { serverUrl } from './lib/server.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
const out = 'tests/ui/artifacts/train-check'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  await page.goto(`${serverUrl('train-check')}?room=ux-train-${Date.now()}`)
  await page.waitForFunction(() => window.mira?.audio, null, { timeout: 120000 })
  const result = await page.evaluate(async () => {
    const { Engine } = await import('/src/audio/Engine.ts')
    const levels = []
    for (const kind of ['buggy-syn3h', 'jet', 'hovercraft', 'tank']) {
      const ctx = new OfflineAudioContext(1, 44100 * 2, 44100)
      const engine = new Engine(ctx, ctx.destination)
      const motion = { kind, speed: 35, throttle: 1, airborne: false, slip: 8, wings: true }
      engine.update(motion)
      const mute = ctx.suspend(.5).then(() => { engine.update({ ...motion, zorbed: true }); return ctx.resume() })
      const resume = ctx.suspend(1.2).then(() => { engine.update(motion); return ctx.resume() })
      const buffer = await ctx.startRendering(); await Promise.all([mute, resume])
      const data = buffer.getChannelData(0)
      const rms = (a,b) => { let sum=0; for(let i=Math.floor(a*44100);i<b*44100;i++)sum+=data[i]**2; return Math.sqrt(sum/((b-a)*44100)) }
      levels.push({ kind, before:rms(.3,.45), muted:rms(.8,1.1), after:rms(1.5,1.8) })
      engine.dispose(true)
    }
    // Isolate the motor: modulation feeds tone.gain directly and must also respect wings.
    const motorLevels = []
    for (const airborne of [false, true]) for (const wings of [false, true]) {
      const ctx = new OfflineAudioContext(1, 44100 * 3, 44100)
      const engine = new Engine(ctx, ctx.destination)
      for (const name of ['field', 'wind', 'dirt', 'scrub']) engine[name].disconnect()
      engine.update({ kind: 'buggy-syn3h', speed: 30, throttle: 1, airborne, wings, slip: 0 })
      const buffer = await ctx.startRendering(), data = buffer.getChannelData(0)
      let sum = 0
      for (let i = 44100 * 2; i < data.length; i++) sum += data[i] ** 2
      motorLevels.push({ airborne, wings, rms: Math.sqrt(sum / 44100) })
      engine.dispose(true)
    }
    const audio = mira.audio, cues = [], impacts = []
    const originalCue = audio.cue, originalImpact = audio.impact, enabled = audio.enabled, terrain = audio.terrain
    const vehicle = { body: { isValid: () => true }, object: {position: {x:0,y:0,z:0}}, wingsOpen:false, landedThisStep:false, landingImpact:12, zorbed:false }
    try {
      audio.enabled=true; audio.terrain=undefined
      audio.cue=name=>cues.push(name); audio.impact=strength=>impacts.push(strength)
      audio.vehicleEvents(vehicle)
      vehicle.zorbed=true; vehicle.wingsOpen=true; vehicle.landedThisStep=true; audio.vehicleEvents(vehicle)
      vehicle.zorbed=false; audio.vehicleEvents(vehicle)
      const mutedEvents={cues:[...cues],impacts:[...impacts]}
      vehicle.wingsOpen=false; vehicle.landedThisStep=false; audio.vehicleEvents(vehicle)
      return {levels,motorLevels,mutedEvents,cues,impacts}
    } finally { audio.cue=originalCue; audio.impact=originalImpact; audio.enabled=enabled; audio.terrain=terrain; audio.events.delete(vehicle) }
  })
  for(const level of result.levels) { assert.ok(level.before>.0001); assert.equal(level.muted,0); assert.ok(level.after>.0001) }
  for (const level of result.motorLevels) assert.ok(level.wings ? level.rms < .00001 : level.rms > .001, JSON.stringify(level))
  assert.deepEqual(result.mutedEvents,{cues:[],impacts:[]})
  assert.deepEqual(result.cues,['retract'])
  await writeFile(`${out}/audio.json`,JSON.stringify(result,null,2))
  console.log('train-check: four vehicle audio fades, the motor under wings, cue suppression and resume passed')
} finally { await browser.close() }
