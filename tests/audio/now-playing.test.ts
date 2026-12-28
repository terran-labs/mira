/** Now playing (#848): the music's title is told once per visit, never on a mute toggle. */
import { describe, expect, it } from 'vitest'
import { GameAudio } from '../../src/audio'
import { musicMuted, muted } from '../../src/audio/params'

function fixture() {
  const told: string[] = []
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    enabled: true, context: { state: 'running' }, score: { worldTitle: 'High Pass' },
    announcedTitle: null, toldTitle: null, onNowPlaying: (title: string) => told.push(title),
  }) as any
  return { audio, told }
}

describe('now playing', () => {
  // Bug caught: a toast on every mute and unmute.
  it('tells the title once, and not again when the music is switched off and on', () => {
    const { audio, told } = fixture()
    try {
      audio.syncNowPlaying(); audio.syncNowPlaying()
      musicMuted.value = true; audio.syncNowPlaying()
      expect(audio.nowPlaying).toBeNull()
      musicMuted.value = false; audio.syncNowPlaying()
      muted.value = true; audio.syncNowPlaying(); muted.value = false; audio.syncNowPlaying()
      expect(told).toEqual(['High Pass'])
      audio.score = { worldTitle: 'Glass Cavern' }; audio.syncNowPlaying()
      expect(told).toEqual(['High Pass', 'Glass Cavern'])
    } finally { musicMuted.value = musicMuted.def.default; muted.value = muted.def.default }
  })
  // Bug caught: the title shown once per session, so Alpine, lobby, Alpine stayed silent the second time.
  it('tells the title again on a new visit after returning to the lobby', () => {
    const { audio, told } = fixture()
    audio.syncNowPlaying()
    audio.enabled = false; audio.setLobbyVisible(true)
    audio.syncNowPlaying()
    expect(told).toEqual(['High Pass'])
    audio.enabled = true; audio.setLobbyVisible(false); audio.syncNowPlaying(); audio.syncNowPlaying()
    expect(told).toEqual(['High Pass', 'High Pass'])
  })
  // Bug caught: a title shown before any sound can play, on a reload ahead of the first tap.
  it('waits for the audio to run', () => {
    const { audio, told } = fixture()
    audio.context.state = 'suspended'; audio.syncNowPlaying()
    expect(told).toEqual([])
    audio.context.state = 'running'; audio.syncNowPlaying()
    expect(told).toEqual(['High Pass'])
  })
})
