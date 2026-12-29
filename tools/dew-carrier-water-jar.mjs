// Desert dew carriers, Water Jar (#1101). Requires Node 24 and FFmpeg.
// Run node tools/dew-carrier-water-jar.mjs [output directory] for the three original scores.
// Append seven after the directory for the near, sand and comparison takes.
// Each stereo WAV has a matching CSV. No recordings, game imports or live playback.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = process.argv[2] ?? process.env.NEXUS_OUT ?? '.runtime/1101-water-jar-scores'
const rate = 48000, lead = .14
const { cos, sin, exp, PI, round, sqrt, log10 } = Math
const tau = 2 * PI
const hz = { D3: 146.83, D4: 293.7, F4: 349.2, G4: 392, A4: 440, C5: 523.3, D5: 587.3 }
const frames = seconds => round(seconds * rate)

function stream(seed) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}

// The score clock never accumulates human timing offsets. Each hand leans
// slightly into or away from the same grid. Positions run from left to right.
function score(name, bpm, beats, seconds) {
  const strokes = [], random = stream(1101 + bpm)
  function play(beat, note, player, pan, force, hold = 1, offset = .004 * random()) {
    const type = note === 'D3' ? 'Palm' : note === 'tap' ? 'Tap' : 'Rib'
    const written = lead + beat * 60 / bpm
    const start = frames(written + offset)
    strokes.push({
      beat, type, note, player, pan, hold, start, written, f: hz[note],
      force: force * (1 + .046 * random()), seed: start + 167 * player,
    })
  }
  return { name, bpm, beats, seconds, play, strokes }
}

function sevenDrops() {
  const song = score('A-Seven-Drops', 72, 4, 26.8)
  const notes = ['A4', 'C5', 'D5', 'A4', 'G4', 'F4', 'D4']
  const at = [0, 1, 1.5, 3, 4, 5, 5.5]
  const weights = [.88, .72, 1, .75, .88, .64, .97]
  for (const [pass, count] of [3, 5, 7, 7].entries()) {
    const base = pass * 8
    for (let j = 0; j < count; j++) {
      const weight = weights[j] * [.78, .86, .94, 1.09][pass]
      song.play(base + at[j], notes[j], j + 1, (j - 3) * .18, weight, j === 6 ? 1.06 : 1)
    }
    if (pass === 0) continue
    for (const [i, who] of [0, 2, 4, pass === 1 ? 3 : 6].entries()) {
      const level = [.58, .4, .53, .32][i] * (pass === 3 && i === 3 ? .55 : 1)
      song.play(base + i * 2, 'D3', who + 1, (who - 3) * .18, level)
    }
  }
  return song
}

function sevenDropsPulse() {
  // Keep the exact rib performance, including the timing and force draws
  // between passes. Only the accompanying hands get a new pattern.
  const original = sevenDrops()
  const song = score('A-Seven-Drops-Pulse', original.bpm, original.beats, original.seconds)
  song.strokes.push(...original.strokes.filter(hit => hit.type === 'Rib'))
  const random = stream(1101)
  const weight = [.57, .27, .45, .24, .54, .26, .42, .21]
  for (const [pass, swell] of [.73, .85, .96, 1.08].entries()) {
    const last = [2, 4, 6, 6][pass]
    for (const [i, level] of weight.entries()) {
      const who = Math.min(i, last)
      const beat = pass * 8 + i
      // As in Walking Home, let D3's second partial carry the D4 through
      // the last soft tap. There is no extra strike on the rib.
      const hold = beat === 30 ? 3.3 : 1
      const force = level * swell * (beat === 31 ? .45 : 1)
      song.play(beat, i % 2 ? 'tap' : 'D3', who + 1, (who - 3) * .18,
        force, hold, .003 * random())
    }
  }
  return song
}

