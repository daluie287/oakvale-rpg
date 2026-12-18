import type { NpcMarker } from '../engine/quests.ts';
import type { GearTints } from '../world/characters.ts';
import type { NpcId, StationKind, Vec2 } from '../world/navigation.ts';
import type { ZoneId } from '../engine/monsters.ts';
import type { FxEvent } from '../world/fx.ts';
import type { SceneActivity, SceneEntity, SceneLoot } from '../world/SceneManager.ts';
import type { SceneZone } from '../world/zones.ts';

export interface ViewEntity extends SceneEntity {
  hp: number;
  maxHp: number;
  level?: number;
}

/** A ground loot pile as shown in the viewports (3D satchel / 2D card). */
export interface ViewLoot extends SceneLoot {
  /** Short item summary for labels / cards ("Bones, 2 × Coal"). */
  label: string;
  /** Region the pile lies in (x / z are overworld coordinates). */
  zone?: ZoneId;
}

export interface ViewportProps {
  zone: SceneZone;
  /** Gate the hero just came through (spawns at its matching entrance). */
  spawnGateId?: string | null;
  /** Travel through a zone gate (tap / walk into it in 3D, gate button in 2D). */
  onGate?: (id: string) => void;
  /** Talk to an NPC (after walking up to it in 3D; immediately in 2D). */
  onNpc?: (id: NpcId) => void;
  /** Floating quest marker per NPC (`!` / `?`). */
  npcMarkers?: Partial<Record<NpcId, NpcMarker>>;
  entities: ViewEntity[];
  player: { name: string; hp: number; maxHp: number; gear: GearTints };
  targetKey: string | null;
  onTarget: (key: string) => void;
  fx: FxEvent[];
  walkToTarget?: boolean;
  /** Shown as a thin bar at the bottom of the viewport (attack / skilling timer). */
  progress?: number;
  /** Free-roam world (solo): tap ground to walk, tap trees / rocks / fishing spots to skill. */
  onResource?: (key: string) => void;
  onGround?: (x: number, z: number) => void;
  /** Player finished walking up to a monster / resource (2D reports immediately). */
  onArrive?: (key: string) => void;
  /** 3D only: the scene is mounted & visible (true) or gone / hidden (false). */
  onSceneActive?: (active: boolean) => void;
  /** Current gathering activity at a world node. */
  activity?: SceneActivity | null;
  /** Ground loot piles in this zone (auto-loot off). 3D: walk over / tap; 2D: tap the card. */
  groundLoot?: ViewLoot[];
  /** Pick up a ground pile (2D card tap; 3D walk-over / tapped-pile arrival — falls back to onArrive). */
  onLoot?: (key: string) => void;
  /** Use Borin's furnace / anvil (3D: after walking over; 2D: immediately). */
  onStation?: (kind: StationKind) => void;
  /** v5 (3D overworld): the hero walked across a region border. */
  onRegionChange?: (zone: ZoneId) => void;
  /** v5 (3D): fast travel / Home Teleport request — played once per id (teleport ring + move). */
  teleport?: { id: number; zone: ZoneId; to: Vec2 } | null;
  /** v5 (3D): where the hero stood last time (restored when the overworld viewport mounts). */
  worldPos?: () => Vec2 | null;
  /** v5 (3D): remember the hero's overworld position (on unmount). */
  onRememberPos?: (pos: Vec2 | null) => void;
}
