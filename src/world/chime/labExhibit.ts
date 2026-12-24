/**
 * The Chime ash plate in the laboratory (issue 1095): one plate on the stage and a test voice.
 *
 * The note, the chord built on it and the glass are settings beside the exhibit. The plate takes
 * the same input here as in the world, plain frequencies, so what the laboratory shows is what a
 * song will write. The test tone is the laboratory's alone: the world's plates are silent until
 * the song engine sings them.
 */
import * as THREE from 'three/webgpu'
import { audioContext } from '../../audio/unlock'
import type { Exhibit, Model } from '../../dev/theLab/types'
import { MAX_NOTES, pitchOf, plateTuning, type PlateNote } from './figure'
import { PLATE_HALF, buildPlateGeometry, createChimeLook, type ChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeLabChord, chimeLabNote, chimeLabTone, chimePlateLook, chimePlateTilt } from './params'
import { AshPlate } from './plate'

/** Semitones above the note that each chord setting adds. */
const CHORDS: readonly (readonly number[])[] = [[0], [0, 4], [0, 7], [0, 4, 7]]

/** The notes the laboratory's settings ask for now. A note below 0 is silence. */
export function labNotes(): PlateNote[] {
  const note = Math.round(Number(chimeLabNote.value))
  if (!Number.isFinite(note) || note < 0) return []
  const chord = CHORDS[Math.min(CHORDS.length - 1, Math.max(0, Math.round(Number(chimeLabChord.value)) || 0))]
  return chord.map(step => ({ hz: pitchOf(note + step), gain: 1 }))
}

/**
 * A small glass tone for the notes on the plate: a sine with one high, quiet partial each, eased
 * in and out. It plays only once the page's sound has been started by the visitor.
 */
class GlassTone {
  private context: AudioContext | undefined
  private out: GainNode | undefined
  private readonly voices: { body: OscillatorNode; ring: OscillatorNode; gain: GainNode }[] = []

  set(notes: readonly PlateNote[]): void {
    const context = audioContext()
    if (!context || context.state !== 'running') return
    if (context !== this.context) {
      this.stop()
      this.context = context
      this.out = context.createGain()
      this.out.gain.value = 0.07
      this.out.connect(context.destination)
      for (let i = 0; i < MAX_NOTES; i++) {
        const body = context.createOscillator(), ring = context.createOscillator(), gain = context.createGain(), ringGain = context.createGain()
        body.type = ring.type = 'sine'
        gain.gain.value = 0
        ringGain.gain.value = 0.18
        body.connect(gain)
        ring.connect(ringGain).connect(gain)
        gain.connect(this.out)
        body.start(); ring.start()
        this.voices.push({ body, ring, gain })
      }
    }
    const now = context.currentTime
    this.voices.forEach((voice, i) => {
      const note = notes[i]
      if (note && Number.isFinite(note.hz) && note.hz > 0) {
        voice.body.frequency.setTargetAtTime(note.hz, now, 0.02)
        // A glass rim's second partial sits a little under three times its first.
        voice.ring.frequency.setTargetAtTime(Math.min(note.hz * 2.76, context.sampleRate * 0.45), now, 0.02)
        voice.gain.gain.setTargetAtTime(Math.min(1, Math.max(0, note.gain)) / Math.max(1, notes.length), now, 0.12)
      } else voice.gain.gain.setTargetAtTime(0, now, 0.25)
    })
  }

  stop(): void {
    for (const voice of this.voices) {
      try { voice.body.stop(); voice.ring.stop() } catch { /* already stopped with its context */ }
      voice.gain.disconnect()
    }
    this.voices.length = 0
    this.out?.disconnect()
    this.out = undefined
    this.context = undefined
  }
}

function build(): Model {
  const object = new THREE.Group()
  const tone = new GlassTone()
  let look: ChimeLook | null = null
  let geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry } | null = null
  let plate: AshPlate | null = null
  let builtLook = NaN, builtTilt = NaN
  let time = 0
  const drop = (): void => {
    plate?.dispose()
    geometries?.near.dispose()
    geometries?.far.dispose()
    look?.dispose()
    plate = null; geometries = null; look = null
  }
  const raise = (): void => {
    drop()
    builtLook = Number(chimePlateLook.value)
    builtTilt = Number(chimePlateTilt.value)
    const tilt = (Math.min(45, Math.max(0, builtTilt || 0)) * Math.PI) / 180
    look = createChimeLook(builtLook, false)
    geometries = { near: buildPlateGeometry('near', tilt), far: buildPlateGeometry('far', tilt) }
    plate = new AshPlate(look, plateTuning(1), geometries, tilt, 0)
    object.add(plate.group)
  }
  const update = (dt: number): void => {
    time += Number.isFinite(dt) && dt > 0 ? dt : 0
    if (Number(chimePlateLook.value) !== builtLook || Number(chimePlateTilt.value) !== builtTilt) raise()
    if (!plate || !look) return
    const notes = labNotes()
    plate.setNotes(notes, time)
    look.setFrame(Number(chimeGlow.value), time)
    plate.update({ now: time, grains: Number(chimeAshGrains.value) || 0, fade: 1, near: true })
    tone.set(chimeLabTone.value ? notes : [])
  }
  raise()
  update(0)
  return { object, radius: PLATE_HALF * 1.6, update, dispose() { tone.stop(); drop() } }
}

export const exhibits: Exhibit[] = [{
  id: 'chime-ash-plate',
  label: 'Chime ash plate',
  category: 'Structures',
  parameters: [
    chimeLabNote.def.id, chimeLabChord.def.id, chimeLabTone.def.id, chimePlateLook.def.id,
    chimePlateTilt.def.id, chimeGlow.def.id, chimeAshGrains.def.id,
  ],
  build,
}]