function callAndAnswer() {
  const song = score('B-Call-and-Answer', 60, 2, 24.5)
  const call = ['A4', 'C5', 'A4', 'G4', 'F4', 'G4', 'D4']
  const reply = ['A4', 'C5', 'D5', 'C5', 'A4', 'G4', 'A4']
  const thirds = [0, 2, 3, 5, 6, 8, 9]
  const random = stream(1095)
  for (let phrase = 0; phrase < 6; phrase++) {
    const both = phrase >= 4, side = both ? 0 : phrase % 2
    const pan = side ? .44 : -.44
    const base = phrase * 4
    for (const [i, note] of (side ? reply : call).entries()) {
      const beat = base + thirds[i] / 3
      const force = [.92, .60, 1, .64, .86, .65, .91][i] * [1, .96, .93, 1.03, .65, .72][phrase]
      const offset = random() * .003
      const hold = i === 6 ? 1.06 : 1
      song.play(beat, note, side + 1, pan, force, hold, offset)
      // In unison, stagger the fingers by one cycle to keep the note strong in mono.
      if (both) song.play(beat, note, 2, .44, force * .96, hold, offset + 1 / hz[note])
    }
    // One shared pulse continues under the two voices.
    for (let n = 0; n < 4; n++) {
      const hand = both ? n % 2 : side
      song.play(base + n, n % 2 ? 'tap' : 'D3', hand + 1, hand ? .44 : -.44,
        n % 2 ? .29 : n === 0 ? .60 : .51)
    }
  }
  return song
}

function walkingHome() {
  const song = score('C-Walking-Home', 84, 4, 23.2)
  // [offset in beats, rib, weight]. The fourth bar has a full beat of melodic rest.
  const rise = [[0, 'D4', .92], [1, 'F4', .77], [2, 'G4', .99]]
  const turn = [[0, 'A4', .98], [1, 'G4', .75], [1.5, 'F4', .64], [2, 'G4', .94]]
  const bars = [
    rise, turn, [[0, 'D4', .89], [1, 'F4', .77], [2, 'G4', .86], [3, 'C5', 1]],
    [[0, 'A4', .92]], rise, turn,
    [[0, 'C5', 1], [1, 'A4', .87], [2, 'G4', .83], [3, 'F4', .69]], [[0, 'D4', 1]],
  ]
  for (const [bar, notes] of bars.entries()) {
    for (const [beat, note, force] of notes) {
      song.play(bar * 4 + beat, note, 1, 0, force, bar === 7 ? 1.08 : bar === 3 ? 1.06 : 1)
    }
    for (const [i, force] of [.55, .205, .46, .19].entries()) {
      const weight = bar === 7 ? [1, .7, .36, .14][i] : 1
      // The last palm reinforces the same D with its second partial under the fading step.
      const sustain = bar === 7 && i === 2 ? 3.1 : 1
      song.play(bar * 4 + i, i % 2 ? 'tap' : 'D3', 1, 0, force * weight, sustain)
    }
  }
  return song
}

// Fixed shell and hand properties, in the order the seven carriers enter.
// Cavity resonance in Hz, wet pad rise in ms, rim brightness, breath,
// and the frequency ratio of the upper wall resonance to the cavity.
const shells = [
  [184, 5.6, .94, .94, 2.72],
  [229, 6.7, .83, 1.10, 3.12],
  [212, 8.3, .69, 1.24, 3.61],
  [241, 4.8, 1.08, .83, 2.98],
  [195, 7.4, .88, 1.12, 3.46],
  [221, 5.3, 1.04, .92, 2.87],
  [175, 7.8, .81, 1.18, 3.13],
]

function closeBy() {
  const song = sevenDropsPulse()
  song.name = 'Seven-Drops-Clay'
  for (const hit of song.strokes) {
    hit.shell = shells[hit.player - 1]
    const pass = Math.floor(hit.beat / 8)
    if (hit.type === 'Rib') {
      // Lean into G on the second pass. Echo that falling pair on F and D.
      hit.force *= [1, .94, .94, 1.02, 1.08, 1.08, 1.09][hit.player - 1]
      if (pass === 1 && hit.player === 5) hit.force *= 1.08
    } else if (hit.type === 'Tap') {
      hit.force *= [.86, .66, .80, .54][Math.floor(hit.beat % 8 / 2)]
    } else if (hit.beat % 8 === 4) {
      hit.force *= .84
    }
  }
  return song
}

