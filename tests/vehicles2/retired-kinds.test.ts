/**
 * The Mars Explorer buggy ('buggy-classic') was retired on 15 November 2026. Its name is still
 * in saved lobby choices, shared links, resume snapshots and the hello of older clients, and
 * every one of those must come up as the Mira buggy: no crash, no blank vehicle.
 */
import {existsSync,readFileSync,readdirSync} from 'node:fs'
import {beforeAll,describe,expect,it} from 'vitest'
import * as T from 'three/webgpu'
import {initPhysics} from '../../src/core/physics'
import {TANK_AVAILABLE,VEHICLE_KINDS,canonicalVehicleKind,createVehicle,isVehicleAvailable,type VehicleKind} from '../../src/vehicles'
import {MiraBuggy} from '../../src/vehicles/MiraBuggy'
import {sanitizeVehicleChoice} from '../../src/ui/VehicleChoice'
import {parseResume,prepareResume,type ResumeSnapshot} from '../../src/core/resume'
import {VEHICLE_KINDS as WIRE_KINDS} from '../../shared/protocol'
import {harness} from './harness'
beforeAll(initPhysics)
const root=new URL('../../',import.meta.url)

describe('the retired classic buggy',()=>{
 it('is not offered: not in the registry, not in the lobby, not in the bots pool',()=>{
  // The Cyber and Omega trucks are listed as buildable whether or not their preview offers them (issues 450, 451).
  expect(VEHICLE_KINDS.map(v=>v.kind)).toEqual(['buggy','jet','hovercraft',...(TANK_AVAILABLE?['tank']:[]),'cyber','omega','rey'])
  expect(readFileSync(new URL('src/ui/Shell.ts',root),'utf8')).not.toContain('value="buggy-classic"')
  // Bots are built by createVehicle, which cannot build one (next test); the pool does not name it either.
  expect(readFileSync(new URL('src/bots/BotManager.ts',root),'utf8')).not.toContain('classic')
 })
 it('builds the Mira buggy for an old link, an old client and an unknown kind',()=>{
  const h=harness()
  for(const kind of ['buggy-classic','some-future-kind',''] as unknown as VehicleKind[]){
   const v=createVehicle(h.game,h.terrain,kind,new T.Vector3(0,2,0),0)
   expect(v,String(kind)).toBeInstanceOf(MiraBuggy);expect(v.kind).toBe('buggy')
   // It drives: nothing about the retired name leaves it inert.
   v.isLocal=false;v.input.y=1;h.step(v,240)
   expect(Math.hypot(v.body.linvel().x,v.body.linvel().z),String(kind)).toBeGreaterThan(3)
   v.dispose()
  }
  h.world.free()
 })
 it('names the kind that will really be built',()=>{
  expect(canonicalVehicleKind('buggy-classic')).toBe('buggy');expect(canonicalVehicleKind('buggy-syn3h')).toBe('buggy')
  expect(canonicalVehicleKind(null)).toBe('buggy');expect(canonicalVehicleKind('nonsense')).toBe('buggy')
  // A kind in preview that is not offered is drawn as the buggy, like a hidden one.
  for(const kind of VEHICLE_KINDS.map(v=>v.kind))expect(canonicalVehicleKind(kind)).toBe(isVehicleAvailable(kind)?kind:'buggy')
 })
 it('is still a legal kind on the wire, so a release 5 client in the room is not rejected',()=>{
  expect(WIRE_KINDS).toContain('buggy-classic')
 })
 it('turns a saved lobby choice into the Mira buggy and keeps the colours',()=>{
  expect(sanitizeVehicleChoice({vehicleKind:'buggy-classic' as never,bodyColor:'#123456',accentColor:'#abcdef'})).toEqual({vehicleKind:'buggy-syn3h',bodyColor:'#123456',accentColor:'#abcdef'})
 })
 it('resumes a snapshot that names it, with or without the old vehicle in the link',()=>{
  const snapshot:ResumeSnapshot={version:1,savedAt:Date.now(),room:'lobby',seed:1,wasHost:false,world:{},kind:'buggy-classic' as never,colors:{body:'#123456',accent:'#abcdef'},p:[10,12,20],q:[0,0,0,1],v:[1,2,3],w:[0,0,0],wingsOpen:false,special:false,cameraMode:2,timeOfDay:10}
  const raw=JSON.stringify(snapshot),storage={getItem:()=>raw}
  expect(parseResume(raw,'lobby',1)?.p).toEqual([10,12,20])
  for(const query of ['','vehicle=buggy-classic','vehicle=buggy','vehicle=buggy-syn3h'])expect(prepareResume(new URLSearchParams(query),storage)?.p,query).toEqual([10,12,20])
  expect(prepareResume(new URLSearchParams('vehicle=jet'),storage)).toBeNull()
 })
 it('ships no unapproved model files: only owner-authorized Cyber/Omega geometry GLBs may live under public/',()=>{
  // Everything under public/ is copied into the build as is. Retired original models stay source
  // material in tools/models. Only owner-authorized geometry-only Cyber/Omega GLBs (8 Dec 2026;
  // zero-texture invariant held by tests/ops/runtime-assets.test.ts) are permitted under public/.
  const walk=(dir:URL):string[]=>existsSync(dir)?readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(new URL(`${e.name}/`,dir)):[new URL(e.name,dir).pathname]):[]
  const allowed=/\/public\/models\/vehicles\/(?:cyber-(?:delta-(?:behemoth|tracks|leviathan)|wheel-track)|omega-delta-(?:offroad|tracks|6x6))\.glb$/
  expect(walk(new URL('public/',root)).filter(f=>/\.(glb|gltf|fbx|obj|blend|bin)$/i.test(f)&&!allowed.test(f))).toEqual([])
 })
})
