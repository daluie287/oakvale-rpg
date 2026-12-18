import type { GearTints } from '../world/characters.ts';
import type { FxEvent } from '../world/fx.ts';
import type { SceneActivity, SceneEntity } from '../world/SceneManager.ts';
import type { SceneZone } from '../world/zones.ts';

export interface ViewEntity extends SceneEntity {
  hp: number;
  maxHp: number;
  level?: number;
}

export interface ViewportProps {
  zone: SceneZone;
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
}