function throughSand() {
  const song = score('Seven-Drops-Sand-Clay', 50, 4, 9.8)
  // Take the last full phrase. A soft stroke on the belly travels with
  // each rib. The slow call has no separate pulse.
  for (const hit of closeBy().strokes) {
    if (hit.type !== 'Rib' || hit.beat < 24) continue
    const beat = hit.beat - 24, pan = hit.pan * .25
    const force = hit.force * (hit.note === 'D4' ? .84 : 1)
    song.play(beat, hit.note, hit.player, pan, force, 1.39 * hit.hold)
    song.play(beat, 'D3', hit.player, pan, force * .46, 1.35)
  }
  for (const hit of song.strokes) {
    hit.shell = shells[hit.player - 1]
    hit.far = true
  }
  return song
}

// The air and clay belong to the carrier. Pressure varies a little with
// each touch. The cavity keeps its pitch when the rib changes note.
function wetClay(hit, mode, brush, random) {
  const { f, type, force, hold, shell, far } = hit
  const [body, padMs, brightness, breath, wall] = shell
  const pressure = .90 + .15 * force + .09 * random()
  const pad = padMs * (far ? 2.2 : 1) * (1 + .095 * random()) / (1000 * pressure)
  const cup = body * (1 + .009 * random())
  const edge = brightness * pressure
  if (type === 'Tap') {
    // The pad stays in contact. The cavity exhales under a short rub.
    brush(cup * 1.89, 2.2, .31 * breath, .041, pad * 1.02)
    brush(cup * wall * 1.17, 2.7, .17 * edge, .033, pad * 1.84)
    mode(cup, .42, .046, pad, -.12)
    mode(cup * 1.78, .29, .032, pad * 1.45, .056)
    return
  }
  if (type === 'Palm') {
    mode(f, .99, far ? .188 : .173, pad, .045 * pressure)
    mode(f * 2.001, .53, .102 * hold, pad * 1.19, .027)
    mode(f * 3.004, .35 * edge, far ? .123 : .071, pad * .73, .023)
    mode(cup, .52, .058, pad * .91, -.116, .023)
    brush(cup * 1.67, 2.8, .42 * breath, .032, pad)
    brush(cup * wall, 2, .39 * edge, .016, pad * .64)
    return
  }

  const high = (f - hz.D4) / (hz.D5 - hz.D4)
  const bend = -.082 * pressure + .013 * random()
  const length = .216 * hold * (1.04 - .075 * high) * (1 - .21 * high ** 2)
  // Wet clay damps the bright modes first. The two sides of the rib
  // continue to flex at slightly different rates as the water settles.
  mode(f, .85, length, pad * 1.10, bend)
  // Let the pair beat more slowly over the longer distant decay.
  const split = (far ? 1.38 : 1.85) * brightness
  mode(f + split, .36, length * .92, pad * 1.95, bend * .93)
  // Shell size shifts the wall modes. Let them rise behind the pad.
  const size = (body - 210) / 210
  const bloom = pad * 1.85 + .007
  // D4 is below 300 Hz. Give its octave and twelfth more weight through sand.
  const lowD = far && f === hz.D4
  mode(f * (lowD ? 2.003 : 2.008 + .03 * size), (lowD ? .91 : .56) * edge,
    length * .83, pad * 1.15, bend * .65)
  mode(f * (.704 + .15 * size), .19 * breath, length * .62, bloom, -.045)
  if (lowD) mode(f * 3.004, .61 * edge, .187, pad, -.038)
  else mode(f * (2.57 - .16 * size), .245 * edge, length * .47, bloom * .82, -.038)
  mode(cup, .61, .089, pad * .89, -.15, .026)
  mode(cup * wall, .19 * edge, .042, pad * .86, -.081)
  // Air pushed out of the mouth and grain at the contact surface.
  brush(cup * 1.36, 4, .32 * breath, .092, pad * 2.8)
  brush(f * 1.08, 7, .16 * breath, .125, pad * 1.94)
  brush(cup * wall, 3.4, .37 * breath, .034, pad * 1.33)
  brush(cup * 5.94, 2.5, .21 * edge, .031, pad * 1.03)
  // Keep the mouth breathing as the last vibration dies away.
  brush(cup * .97, 3.8, .178 * breath, length * 1.03, bloom * 1.42)
  brush(f * 1.56, 3, .072 * breath, length * .96, bloom * 1.6)
}

