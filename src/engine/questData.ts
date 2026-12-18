import type { Player } from './player.ts';
import type { SkillId } from './xp.ts';
import type { SpellId } from './magic.ts';
import type { MonsterDef } from './monsters.ts';

export const NPCS = {
  rowan: {
    name: 'Elder Rowan', title: 'Village Elder', zones: ['farm'],
    lines: [
      'Ah, an adventurer! My knees are older than that river, and my stew pot is emptier than a goblin\'s skull.',
      'Fetch me some cooked food and I\'ll make it worth your while. No burnt shrimp, mind.',
    ],
  },
  borin: {
    name: 'Blacksmith Borin', title: 'Oakvale Smith', zones: ['farm'],
    lines: [
      'Mind the sparks! Bronze, iron, rune — if it clangs, I sell it.',
      'My forge runs on ore and grumbling. Bring me some ore and you can have the grumbling for free.',
    ],
  },
  maren: {
    name: 'Banker Maren', title: 'Bank of Oakvale', zones: ['farm'],
    lines: [
      'Welcome to the Bank of Oakvale. Your coins are safer here than under a chicken.',
      'Deposits, withdrawals, and absolutely no loans to goblins.',
    ],
  },
  lyra: {
    name: 'Archmage Lyra', title: 'Archmage of the Woods', zones: ['woods'],
    lines: [
      'The weave hums around you, little spark. Let us see if you can sing with it.',
      'Fire, frost and lightning — master all three and the elements will remember your name.',
    ],
  },
  master_thorne: {
    name: 'Master Thorne', title: 'Slayer Master', zones: ['farm'],
    lines: [
      'Every beast has a weakness. Melee cleaves archers, arrows pierce casters, and spells burn through brutes.',
      'Take a task, slay what I name, and earn Slayer Points. Keep your streak alive and the rewards grow.',
    ],
  },
  kael: {
    name: 'Warden Kael', title: 'Warden of the Dead', zones: ['crypt', 'peak'],
    lines: [
      'Stay sharp. The dead here do not rest, and the demons beyond are worse.',
      'I need a blade I can trust. Prove yourself and the crypt will owe you a debt.',
    ],
  },
} as const;

export type QuestEvent =
  | { kind: 'cook' | 'mine'; itemId?: string }
  | { kind: 'cast'; spellId: SpellId }
  | { kind: 'visit'; viaGate?: boolean; zone: MonsterDef['zone'] }
  | { kind: 'kill'; monsterId: string; zone: MonsterDef['zone'] };

interface Objective {
  label: string;
  target: number;
  matches: (event: QuestEvent) => boolean;
}
export interface QuestDef {
  id: string;
  name: string;
  npc: keyof typeof NPCS;
  qp: number;
  objectives: Objective[];
  gp: number;
  xp: Partial<Record<SkillId, number>>;
  item?: string;
}

export const QUESTS = [
  {
    id: 'oakvale_stew', name: 'Oakvale Stew', npc: 'rowan', qp: 1,
    objectives: [{ label: 'Cook food', target: 2, matches: e => e.kind === 'cook' }],
    gp: 250, xp: { cooking: 400 },
  },
  {
    id: 'borins_forge', name: "Borin's Forge", npc: 'borin', qp: 1,
    objectives: [{ label: 'Mine ore', target: 3, matches: e => e.kind === 'mine' }],
    gp: 350, xp: { mining: 500 },
  },
  {
    id: 'trial_elements', name: 'Trial of the Elements', npc: 'lyra', qp: 2,
    objectives: ['fireball', 'frost_blast', 'lightning_bolt'].map(id => ({
      label: 'Cast ' + id.replace('_', ' '), target: 1,
      matches: (e: QuestEvent) => e.kind === 'cast' && e.spellId === id,
    })),
    gp: 600, xp: { magic: 1000 },
  },
  {
    id: 'echoes_crypt', name: 'Echoes of the Crypt', npc: 'kael', qp: 2,
    objectives: [
      { label: 'Visit Barrows Crypt', target: 1, matches: e => e.kind === 'visit' && e.zone === 'crypt' },
      { label: 'Defeat Skeletons or Dark Wizards', target: 3, matches: e =>
        e.kind === 'kill' && e.zone === 'crypt' && ['skeleton', 'dark_wizard'].includes(e.monsterId) },
    ],
    gp: 1000, xp: { attack: 1200, defence: 1200, magic: 1200 },
  },
  {
    id: 'bane_demon', name: 'Bane of the Lesser Demon', npc: 'kael', qp: 3,
    objectives: [{ label: 'Slay Lesser Demons in Ashen Peak', target: 2, matches: e =>
      e.kind === 'kill' && e.zone === 'peak' && e.monsterId === 'lesser_demon' }],
    gp: 2500, xp: { attack: 2500, strength: 2500, magic: 2500 }, item: 'demon_slayer_trophy',
  },
] as const satisfies readonly QuestDef[];

export type QuestId = typeof QUESTS[number]['id'];
export interface QuestProgress {
  counts: number[];
  completed: boolean;
}
export type QuestStatus = 'available' | 'active' | 'ready' | 'completed';

export function sanitizeQuests(raw: unknown): Player['quests'] {
  const quests: Player['quests'] = {};
  if (!raw || typeof raw !== 'object') return quests;
  for (const quest of QUESTS) {
    const entry = (raw as Record<string, Partial<QuestProgress>>)[quest.id];
    if (!entry || !Array.isArray(entry.counts)) continue;
    const counts = quest.objectives.map(({ target }, i) => {
      const n = entry.counts?.[i];
      return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(target, Math.floor(n))) : 0;
    });
    quests[quest.id] = { counts, completed: entry.completed === true };
  }
  return quests;
}
