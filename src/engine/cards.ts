import data from './cards.json';
import type { ActionName, Card, ReactionName, RiderType, Surface } from './types';

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/** Builds the full 60-card deck with stable, unique ids. */
export function buildCatalogue(): Record<string, Card> {
  const cards: Record<string, Card> = {};
  for (const r of data.riders) {
    const id = `rider-${slug(r.name)}`;
    cards[id] = {
      id,
      kind: 'rider',
      name: r.name,
      riderType: r.type as RiderType,
      abilities: { mountain: r.mountain, hill: r.hill, cobbles: r.cobbles, flat: r.flat },
    };
  }
  for (const r of data.roads) {
    for (let i = 1; i <= r.copies; i++) {
      const id = `road-${r.surface}-${i}`;
      cards[id] = { id, kind: 'road', name: roadName(r.surface as Surface), surface: r.surface as Surface };
    }
  }
  for (const a of data.actions) {
    for (let i = 1; i <= a.copies; i++) {
      const id = `action-${slug(a.name)}-${i}`;
      cards[id] = { id, kind: 'action', name: a.name as ActionName, text: a.text };
    }
  }
  for (const a of data.reactions) {
    for (let i = 1; i <= a.copies; i++) {
      const id = `reaction-${slug(a.name)}-${i}`;
      cards[id] = { id, kind: 'reaction', name: a.name as ReactionName, text: a.text };
    }
  }
  return cards;
}

export function roadName(s: Surface): string {
  return { mountain: 'Mountain', hill: 'Hill', cobbles: 'Cobbles', flat: 'Flat road' }[s];
}
