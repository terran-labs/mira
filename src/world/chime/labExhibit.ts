/**
 * The ash plate takes the visitor's notes. Each court drum takes the
 * pitch of its singer. Both use the same ash and glass as the world.
 */
import * as THREE from 'three/webgpu'
import { audioContext } from '../../audio/unlock'
import type { Exhibit, Model } from '../../dev/theLab/types'
import { MAX_NOTES, pitchOf, plateTuning, wordFor, type PlateNote } from './figure'
import { choirChord } from './choir'
import type { DrumVoice } from './drum'
import { PLATE_HALF, buildPlateGeometry, createChimeLook } from './look'
import { chimeAshGrains, chimeGlow, chimeLabChord, chimeLabNote, chimeLabTone } from './params'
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

function plateStand(drum?: DrumVoice): Model {
  const object = new THREE.Group()
  const tone = new GlassTone()
  const look = createChimeLook(false)
  const geometries = { near: buildPlateGeometry('near'), far: buildPlateGeometry('far') }
  const plate = new AshPlate(look, { ...plateTuning(1), drum }, geometries, 0)
  object.add(plate.group)
  let time = 0
  const update = (dt: number): void => {
    time += Number.isFinite(dt) && dt > 0 ? dt : 0
    const notes = drum ? [{ hz: drum.pitch, gain: 1 }] : labNotes()
    plate.setNotes(notes, time)
    look.setFrame(Number(chimeGlow.value), time)
    plate.update({ now: time, grains: Number(chimeAshGrains.value) || 0, fade: 1, near: true })
    tone.set(chimeLabTone.value ? notes : [])
  }
  update(0)
  return { object, radius: PLATE_HALF * 1.6, update, dispose() { tone.stop(); plate.dispose(); geometries.near.dispose(); geometries.far.dispose(); look.dispose() } }
}

export const exhibits: Exhibit[] = [{
  id: 'chime-ash-plate',
  label: 'Chime ash plate',
  category: 'Structures',
  parameters: [
    chimeLabNote.def.id, chimeLabChord.def.id, chimeLabTone.def.id,
    chimeGlow.def.id, chimeAshGrains.def.id,
  ],
  build: () => plateStand(),
}, {
  id: 'chime-court-drums',
  label: 'Chime court drums',
  category: 'Structures',
  single: true,
  parameters: [chimeLabTone.def.id, chimeGlow.def.id, chimeAshGrains.def.id],
  build() {
    const pitches = choirChord(wordFor(1))
    const options = ['Low', 'Middle', 'High'].map(label => ({ label, value: label.toLowerCase() }))
    const drum = { index: 2, pitch: pitches[2] }
    const model = plateStand(drum)
    model.choices = () => [{
      id: 'drum', label: 'Drum', options, value: options[drum.index].value,
      set(value) {
        const index = options.findIndex(option => option.value === value)
        if (index >= 0) { drum.index = index; drum.pitch = pitches[index] }
      },
    }]
    return model
  },
}]
