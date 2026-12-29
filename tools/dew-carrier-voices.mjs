// Desert dew carriers (#1101). Offline sound studies for the Fan, separate from the game.
// Run node tools/dew-carrier-voices.mjs [output directory] with Node 24 and FFmpeg.
// FFmpeg measures loudness and true peak. The WAVs use constant gain in each section.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2] ?? process.env.NEXUS_OUT ?? '.runtime/1101-dew-voices'
const rate = 48000, seconds = 15, split = 9.5
const { sin, cos, exp, PI } = Math
const tau = 2 * PI
const frame = ms => Math.round(ms * rate / 1000)

// Each row is one utterance. Each column is a finger touching a rib.
// Fingers 0, 1, 2 on the left hand and 3, 4, 5 on the right can rake in either direction.
// Time in ms, carrier, fingers, pressure (1 to 9), gaps in ms. No beat grid.
const taps = []
function say(ms, who, fingers, force, gaps) {
  if (fingers.length !== gaps.length + 1 || force.length !== fingers.length) throw Error('Check hand timing')
  for (let i = 0; i < fingers.length; i++) {
    if (i) ms += gaps[i - 1]
    taps.push({ at: frame(ms), who, rib: Number(fingers[i]), pressure: Number(force[i]) / 9 })
  }
}

say(  254, 0, '210435',    '584769',    [54, 41, 123, 216, 68])
say( 1125, 1, '54310234',  '45794635',  [40, 52, 81, 176, 64, 43, 57])
say( 1930, 0, '142',       '684',       [111, 48])
say( 2306, 0, '01254321',  '35798543',  [65, 53, 46, 41, 36, 51, 79])
say( 2897, 1, '420',       '875',       [78, 150])
say( 3352, 1, '345102345', '346895734', [93, 57, 44, 36, 45, 59, 74, 102])
say( 4188, 0, '20153',     '94768',     [46, 109, 208, 57])
say( 4863, 1, '35412',     '85744',     [71, 94, 185, 49])
say( 5504, 0, '10',        '64',        [67])
say( 5741, 1, '45',        '75',        [57])
say( 6070, 0, '012543012', '235798642', [88, 67, 45, 36, 39, 49, 57, 81])
say( 6785, 1, '54321045',  '46897635',  [62, 45, 37, 42, 51, 70, 137])
say( 7596, 0, '315402',    '679463',    [176, 92, 45, 68, 107])
say( 8370, 1, '210354',    '357865',    [48, 43, 74, 162, 93])
// The same opening gesture, spread out through the sand.
say( 9860, 2, '210435',    '796885',    [806, 518, 1076, 1382, 558])

// Rib spacing is irregular. The second carrier is a little smaller.
const ribs = [1.069, 1.014, .927, .961, 1.041, 1.112]
const sizes = [.937, 1.078, 1]
function strike(voice, { at, who, rib, pressure }) {
  const far = who === 2
  const scale = ribs[rib] * sizes[who]
  const x = new Float64Array(frame(far ? 750 : 330))
  let seed = at + 1101
  function grain() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }

  // A rib vibrating after contact. Bend describes the small initial displacement
  // of the resonance. Integrate the changing frequency so the phase stays continuous.
  function mode(hz, weight, decayMs, riseMs, bend = 0) {
    const w = tau * hz / rate
    const decay = exp(-1 / frame(decayMs)), rise = exp(-1 / frame(riseMs))
    const settle = exp(-1 / frame(decayMs * .48))
    let phase = 0, amp = weight, attack = 1, offset = bend
    for (let i = 0; i < x.length && i < 9 * frame(decayMs); i++) {
      x[i] += sin(phase) * amp * (1 - attack)
      phase += w * (1 + offset)
      amp *= decay
      attack *= rise
      offset *= settle
    }
  }

  // A fingertip brushes the grain of one rib. Bandpass noise keeps the surface
  // audible between the resonances without adding any extra taps.
  function rub(hz, q, weight, decayMs, riseMs = far ? 19 : .55) {
    const w = tau * hz / rate, a = sin(w) / (2 * q)
    const feedback = 2 * cos(w) / (1 + a), damping = (1 - a) / (1 + a)
    const drive = Math.sqrt(a) / (1 + a)
    const decay = exp(-1 / frame(decayMs)), rise = exp(-1 / frame(riseMs))
    let n1 = 0, n2 = 0, y1 = 0, y2 = 0, amp = weight, attack = 1
    for (let i = 0; i < x.length && i < 9 * frame(decayMs); i++) {
      const n = grain()
      const y = drive * (n - n2) + feedback * y1 - damping * y2
      x[i] += y * amp * (1 - attack)
      n2 = n1
      n1 = n
      y2 = y1
      y1 = y
      amp *= decay
      attack *= rise
    }
  }

  if (far) {
    // A broad contact sets the whole shell moving. Only its lowest modes and
    // the soft pressure wave in the sand reach the listener.
    const f = [163, 128, 193][voice] * scale
    mode(101 * scale, .57, 116, 23)
    mode(f, 1, [84, 133, 62][voice], 15, voice === 1 ? -.047 : 0)
    mode(f * 1.57, .49, 64, 11)
    rub(f * 1.32, 3, voice === 2 ? .95 : .23, 76)
  } else {
    // Both animals have the same soft pads and the same hollow under the fan.
    rub(1780 * scale, 1.3, [.68, .33, .4][voice], 5)
    mode(287 * sizes[who], voice === 2 ? .2 : .4, 21, 1.2)
    if (voice === 0) {
      const f = 637 * scale
      mode(f, 1, 29, .65)
      mode(f * 1.64, .69, 18, .54)
      mode(f * 2.57, .51 * pressure, 9, .38)
      mode(f * 3.83, .24, 6, .23)
      rub(f * 2.1, 3, .56, 9)
    } else if (voice === 1) {
      // The water loads the shell, then the two sides settle in opposite directions.
      const f = 359 * scale
      mode(f, 1, 62, 3.1, -.044 - .049 * pressure)
      mode(f * 1.055, .41, 36, 5, .052)
      mode(f * 2.38, .48, 28, 1.65, -.07)
      mode(f * 3.76, .21, 12, 1.15)
      rub(f * 1.73, 5, .38, 13)
    } else {
      // Each pad damps its rib almost at once. Much of the sound is the skin
      // sliding away. More pressure uncovers the finer grain of the stone.
      const f = 1380 * scale * (1 + grain() * .13)
      mode(f, .58, 9, .6, -.11)
      mode(f * .56, .41, 13, 1.2)
      rub(f, 10, 1.07, 20, 1.95)
      rub(f * 1.81, 6, .73 * pressure, 15, 1.7)
      rub(f * 2.93, 3, .36, 9, 1.5)
    }
  }
  return x
}