// Small changes in pressure as the water settles. Interpolate between
// irregularly spaced levels so there is no periodic tremolo.
function settleWater(sound, random) {
  let previous = 1
  for (let i = frames(.026); i < sound.length;) {
    const n = frames(.074 + .036 * random())
    const next = 1 + .115 * random()
    for (let j = 0; j < n && i < sound.length; j++, i++) {
      const u = j / n
      sound[i] *= previous + (next - previous) * u * u * (3 - 2 * u)
    }
    previous = next
  }
}

// Modal synthesis. The vibrating tongue, the clay walls and the enclosed air
// start together, but couple to the fingertip and shed energy at different rates.
function jar(hit) {
  const { f, type, force, hold, seed, player } = hit
  const random = stream(seed)
  const palm = type === 'Palm', tap = type === 'Tap'
  const sound = new Float64Array(frames(tap ? .19 : palm && hold === 1 ? 1.1 : 1.8))
  const colour = 1 + .13 * random() + .43 * (force - .8)
  const belly = 201 + 4 * (player % 4) + 2 * random()
  const life = 1 + .062 * random()
  // Each time constant is in seconds. Integrate the pitch offset to avoid
  // a phase jump as the water settles. The modes do not share an envelope.
  function mode(freq, amp, decay, attack, bend = 0, settle = .016) {
    const w = tau * freq / rate
    const rise = exp(-1 / (rate * attack)), loss = exp(-1 / (rate * decay * life))
    const drift = exp(-1 / (rate * settle))
    let phase = .53 * random(), envelope = amp, pad = 1
    const n = Math.min(sound.length, frames(10 * decay))
    for (let i = 0; i < n; i++) {
      sound[i] += sin(phase) * envelope * (1 - pad) ** 2
      phase += w * (1 + bend)
      bend *= drift
      pad *= rise
      envelope *= loss
    }
  }

  // The wet pad excites a broad band of the clay during the first few ms.
  function brush(freq, q, amp, decay, rise = .002) {
    const w = tau * freq / rate, a = sin(w) / (2 * q)
    const drive = sqrt(a) / (1 + a), fb = 2 * cos(w) / (1 + a), damp = (1 - a) / (1 + a)
    let n1 = 0, n2 = 0, y1 = 0, y2 = 0
    const nSamples = Math.min(sound.length, frames(9 * decay))
    for (let i = 0; i < nSamples; i++) {
      const t = i / rate, n = random()
      const y = drive * (n - n2) + fb * y1 - damp * y2
      sound[i] += amp * y * exp(-t / decay) * (1 - exp(-t / rise)) ** 2
      n2 = n1
      n1 = n
      y2 = y1
      y1 = y
    }
  }

  if (hit.shell) {
    wetClay(hit, mode, brush, random)
    if (type === 'Rib') settleWater(sound, random)
  } else if (tap) {
    brush(960 + 75 * random(), 2.4, 1, .016)
    brush(1870, 2.8, .45, .011)
    mode(459 + 24 * random(), .58, .018, .002)
    mode(belly, .28, .028, .003)
  } else if (palm) {
    mode(f, 1, .17, .0055, .05)
    mode(f * 2.001, .56, .102 * hold, .0043, .042)
    mode(f * 3.004, .39, .083, .0035, .035)
    mode(f * 4.12, .17, .043, .003, -.022)
    mode(belly, .61, .055, .004, -.14)
    brush(580, 1.9, .63, .017)
  } else {
    const bend = -.065 - .014 * force + random() * .01
    const length = .213 * hold * (440 / f) ** .09
    // Two faces of the rib flex together. A quieter neighbour beats slowly
    // against the centre. The upper modes put a little clay in the clear note.
    mode(f, .94, length, .005, bend)
    mode(f * 1.0031, .22, length * .86, .011, bend * .81)
    mode(f * 2.002, .39 * colour, .163 * hold, .0052, bend * .57)
    mode(f * 3.011, .18 * colour, .113 * hold, .0041, bend * .49)
    mode(f * 2.67, .109 * colour, .041, .0038, -.045)
    mode(f * 4.17, .10 * colour, .034, .0031, .034)
    mode(f * 5.38, .047 * colour, .023, .0028)
    mode(belly, .54, .074, .004, -.136, .021)
    mode(belly * 3.37, .23, .043, .003, -.11)
    brush(705 + 85 * random(), 3.1, .59, .022)
    brush(1580 + 175 * random(), 2.8, .39 * colour, .015)
  }
  const fade = frames(.04)
  for (let i = 0; i < fade; i++) sound[sound.length - 1 - i] *= .5 - .5 * cos(PI * i / fade)
  return sound
}

