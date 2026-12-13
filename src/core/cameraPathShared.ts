/**
 * The few parts of scripted camera paths (CameraPath.ts, issue 535) every page loads: the
 * clearance parameter, so it is on the registry to tune before any path plays, and the bot list
 * BotManager registers so a path can follow bots. CameraPath.ts itself, the parser and player, is
 * loaded only when a path first plays (ChaseCamera.playPath), so filming costs players nothing at
 * startup.
 */
import type * as THREE from 'three/webgpu'
import { defineParam } from '../../shared/params'

/** What a shot can follow: a vehicle as ChaseCamera and the bots see it. */
export interface PathSubject {
  readonly body: { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number }; isValid(): boolean }
  readonly object: THREE.Object3D
  drawnCentre?(alpha: number, out: THREE.Vector3): THREE.Vector3
  drawnQuaternion?(alpha: number, out: THREE.Quaternion): THREE.Quaternion
}

/** The bots, registered by BotManager so camera paths can follow them without main.ts wiring. */
let botSubjects: (() => readonly PathSubject[]) | null = null
export function setPathBotSource(source: (() => readonly PathSubject[]) | null): void { botSubjects = source }
export function pathBotSource(): (() => readonly PathSubject[]) | null { return botSubjects }

/** Clearance a path keeps above the ground and liquid when its safety is on. */
export const camPathClearance = defineParam({ id: 'camera.pathClearance', label: 'Scripted path ground clearance (m)', group: 'Camera', scope: 'client', default: 0.6, min: 0, max: 5, step: 0.05 })
