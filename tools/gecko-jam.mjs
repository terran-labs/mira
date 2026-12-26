// Run against the capture server. Both the WAV and the silent control use the game graph.
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  await page.goto(process.env.NEXUS_URL + 'src/audio/GeckoBand.ts')
  for (const take of process.argv.includes('--compare') ? ['A', 'B'] : ['jam']) {
    const result = await page.evaluate(async take => {
      const { GeckoBand, GeckoConcert, prepareVoices } = await import('/src/audio/GeckoBand.ts')
      const { loop, step } = await import('/src/audio/geckoJam.ts')
      const voices = prepareVoices(take === 'B')
      let part = voices.next()
      while (!part.done) part = voices.next()
      const bank = part.value
      const hz = 48000
      // Exercise the same distance, parking and horn path as the listener.
      const test = new OfflineAudioContext(2, hz, hz)
      const sites = [{ x: 0, y: 0, z: 0 }]
      const concert = new GeckoConcert(sites, 2048, bank, () => 0)
      const music = test.createGain()
      const approach = x => concert.listen(test, music, { x, y: 0, z: 0 }, 1, 0)
      const far = approach(120), middle = approach(42), close = approach(5)
      if (far !== 0 || !(middle > 0 && close > middle) || concert.clock().cheering) throw Error('approach')
      concert.honk()
      await test.startRendering()
      if (!concert.clock().cheering) throw Error('no reply to horn')
      concert.dispose()
      // A fresh arrival starts at zero on the suspended offline clock.
      const parked = new GeckoConcert(sites, 2048, bank, () => 0)
      const arrival = new OfflineAudioContext(2, hz, hz)
      parked.listen(arrival, arrival.createGain(), sites[0], 1, 0, true)
      if (!parked.clock().cheering) throw Error('no parked fill')
      parked.dispose()
      async function render(seconds, volume) {
        const ctx = new OfflineAudioContext(2, seconds * hz, hz)
        const bus = ctx.createGain()
        bus.gain.value = volume
        bus.connect(ctx.destination)
        const band = new GeckoBand(ctx, bus, bank)
        band.mix(1, 0, loop)
        band.cheer(loop)
        band.mix(1, 0, seconds)
        return ctx.startRendering()
      }
      const silent = await render(1, 0)
      const clean = [0, 1].every(i => silent.getChannelData(i).every(x => x === 0))
      const audio = await render(take === 'jam' ? 24 : 20, 1)
      const channels = [audio.getChannelData(0), audio.getChannelData(1)]
      const pcm = new Int16Array(audio.length * 2)
      let peak = 0, energy = 0, stereo = 0, down = 0, off = 0
      for (let i = 0; i < audio.length; i++) {
        const beat = Math.floor(i / hz / step)
        for (let c = 0; c < 2; c++) {
          const x = channels[c][i]
          peak = Math.max(peak, Math.abs(x))
          energy += x * x
          if (beat % 16 === 0) down += x * x
          if (beat % 16 === 1) off += x * x
          pcm[2 * i + c] = Math.round(x * 32767)
        }
        stereo += Math.abs(channels[0][i] - channels[1][i])
      }
      let data = ''
      const bytes = new Uint8Array(pcm.buffer)
      for (let i = 0; i < bytes.length; i += 24576) data += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)))
      return { data, peak, rms: Math.sqrt(energy / pcm.length), contrast: down / off, stereo, clean, hz }
    }, take)
    const { data, hz, ...stats } = result
    console.log(stats)
    assert(stats.clean && stats.rms > .01 && stats.peak < 1 && stats.stereo > 0 && stats.contrast > 1)
    const pcm = Buffer.from(data, 'base64'), header = Buffer.alloc(44)
    header.write('RIFF'); header.write('WAVEfmt ', 8); header.write('data', 36)
    for (const [i, n] of [[4, pcm.length + 36], [16, 16], [24, hz], [28, hz * 4], [40, pcm.length]]) header.writeUInt32LE(n, i)
    for (const [i, n] of [[20, 1], [22, 2], [32, 4], [34, 16]]) header.writeUInt16LE(n, i)
    await writeFile(process.env.NEXUS_OUT + '/gecko-' + take + '.wav', Buffer.concat([header, pcm]))
  }
} finally { await browser.close() }