// Early reflections from the sand and softer scattered returns from the dune.
// The farthest returns lose their high frequencies. No repeating echo.
function place(hit, capacity) {
  const x = jar(hit)
  if (hit.far) {
    // Two low pass stages soften the impact. Let enough of the middle
    // register through for the call to keep its shape on a small speaker.
    const k = 1 - exp(-tau * 985 / rate)
    let a = 0, b = 0
    for (let i = 0; i < x.length; i++) {
      a += k * (x[i] - a)
      b += k * (a - b)
      x[i] = b
    }
  }
  const length = Math.min(capacity, x.length + frames(.31))
  const stem = new Float32Array(2 * length)
  const random = stream(hit.player * 331)
  const pan = hit.pan + .018 * random()
  function path(time, direction, gain, alpha) {
    const delay = frames(time)
    const angle = PI * (1 + direction) / 4
    const left = hit.force * gain * cos(angle), right = hit.force * gain * sin(angle)
    let air = 0
    const n = Math.min(length - delay, x.length)
    for (let i = 0; i < n; i++) {
      air += alpha * (x[i] - air)
      const j = (delay + i) * 2
      stem[j] += air * left
      stem[j + 1] += air * right
    }
  }
  path(0, pan, 1, .76)
  path(.0065 + random() * .001, pan * .67, .116, .39)
  for (let i = 0; i < 25; i++) {
    const delay = .014 + i * .0116 + random() * .005
    path(delay, .88 * random(), .1 * exp(-delay / .114) * (i % 2 ? -1 : 1), .32 - delay * .8)
  }
  const fade = frames(.059)
  for (let i = 0; i < fade; i++) {
    const gain = .5 - .5 * cos(PI * i / fade)
    stem[stem.length - 2 - 2 * i] *= gain
    stem[stem.length - 1 - 2 * i] *= gain
  }
  return stem
}

// All durations end on a complete 100 ms EBU R128 block.
function meter(input) {
  const result = spawnSync('ffmpeg', [
    '-loglevel', 'error', '-filter_threads', '1', '-f', 'f32le', '-ar', String(rate), '-ac', '2',
    '-i', 'pipe:0', '-af', 'ebur128=metadata=1:peak=true,ametadata=print:file=-', '-f', 'null', '-',
  ], { input, encoding: 'utf8' })
  if (result.error) throw result.error
  if (result.status) throw Error(result.stderr)
  const lines = result.stdout.split('\n')
  function read(key) {
    const prefix = 'lavfi.r128.' + key + '='
    const value = Number(lines.findLast(line => line.startsWith(prefix))?.slice(prefix.length))
    if (!Number.isFinite(value)) throw Error('Missing meter reading for ' + key)
    return value
  }
  return { lufs: read('I'), truePeak: 20 * log10(read('true_peak')) }
}

