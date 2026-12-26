import { expect, it, vi } from 'vitest'
import { callFriends, command, rankedActions, settingWords } from '../../src/ui/searchVocabulary'
import { rankSpotlightResults } from '../../src/ui/galaxy/LobbySpotlight'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'

it.each([
  ['phone-home', 'alien|aliens|ufo|saucer|flying saucer|mothership|abduct|ET|E.T.|friends|call friends|spaceship|summon|extraterrestrial|beam'],
  ['vehicles', 'garage|truck|switch vehicle|car'], ['jet', 'airplane|plane|fly|wings|aircraft'],
  ['hovercraft', 'boat|float|ufo|glide'], ['buggy-syn3h', 'dune buggy'], ['cyber', 'ev|cybertruck|tracks|pickup'],
  ['omega', 'suv|hummer|4x4|offroad'], ['behemoth', 'monster truck|lifted'], ['leviathan', '6x6|six wheel'],
  ['standard', 'stock'], ['palette', 'paint|livery|skin|color'], ['randomize', 'random paint'],
  ['flip', 'unstuck|upside down|rollover|recover'], ['zorb', 'bubble|shield|hamster ball'], ['horn', 'honk|beep'],
  ['roof', 'sunroof|convertible'], ['crab', 'sideways|diagonal'], ['bungee', 'tow|rope|pull|grapple'],
  ['yoink', 'fling'], ['daydream', 'autopilot|cinematic|cruise'], ['pause', 'menu'],
  ['photo', 'camera|free cam|freecam|drone|selfie'], ['shot', 'picture|snap|capture'],
  ['ultrashot', '4k|high res|hd photo'], ['bugshot', 'report bug|bug|feedback|issue'],
  ['explore', 'free roam|sandbox|chill'], ['tag', 'laser|chase|plasma tag'], ['king of the hill', 'koth|hill|arena|crown'],
  ['race', 'race|racing|time trial'], ['fullscreen', 'full screen|f11|maximize'], ['music', 'songs|radio|soundtrack'],
  ['audio', 'mute|unmute|quiet|silence'], ['invite', 'qr|coop|link|multiplayer'], ['chat', 'message|talk|say'],
  ['leave', 'exit|home|lobby|galaxy|main menu'], ['about', 'welcome|keys|controls|how to play'],
])('maps player terms to %s', (id, queries) => {
  const run = vi.fn()
  const action = command(id, 'Example', run)
  for (const q of queries.split('|')) {
    expect(rankedActions([action], q), q).toEqual([action])
    action.activate()
  }
  expect(run).toHaveBeenCalledTimes(queries.split('|').length)
})

it('prefers an exact title, then a prefix, with stable ties for UFO and no incidental fragments', () => {
  const hover = command('hovercraft', 'Hovercraft', vi.fn())
  const exact = command('exact', 'UFO', vi.fn()), prefix = command('prefix', 'UFO settings', vi.fn())
  const actions = [callFriends, hover, prefix, exact, command('audio', 'Mute audio', vi.fn())]
  expect(rankedActions(actions, ' UFO ')).toEqual([exact, prefix, callFriends, hover])
  for (const query of ['', 'a', 'it', 'on', 'ho', 'fr', 'eternal', 'net', 'flower', '...'])
    expect(rankedActions(actions, query), query).toEqual([])
})

it.each([
  ['sky.aurora', 'northern lights'], ['sky.meteors', 'shooting stars'], ['hud.glass', 'holodeck'],
  ['frame-cap', 'fps'], ['quality', 'lag'], ['sun.timeOfDay', 'sunrise'], ['weather.storminess', 'snow'],
  ['weather.fogDensity', 'mist'], ['weather.cloudCoverage', 'clouds'], ['terrain.treeCover', 'redwoods'],
])('includes %s in setting searches', (id, query) => {
  const item = { id, label: 'Setting', detail: 'World' }
  expect(settingWords(id)).toContain(query)
  expect(rankSpotlightResults([item], query)).toEqual([item])
  for (const short of ['a', 'it', 'on']) expect(rankSpotlightResults([item], short)).toEqual([])
})

it('tracks existing animals by alternate names and prefers the named species over its nearer relative', () => {
  const from = { x: 0, z: 0 }
  const animals = creatureFinds([visit => {
    visit(1, 0, 0, 1, 0, 'foot', 'Bigfoot', undefined, 0)
    visit(80, 0, 0, 1, 0, 'yeti', 'Yeti', undefined, 0)
    visit(30, 0, 0, 1, 0, 'gecko', 'Space gecko', undefined, 0)
  }], from, 2048)
  for (const [query, name] of [['sasquatch', 'Bigfoot'], ['abominable', 'Bigfoot'], ['yeti', 'Yeti'], ['lizard', 'Space gecko']])
    expect(searchFinds(animals, query, from, 2048)[0]?.name, query).toBe(name)
})
