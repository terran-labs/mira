import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'
import { callFriends, command, rankedActions, settingWords, type SearchAction } from '../../src/ui/searchVocabulary'
import { rankSpotlightResults } from '../../src/ui/galaxy/LobbySpotlight'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'

afterEach(() => vi.unstubAllGlobals())

it('offers commands for the current scene and runs the registered control behind each one', () => {
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', { documentElement: {} })
  const switchVehicle = vi.fn(), askExit = vi.fn(), openJoin = vi.fn(), openPortalFromSearch = vi.fn()
  const requestPause = vi.fn(), takeShot = vi.fn(), select = vi.fn()
  const activate = vi.fn()
  const shell = Object.assign(Object.create(Shell.prototype), {
    galaxy: { activate }, galaxyWorlds: [
      { id: 'ares', recipe: 'ares', label: 'Mars' },
      { id: 'volcanic', recipe: 'volcanic', label: 'Fire' },
      { id: 'ice', recipe: 'ice', label: 'Glacial', forming: true },
    ],
    started: true, menuVisible: false, switchVehicle, askExit, openJoin, openPortalFromSearch,
    requestPause, takeShot, userPaused: true,
    gearSource: () => ({ list: () => ['bungee'], select }),
  }) as { searchCommands(): SearchAction[]; menuVisible: boolean }
  const actions = shell.searchCommands()
  const first = (q: string) => rankedActions(actions, q)[0]
  for (const q of ['help', 'controls', 'keys', 'keybinds', 'shortcuts', 'how to play', 'manual', 'guide'])
    expect(first(q).label).toBe('Help & Controls')
  for (const q of ['T', 'scope', 'snipe zoom', 'quick ride']) expect(first(q).detail).toContain('Hold T')
  expect(first('ufo')).toBe(callFriends)
  expect(first('friends')).toBe(callFriends)
  expect(rankedActions(actions, 'badlands')).toEqual([])
  expect(first('fly').id).toBe('jet')
  first('airplane').activate()
  expect(switchVehicle).toHaveBeenCalledWith('jet')
  first('tow').activate()
  expect(select).toHaveBeenCalledWith('bungee')
  first('4K').activate()
  expect(requestPause).toHaveBeenCalledOnce()
  expect(takeShot).toHaveBeenCalledWith('ultrashot')
  first('exit').activate()
  expect(askExit).toHaveBeenCalledOnce()
  first('QR').activate()
  expect(openJoin).toHaveBeenCalledOnce()
  first('admin').activate()
  expect(openPortalFromSearch).toHaveBeenCalledOnce()
  for (const q of ['a', 'it', 'on', 'zxqv']) expect(rankedActions(actions, q)).toEqual([])
  shell.menuVisible = true
  const lobby = shell.searchCommands()
  for (const q of ['alien', 'plane', 'leave', 'photo']) expect(rankedActions(lobby, q)).toEqual([])
  expect(rankedActions(lobby, 'creator')[0].id).toBe('creator-portal')
  expect(rankedActions(lobby, 'friends')[0].id).toBe('invite')
  expect(rankedActions(lobby, 'glacial')).toEqual([])
  rankedActions(lobby, 'badlands')[0].activate()
  expect(activate).toHaveBeenCalledWith('ares')
  rankedActions(lobby, 'obsidian')[0].activate()
  expect(activate).toHaveBeenCalledWith('volcanic')
})

it.each([
  ['phone-home', 'alien|aliens|ufo|saucer|flying saucer|mothership|abduct|ET|E.T.|friends|call friends|spaceship|summon|extraterrestrial|beam'],
  ['vehicles', 'garage|truck|switch vehicle|car'], ['jet', 'airplane|plane|fly|wings|aircraft'],
  ['hovercraft', 'boat|float|ufo|glide'], ['buggy-syn3h', 'dune buggy'], ['cyber', 'ev|cybertruck|tracks|pickup'],
  ['omega', 'suv|hummer|4x4|offroad'], ['behemoth', 'monster truck|lifted'], ['leviathan', '6x6|six wheel'],
  ['standard', 'stock'], ['palette', 'paint|livery|skin|color'], ['randomize', 'random paint'],
  ['rocketman', 'rocket|rocket man|cold gas|thrusters|standard|stock'],
  ['flip', 'unstuck|upside down|rollover|recover'], ['zorb', 'bubble|shield|hamster ball'], ['horn', 'h|horn key|honk|beep'],
  ['roof', 'sunroof|convertible'], ['crab', 'sideways|diagonal'], ['bungee', 'tow|rope|pull|grapple'],
  ['yoink', 'fling'], ['daydream', 'autopilot|cinematic|cruise'], ['pause', 'menu'],
  ['photo', 'camera|free cam|freecam|drone|selfie'], ['shot', 'picture|snap|capture'],
  ['ultrashot', '4k|high res|hd photo'], ['bugshot', 'report bug|bug|feedback|issue'],
  ['explore', 'free roam|sandbox|chill'], ['tag', 'laser|chase|plasma tag'], ['king of the hill', 'koth|hill|arena|crown'],
  ['race', 'race|racing|time trial'], ['fullscreen', 'full screen|f11|maximize'], ['music', 'songs|radio|soundtrack'],
  ['audio', 'mute|unmute|quiet|silence'], ['invite', 'qr|coop|link|multiplayer'], ['chat', 'message|talk|say'],
  ['leave', 'exit|home|lobby|galaxy|main menu'], ['about', 'welcome|about'], ['help', 'help|keys|controls|how to play|guide|shortcuts|keybinds|manual'],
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
  expect(searchFinds(animals, 'friends', from, 2048)).toEqual([])
  for (const [query, name] of [['sasquatch', 'Bigfoot'], ['abominable', 'Bigfoot'], ['yeti', 'Yeti'], ['lizard', 'Space gecko']])
    expect(searchFinds(animals, query, from, 2048)[0]?.name, query).toBe(name)
})