function encode(pcm) {
  const bytes = Buffer.alloc(44 + pcm.length * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(2, 22)
  bytes.writeUInt32LE(rate, 24)
  bytes.writeUInt32LE(rate * 4, 28)
  bytes.writeUInt16LE(4, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  for (let i = 0; i < pcm.length; i++) {
    if (!Number.isInteger(pcm[i]) || Math.abs(pcm[i]) >= 32767) throw Error('Unsafe PCM level')
    bytes.writeInt16LE(pcm[i], 44 + 2 * i)
  }
  return bytes
}


// In-place radix 2 FFT. A real symmetric filter acts on both channels at
// once when the left and right channels are packed as real and imaginary.
function fft(re, im, inverse = false) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const a = re[i], b = im[i]
      re[i] = re[j]
      im[i] = im[j]
      re[j] = a
      im[j] = b
    }
  }
  for (let width = 2; width <= n; width *= 2) {
    const step = (inverse ? tau : -tau) / width
    const c = cos(step), s = sin(step)
    for (let i = 0; i < n; i += width) {
      let x = 1, y = 0
      for (let a = i; a < i + width / 2; a++) {
        const b = a + width / 2
        const u = x * re[b] - y * im[b], v = x * im[b] + y * re[b]
        re[b] = re[a] - u
        im[b] = im[a] - v
        re[a] += u
        im[a] += v
        const next = c * x - s * y
        y = s * x + c * y
        x = next
      }
    }
  }
}

// Zero the bins below 300 Hz on the whole padded take, preserving phase,
// duration and playback gain. The original WAV retains all its bass.
function above300(samples) {
  const n = 2 ** Math.ceil(Math.log2(samples.length / 2))
  const left = new Float64Array(n), right = new Float64Array(n)
  for (let i = 0; i < samples.length / 2; i++) {
    left[i] = samples[2 * i]
    right[i] = samples[2 * i + 1]
  }
  fft(left, right)
  for (let k = 0; k * rate / n < 300; k++) {
    left[k] = right[k] = 0
    if (k) left[n - k] = right[n - k] = 0
  }
  fft(left, right, true)
  const filtered = new Float32Array(samples.length)
  for (let i = 0; i < samples.length / 2; i++) {
    filtered[2 * i] = left[i] / n
    filtered[2 * i + 1] = right[i] / n
  }
  return filtered
}

// Strongest spectral peak with parabolic interpolation on log power.
// No score frequency is passed to the estimator.
function peakHz(x, start, duration) {
  const n = 16384
  const re = new Float64Array(n), im = new Float64Array(n)
  const size = frames(duration), first = frames(start)
  for (let i = 0; i < size; i++) re[i] = x[first + i] * (.5 - .5 * cos(tau * i / (size - 1)))
  fft(re, im)
  const power = i => re[i] ** 2 + im[i] ** 2
  let k = 1
  for (let i = 2; i < n / 2 - 1; i++) if (power(i) > power(k)) k = i
  const a = log10(power(k - 1)), b = log10(power(k)), c = log10(power(k + 1))
  return (k + .5 * (a - c) / (a - 2 * b + c)) * rate / n
}

// Onsets are the first crossings of 1% of the isolated stroke peak. Read
// the pitch after the initial 60 ms. Muted taps have only a spectral peak.
function measure(hit, song, shift = 0) {
  const { start, stem, beat, written, type, note, player, f } = hit
  const mono = new Float64Array(stem.length / 2)
  let peak = 0
  for (let i = 0; i < mono.length; i++) {
    mono[i] = (stem[2 * i] + stem[2 * i + 1]) / 2
    peak = Math.max(peak, Math.abs(mono[i]))
  }
  const first = mono.findIndex(x => Math.abs(x) >= peak * .01)
  const onset = (start + first) / rate
  const delta = 1000 * (onset - written)
  const pitch = f ? peakHz(mono, .06, .2) : null
  const cents = f ? 1200 * Math.log2(pitch / f) : null
  if (!peak || Math.abs(delta) > 10 || (f && !(Math.abs(cents) <= 10))) {
    throw Error(`Check ${song.name} at beat ${beat} (${note}, ${delta} ms, ${cents} cents)`)
  }
  const bar = Math.floor(beat / song.beats) + 1
  return [bar, +(beat % song.beats + 1).toFixed(4), player, type, f ? note : 'unpitched',
    (written + shift).toFixed(6), (onset + shift).toFixed(6), delta.toFixed(3), f ?? '', pitch?.toFixed(3) ?? '',
    cents?.toFixed(2) ?? '', f ? '' : peakHz(mono, 0, .05).toFixed(1)].join(',')
}

