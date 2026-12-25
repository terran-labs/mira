/**
 * Nearby voices follow water and caves, when the player asks for it (#868). The bugs: the Everyone
 * channel muffled with them, a voice that a pause silences because it now passes through the
 * game's own output, a voice that stays muffled after the setting is switched off, and any change
 * at all for a player who never touched the setting.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, voiceWorld } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import type { VoiceChannel } from '../../shared/voice'

const param = (value = 1) => ({ value, setTargetAtTime(v: number) { this.value = v }, setValueAtTime(v: number) { this.value = v }, cancelScheduledValues() {} })
interface Node { name: string; to: Set<Node>; frequency?: { value: number } }

function rig() {
  vi.stubGlobal('Audio', class { muted = false; srcObject: unknown = null; play() { return Promise.resolve() } pause() {} })
  const context: Record<string, unknown> = { currentTime: 1, state: 'running', sampleRate: 48_000 }
  const node = (name: string, extra: object = {}): Node => ({
    name, to: new Set<Node>(), context, gain: param(),
    connect(to: Node) { this.to.add(to); return to }, disconnect() { this.to.clear() }, ...extra,
  } as Node)
  const source = node('source')
  Object.assign(context, {
    createMediaStreamSource: () => source,
    createGain: () => node('gain'), createAnalyser: () => node('meter', { fftSize: 256 }),
    createPanner: () => node('panner', { positionX: param(), positionY: param(), positionZ: param() }),
    createBiquadFilter: () => node('water', { frequency: param(20_000), Q: param() }),
  })
  const out = node('out'), cave = node('cave'), speechBus = node('speechBus'), speechNear = node('speechNear')
  speechBus.to.add(out)
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, speechBus, speechNear, speechCount: 0, submergeDepth: 0, submerge: node('worldWater', { frequency: param(20_000), Q: param() }),
    cavernAcoustics: { input: cave }, position: { x: 0, y: 0, z: 0 }, paused: false,
  }) as GameAudio
  const inner = audio as unknown as { submergeDepth: number; routeSpeech(): void; sink(depth: number, now: number): void }
  const set = (on: boolean) => { params.set(voiceWorld.def.id, on); inner.routeSpeech() }
  set(false)
  const voice = audio.attachSpeech({} as MediaStream)!
  /** The nodes on a voice's way out, and whether it also reaches the cave. */
  const way = (channel: VoiceChannel) => {
    voice.position({ x: 1, y: 0, z: 0 }, channel)
    const seen = new Set<Node>(), walk = (n: Node) => { if (seen.has(n)) return; seen.add(n); n.to.forEach(walk) }
    walk(source)
    return { heard: seen.has(out), cave: seen.has(cave), water: [...seen].find(n => n.name === 'water') }
  }
  return { set, way, sink: (depth: number) => { inner.submergeDepth = depth; inner.sink(depth, 1) } }
}

afterEach(() => { params.set(voiceWorld.def.id, voiceWorld.def.default); vi.unstubAllGlobals() })

describe('Nearby voices in water and caves', () => {
  it('leaves every voice alone until the player asks', () => {
    expect(voiceWorld.def.default).toBe(false)
    const { way, sink } = rig()
    sink(1)
    for (const channel of ['spatial', 'global'] as const) expect(way(channel)).toEqual({ heard: true, cave: false, water: undefined })
  })

  it('muffles Nearby with the depth and lets it ring, on a way out that a pause does not fade', () => {
    const { set, way, sink } = rig()
    set(true)
    const above = way('spatial')
    expect(above.heard && above.cave).toBe(true) // the rig's only way out is the speech bus, not the game's master
    const open = above.water!.frequency!.value
    sink(1)
    expect(above.water!.frequency!.value).toBeLessThan(open / 4)
    sink(0)
    expect(above.water!.frequency!.value).toBe(open)
  })

  it('keeps Everyone clear with the setting on, and clears Nearby again when it is switched off', () => {
    const { set, way, sink } = rig()
    set(true); sink(1)
    expect(way('global')).toEqual({ heard: true, cave: false, water: undefined })
    set(false)
    expect(way('spatial')).toEqual({ heard: true, cave: false, water: undefined })
  })

  it('is muffled at once when the setting is switched on under water', () => {
    const { set, way, sink } = rig()
    sink(1)
    set(true)
    expect(way('spatial').water!.frequency!.value).toBeLessThan(5_000)
  })
})