function perform(voice) {
  const mix = new Float32Array(2 * rate * seconds)
  for (const tap of taps) {
    const { at, who, rib, pressure } = tap
    const pan = [-.46, .43, .045][who] + (rib - 2.5) * .018
    const angle = (1 + pan) * PI / 4
    const left = cos(angle), right = sin(angle)
    const x = strike(voice, tap)
    if (at + x.length > rate * (who === 2 ? seconds : split)) throw Error('A tail crosses a section boundary')
    // Close reflections off the sand. At distance, spread that energy over
    // the arrival and roll off the remaining edge of the contact.
    const far = who === 2
    const delay = frame(far ? 49 : 7.8)
    const fade = frame(15)
    let low = 0
    for (let i = 0; i < x.length; i++) {
      low += (far ? .044 : .78) * (x[i] - low)
      const gain = pressure * Math.min(1, (x.length - 1 - i) / fade)
      const dry = low * gain
      const bounce = i < delay ? 0 : x[i - delay] * gain * (far ? .18 : .105)
      const j = 2 * (at + i)
      mix[j] += left * dry + right * bounce
      mix[j + 1] += right * dry + left * bounce
    }
  }
  return mix
}

// R128 metadata gives a running integral to three decimals at each 100 ms boundary.
// These clips and both sections end on a boundary. Keep the last reading only.
function meter(samples) {
  const result = spawnSync('ffmpeg', [
    '-loglevel', 'error', '-filter_threads', '1', '-f', 'f32le', '-ar', String(rate), '-ac', '2',
    '-i', 'pipe:0', '-af', 'ebur128=metadata=1:peak=true,ametadata=print:file=-', '-f', 'null', '-',
  ], { input: samples, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status) throw Error(result.stderr)
  const lines = result.stdout.split('\n')
  function latest(key) {
    const prefix = 'lavfi.r128.' + key + '='
    const value = Number(lines.findLast(line => line.startsWith(prefix))?.slice(prefix.length))
    if (!Number.isFinite(value)) throw Error('Missing meter reading for ' + key)
    return value
  }
  return { lufs: latest('I'), truePeak: 20 * Math.log10(latest('true_peak')) }
}

function trim(samples, target) {
  const gain = 10 ** ((target - meter(samples).lufs) / 20)
  for (let i = 0; i < samples.length; i++) samples[i] *= gain
}

// PCM16 stereo. Refuse to clip and meter the values that go into the file.
function wav(samples) {
  const data = Buffer.alloc(44 + 2 * samples.length)
  data.write('RIFF', 0)
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(2, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 4, 28)
  data.writeUInt16LE(4, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(data.length - 44, 40)
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const value = Math.round(samples[i] * 32768)
    if (!Number.isFinite(value) || Math.abs(value) >= 32767) throw Error('Unsafe PCM level')
    data.writeInt16LE(value, 44 + 2 * i)
    samples[i] = value / 32768
    peak = Math.max(peak, Math.abs(samples[i]))
  }
  const { lufs, truePeak } = meter(samples)
  if (Math.abs(lufs - target) > .01 || truePeak > -1) throw Error(`Check levels at ${lufs} LUFS and ${truePeak} dBTP`)
  const samplePeak = 20 * Math.log10(peak)
  console.log(`${lufs.toFixed(3)} LUFS, ${truePeak.toFixed(1)} dBTP, ${samplePeak.toFixed(3)} dBFS sample peak`)
  return data
}

const target = -24
mkdirSync(out, { recursive: true })
for (const [voice, name] of ['A-Stone', 'B-Water-Jar', 'C-Rain'].entries()) {
  const mix = perform(voice)
  const cut = 2 * rate * split
  // Keep a ten LU difference between the two distances before matching whole takes.
  trim(mix.subarray(0, cut), target)
  trim(mix.subarray(cut), target - 10)
  trim(mix, target)
  console.log(name, taps.length, 'contacts')
  writeFileSync(join(out, name + '.wav'), wav(mix))
}
