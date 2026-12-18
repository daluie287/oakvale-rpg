/**
 * Sculpted quest NPCs (Elder Rowan, Blacksmith Borin, Banker Maren, Archmage Lyra, Warden Kael, Master Thorne):
 * distinct outfits built from the shared humanoid rig plus a few hero props (anvil, bank chest).
 * Geometry & materials go through the builders.ts caches (freed by disposeCaches()).
 *
 * NPCs never cast real shadows (they would eat into the mobile caster budget); each stands on a soft
 * blob shadow instead.
 */
import * as THREE from 'three';
import { basic, box, cyl, mesh, smat, sphere } from './builders.ts';
import { buildHumanoid, type Rig } from './characters.ts';
import type { NpcId, ZoneNpc } from './navigation.ts';

const GOLD = '#e0b03a';

export function buildNpcRig(id: NpcId): Rig {
  switch (id) {
    case 'rowan':
      // sage-green robe, long white beard, gnarled walking staff
      return buildHumanoid({ skin: '#d8ac88', tunic: '#5a7a4a', pants: '#4a3a2a', robe: '#5f7f52', hair: '#e8e4dc', beard: '#f0ece4', weapon: { kind: 'walking' }, hunch: 0.12 });
    case 'borin': {
      // stocky smith: leather apron over a rust shirt, big hammer
      const rig = buildHumanoid({ skin: '#c89070', tunic: '#8a3a22', pants: '#3a2e24', hair: '#3a2010', beard: '#5a2e14', bulk: 1.18, weapon: { kind: 'hammer', color: '#6a6a70' } });
      const apron = new THREE.Group();
      apron.add(mesh(box(0.34, 0.62, 0.03), smat('#6a4426', { rough: 0.85 }), 0, 0.12, 0.2));
      apron.add(mesh(box(0.06, 0.06, 0.02), smat(GOLD, { rough: 0.4, metal: 0.6 }), 0, 0.38, 0.22));
      rig.chest?.add(apron);
      return rig;
    }
    case 'maren': {
      // banker: deep-blue coat, gold-trimmed vest, neat hair
      const rig = buildHumanoid({ skin: '#e6bc98', tunic: '#1f3a6a', pants: '#2a2a3a', hair: '#7a4a2a', cape: '#2a3a6a' });
      const vest = new THREE.Group();
      const trim = smat(GOLD, { rough: 0.35, metal: 0.7 });
      vest.add(mesh(box(0.3, 0.42, 0.03), smat('#7a1e2a', { rough: 0.7 }), 0, 0.26, 0.17));
      for (const x of [-0.15, 0.15]) vest.add(mesh(box(0.025, 0.42, 0.035), trim, x, 0.26, 0.18));
      for (let i = 0; i < 3; i++) vest.add(mesh(sphere(0.018, 8, 6), trim, 0, 0.14 + i * 0.1, 0.19));
      rig.chest?.add(vest);
      return rig;
    }
    case 'lyra':
      // violet wizard robe, pointed hat, glowing staff
      return buildHumanoid({ skin: '#f0cfb4', tunic: '#5a2a8a', pants: '#3a1a5a', robe: '#6a32a8', hat: '#4a1f7a', hair: '#e8d8f8', weapon: { kind: 'staff', glow: '#c08cff' } });
    case 'master_thorne':
      // grizzled slayer: oxblood leather armour, dark cloak, grey beard, notched sword
      return buildHumanoid({
        skin: '#b88a68', tunic: '#3a2a22', pants: '#2a2018', armor: '#4a2a24', armorLegs: '#3a2420', boots: '#1a1410',
        hair: '#5a5a5a', beard: '#6a6a6a', cape: '#2a1a1a', weapon: { kind: 'sword', color: '#8a9098' }, bulk: 1.1,
      });
    case 'kael':
      // dark steel plate, horned helm, crimson cloak, sword & shield
      return buildHumanoid({
        skin: '#c8a080', tunic: '#2a2a30', pants: '#22222a', armor: '#3c3e48', armorLegs: '#34363e', boots: '#1a1a20',
        helm: { color: '#2e3038', kind: 'spiked', crest: '#8a1a1a' }, cape: '#6a1414', shield: '#30323a', weapon: { kind: 'sword', color: '#b8c0c8' }, bulk: 1.08,
      });
  }
}

/** Small solid prop beside an NPC (anvil for Borin, iron-banded bank chest for Maren). */
export function buildNpcProp(kind: 'anvil' | 'chest'): THREE.Group {
  const g = new THREE.Group();
  if (kind === 'anvil') {
    const iron = smat('#4a4a50', { rough: 0.45, metal: 0.7 });
    g.add(mesh(cyl(0.22, 0.28, 0.32, 8), smat('#6a4a2a', { rough: 0.9 }), 0, 0.16, 0)); // stump
    g.add(mesh(box(0.22, 0.14, 0.2), iron, 0, 0.39, 0));
    g.add(mesh(box(0.5, 0.12, 0.24), iron, 0.04, 0.52, 0));
    const horn = mesh(cyl(0.0, 0.1, 0.22, 8), iron, -0.3, 0.52, 0);
    horn.rotation.z = Math.PI / 2;
    g.add(horn);
    g.add(mesh(sphere(0.05, 8, 6), basic('#ff8a30'), 0.12, 0.6, 0)); // glowing hot ingot
  } else {
    const wood = smat('#7a4a22', { rough: 0.85 });
    const band = smat(GOLD, { rough: 0.35, metal: 0.75 });
    g.add(mesh(box(0.7, 0.42, 0.46), wood, 0, 0.21, 0));
    const lid = mesh(cyl(0.23, 0.23, 0.7, 12, ), wood, 0, 0.42, 0);
    lid.rotation.z = Math.PI / 2;
    g.add(lid);
    for (const x of [-0.25, 0.25]) g.add(mesh(box(0.06, 0.5, 0.5), band, x, 0.3, 0));
    g.add(mesh(box(0.12, 0.14, 0.04), band, 0, 0.36, 0.24));
  }
  return g;
}

/** A sculpted NPC placed in the world, plus its prop and blob shadow. */
export interface NpcVisual {
  id: NpcId;
  key: string;
  npc: ZoneNpc;
  root: THREE.Group;
  rig: Rig;
  facing: number;
  idlePhase: number;
}

export const npcKey = (id: NpcId) => `npc:${id}`;
export const isNpcKey = (key: string) => key.startsWith('npc:');

export function buildNpc(npc: ZoneNpc, blob: THREE.Material, blobGeo: THREE.BufferGeometry): NpcVisual {
  const key = npcKey(npc.npcId);
  const root = new THREE.Group();
  root.position.set(npc.pos.x, 0, npc.pos.z);
  const rig = buildNpcRig(npc.npcId);
  root.add(rig.root);
  const shadow = new THREE.Mesh(blobGeo, blob);
  shadow.position.y = 0.02;
  root.add(shadow);
  if (npc.prop) {
    const prop = buildNpcProp(npc.prop.kind);
    prop.position.set(npc.prop.x - npc.pos.x, 0, npc.prop.z - npc.pos.z);
    prop.rotation.y = Math.atan2(-(npc.prop.x - npc.pos.x), 1);
    root.add(prop);
  }
  root.traverse((o) => {
    o.userData.key = key;
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = false;
      m.receiveShadow = false;
    }
  });
  return { id: npc.npcId, key, npc, root, rig, facing: 0, idlePhase: (npc.pos.x * 7.3 + npc.pos.z) % 6 };
}
