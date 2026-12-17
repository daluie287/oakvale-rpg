import type { GearTints } from '../world/builders.ts';
import type { FxEvent } from '../world/fx.ts';
import type { SceneEntity } from '../world/SceneManager.ts';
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
  /** Shown as a thin bar at the bottom of the viewport (attack timer). */
  progress?: number;
}