function render(song, { target = -22, save = true } = {}) {
  const { name, seconds, strokes } = song
  const mix = new Float32Array(2 * frames(seconds))
  strokes.sort((a, b) => a.beat - b.beat || a.player - b.player)
  for (const hit of strokes) {
    hit.stem = place(hit, mix.length / 2 - hit.start)
    for (let i = 0; i < hit.stem.length; i++) mix[2 * hit.start + i] += hit.stem[i]
  }
  // Quantize each contribution with one common gain. Integer addition means
  // that the measured stems reconstruct the WAV exactly, including unisons.
  const initial = 10 ** ((target - meter(mix).lufs) / 20)
  // Recheck at listening level in case a quiet gap crossed the R128 gate.
  for (let i = 0; i < mix.length; i++) mix[i] *= initial
  const gain = 32768 * initial * 10 ** ((target - meter(mix).lufs) / 20)
  const pcm = new Int32Array(mix.length)
  for (const { start, stem } of strokes) {
    for (let i = 0; i < stem.length; i++) {
      const sample = round(stem[i] * gain)
      if (!Number.isFinite(sample)) throw Error('Invalid stroke')
      stem[i] = sample
      pcm[2 * start + i] += sample
    }
  }
  let peak = 0
  for (let i = 0; i < pcm.length; i++) {
    mix[i] = pcm[i] / 32768
    peak = Math.max(peak, Math.abs(mix[i]))
  }
  const { lufs, truePeak } = meter(mix)
  console.log(name, seconds, 's', strokes.length, 'strokes', lufs.toFixed(3), 'LUFS',
    truePeak.toFixed(1), 'dBTP', (20 * log10(peak)).toFixed(3), 'dBFS')
  if (Math.abs(lufs - target) > .02 || truePeak > -1) throw Error('Check levels')
  const phone = meter(above300(mix))
  console.log('Above 300 Hz', phone.lufs, 'LUFS')
  if (save) {
    const rows = strokes.map(hit => measure(hit, song))
    writeTake(name, pcm, rows)
  }
  return pcm
}

function writeTake(name, pcm, rows, comparison = false) {
  const columns = 'Bar,Beat,Carrier,Stroke,Note,Written_s,Measured_s,Offset_ms,Written_Hz,Measured_Hz,Cents,Tap_peak_Hz'
  const header = comparison ? 'Take,' + columns : columns
  writeFileSync(join(out, name + '.csv'), [header, ...rows].join('\n') + '\n')
  writeFileSync(join(out, name + '.wav'), encode(pcm))
}

function compare() {
  const original = sevenDropsPulse(), near = closeBy()
  const before = render(original, { save: false })
  const after = render(near)
  // Copy the matched PCM without a second gain pass. Leave one second
  // of zero samples on both channels between the complete performances.
  const start = before.length + 2 * rate
  const both = new Int32Array(start + after.length)
  both.set(before)
  both.set(after, start)
  const shift = start / (2 * rate)
  const rows = [
    ...original.strokes.map(hit => 'Before,' + measure(hit, original)),
    ...near.strokes.map(hit => 'After,' + measure(hit, near, shift)),
  ]
  writeTake('Seven-Drops-Clay-Comparison', both, rows, true)
}

mkdirSync(out, { recursive: true })
if (process.argv[3] === 'seven') {
  compare()
  render(throughSand(), { target: -28 })
} else {
  for (const song of [sevenDropsPulse(), callAndAnswer(), walkingHome()]) render(song)
}
