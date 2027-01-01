// The game's mix and its singers (#1087, #1095). Bugs these catch: a Chime that never sounds, or
// sounds in the lobby or under water; voices built in a world that has no singer; the music
// dipping twice, or rocking every frame, when two kinds of singer are near; a voice left running
// after the mix is torn down.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { songVolume } from '../../src/audio/song/params'
import { chimeStage, ChimePart } from '../../src/audio/song/chimeStage'
import { YETI } from '../../src/audio/song/people'
import { songStage } from '../../src/audio/song/stage'

const built = vi.hoisted(() => ({ chime: [] as any[], yeti: [] as any[] }))
vi.mock('../../src/audio/song/ChimeSong', () => ({
  ChimeSong: class { nearby = false; update = vi.fn(); dispose = vi.fn(); constructor(...args: unknown[]) { Object.assign(this, { args }); built.chime.push(this) } },
}))
vi.mock('../../src/audio/song/SongVoice', async original => ({
  ...await original<object>(),
  SongVoice: class { nearby = false; update = vi.fn(); dispose = vi.fn(); constructor() { built.yeti.push(this) } },
}))

const context = { currentTime: 1 } as AudioContext, ambient = { disconnect() {} } as unknown as GainNode
const part = new ChimePart(982014, 2)
const fire = { id: 1, tribeSeed: 7, phase: 0, fire: { x: 0, y: 0, z: 0 }, burning: true, singers: [{ x: 0, y: 0, z: 0, size: 1, seated: true }] }

function game() {
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('requestIdleCallback', () => 1)
  vi.stubGlobal('cancelIdleCallback', () => {})
  const audio = new GameAudio(new PerspectiveCamera())
  audio['context'] = context
  audio['ambientBus'] = ambient
  audio.enabled = true
  const dip = vi.spyOn(audio as any, 'followFireSong').mockImplementation(() => {})
  return { audio, dip, frame: (submerged = 0) => audio['updateSingers'](1, submerged, .5) }
}

afterEach(() => {
  chimeStage.part = undefined
  songStage.clear()
  params.set(songVolume.def.id, songVolume.def.default)
  built.chime.length = built.yeti.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('singers in the mix', () => {
  it('builds the Chime once, on the bus that steps back for speech, when one can be heard', () => {
    const { audio, frame } = game()
    frame()
    expect(built.chime).toHaveLength(0)
    part.publish(4, 0, 0)
    frame(1)
    params.set(songVolume.def.id, 0)
    frame()
    expect(built.chime).toHaveLength(0)
    params.set(songVolume.def.id, 1)
    audio.motion.throttle = -.6
    frame(); frame()
    expect(built.chime).toHaveLength(1)
    expect(built.chime[0].args).toEqual([context, ambient])
    const call = built.chime[0].update.mock.lastCall
    expect(call[0]).toBe(audio['position'])
    expect(call[1]).toBe(true)
    expect(call.at(-1)).toBe(-.6)
    expect(built.yeti).toHaveLength(0)
  })

  it('tells it to be quiet under water and in the lobby', () => {
    const { audio, frame } = game()
    part.publish(4, 0, 0)
    frame()
    frame(1)
    expect(built.chime[0].update.mock.lastCall[1]).toBe(false)
    frame()
    expect(built.chime[0].update.mock.lastCall[1]).toBe(true)
    audio.enabled = false
    audio['clearWorldStateForLobby']()
    expect(built.chime[0].update.mock.lastCall[1]).toBe(false)
  })

  it('keeps the Yeti fire available to the crackle without ever building the humming, drone or pulse graph', () => {
    const { audio, frame } = game()
    songStage.setCircles([{ ...fire, people: YETI }])
    frame()
    expect(songStage.circles[0].burning).toBe(true)
    expect(built.yeti).toHaveLength(0)
    expect(audio['harp']).toBeUndefined()
    expect(audio['drum']).toBeUndefined()
  })

  it('dips the music once a frame when either singer is near', () => {
    const { dip, frame } = game()
    part.publish(4, 0, 0)
    songStage.setCircles([{ ...fire, people: { ...YETI, id: 'vocal-fixture' } }])
    frame()
    for (const [chime, yeti] of [[true, false], [false, true], [true, true], [false, false]]) {
      built.chime[0].nearby = chime
      built.yeti[0].nearby = yeti
      dip.mockClear()
      frame()
      expect(dip.mock.calls).toEqual([[1, chime || yeti]])
    }
  })

  it('lets go of the voice with the rest of the mix', () => {
    const { audio, frame } = game()
    part.publish(4, 0, 0)
    frame()
    audio['world'] = { dispose() {} } as never
    audio['dropGraph']()
    expect(built.chime[0].dispose).toHaveBeenCalledOnce()
    expect(audio['chime']).toBeUndefined()
  })
})
