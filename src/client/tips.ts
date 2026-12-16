import type { PlayerView } from '../engine';

export interface Tip {
  id: string;
  text: string;
}

const TIPS: Record<string, string> = {
  firstTurn: "You're the Directeur Sportif in the team car, and you give 3 team orders a turn. Each of these is one order: play a card, draw a card, attack, refresh a tired rider, or chase or pull on the gap. Then you draw 2 and keep up to 5.",
  road: "Changing the road changes every rider's numbers. Play the road your team is strongest on before you attack.",
  attack: 'Your leader gets tired, but up to 2 supporters stay fresh. More riders means a bigger gap.',
  respond: "Join to get your riders into the Break, defend to stop it, or let it go. Joining or defending tires your riders.",
  reaction: "You can play a reaction now for free, even though it isn't your turn.",
  breakForms: 'The gap is taken from the draw deck, so a big gap brings the finish closer.',
  exhausted: "Tired riders can't race. Discard a card from your hand to refresh one, once per turn.",
  fullTeam: 'Your team is full. To play a new rider, swap out one you already have.',
  finalKm: 'No more road changes. Refresh your best sprinter and get your riders into the Break if one exists.',
  sprint: 'Your best rider on this road sprints, with +1 for each teammate still with them.',
};

/** Tips that apply to what is on screen right now, in priority order. */
export function currentTips(v: PlayerView, me: string): Tip[] {
  const mine = v.players.find((p) => p.id === me);
  if (!mine) return [];
  const myTurn = v.players[v.active].id === me && v.phase.kind === 'turn';
  const ids: string[] = [];
  if (v.window?.context === 'sprint') ids.push('sprint');
  if (v.phase.kind === 'attackResponse' && v.phase.player === me) ids.push('respond');
  if (v.phase.kind === 'reaction' && mine.hand?.some((c) => v.cards[c].kind === 'reaction')) ids.push('reaction');
  if (v.finalKm) ids.push('finalKm');
  if (myTurn) {
    ids.push('firstTurn');
    if (mine.riders.some((r) => r.exhausted)) ids.push('exhausted');
    if (mine.hand?.some((c) => v.cards[c].kind === 'road')) ids.push('road');
    if (mine.riders.length >= 5 && mine.hand?.some((c) => v.cards[c].kind === 'rider')) ids.push('fullTeam');
    if (!v.attackedThisTurn) ids.push('attack');
  }
  if (v.gap > 0) ids.push('breakForms');
  return ids.map((id) => ({ id, text: TIPS[id] }));
}
