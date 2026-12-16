import type { CardParams, PlayerView } from '../engine';

export interface Option {
  value: string;
  label: string;
}
export interface Field {
  key: string;
  label: string;
  options: Option[];
}

type Ctx = 'order' | 'attack' | 'sprint';

const riderLabel = (v: PlayerView, id: string) => {
  const owner = v.players.find((p) => p.riders.some((r) => r.cardId === id));
  return `${v.cards[id]?.name} (${owner?.name})`;
};

/** The questions to ask before playing a card, given what has been answered so far. */
export function fieldsFor(v: PlayerView, me: string, cardId: string, ctx: Ctx, answers: Record<string, string>): Field[] {
  const card = v.cards[cardId];
  const all = v.players.flatMap((p) => p.riders.map((r) => ({ owner: p.id, r })));
  const mine = all.filter((x) => x.owner === me);
  const opt = (xs: typeof all): Option[] => xs.map((x) => ({ value: x.r.cardId, label: riderLabel(v, x.r.cardId) }));
  const participants = new Set<string>();
  if (ctx === 'attack' && v.attack) {
    [v.attack.lead, ...v.attack.supporters, ...Object.values(v.attack.joiners).flat(), ...Object.values(v.attack.defenders).flat()].forEach(
      (id) => participants.add(id),
    );
  }
  if (ctx === 'sprint') all.forEach((x) => participants.add(x.r.cardId));
  const inContest = all.filter((x) => participants.has(x.r.cardId));
  const modeField = (modes: Option[]): Field => ({ key: 'mode', label: 'Use it to', options: modes });
  const boostOnly = ctx !== 'order';

  switch (card.kind) {
    case 'rider': {
      const me_ = v.players.find((p) => p.id === me)!;
      const f: Field = {
        key: 'replace',
        label: `${me_.riders.length >= 5 ? 'Swap out (team is full)' : 'Swap out a rider (optional)'}. The new rider always starts in the Peloton, even if the one you drop was in the Break.`,
        options: opt(mine).map((o) => {
          const r = mine.find((x) => x.r.cardId === o.value)!.r;
          return { ...o, label: `${o.label}${r.group === 'break' ? ' · in the Break' : ''}` };
        }),
      };
      if (me_.riders.length < 5) f.options.unshift({ value: '', label: 'No swap' });
      return [f];
    }
    case 'road':
      return [];
  }

  switch (card.name) {
    case 'Empty Bottle':
      return [{ key: 'target', label: 'Give the Empty Bottle to', options: opt(all) }];
    case 'Puncture':
      return [{ key: 'target', label: 'Puncture which rider in the Break', options: opt(all.filter((x) => x.r.group === 'break')) }];
    case 'Bridge the Gap':
      return [{ key: 'target', label: 'Which of your riders bridges', options: opt(mine.filter((x) => x.r.group === 'peloton')) }];
    case 'Feed Zone':
    case 'Rain':
      return [];
    case 'Race Radio':
      return [
        {
          key: 'targetPlayer',
          label: 'Take a random card from',
          options: v.players.filter((p) => p.id !== me).map((p) => ({ value: p.id, label: p.name })),
        },
      ];
    case 'Wheelsucker': {
      const f: Field[] = [{ key: 'target', label: 'Your rider', options: opt(mine) }];
      if (answers.target) {
        const grp = all.find((x) => x.r.cardId === answers.target)?.r.group;
        f.push({ key: 'source', label: 'Sits on the wheel of', options: opt(all.filter((x) => x.r.group === grp && x.r.cardId !== answers.target)) });
      }
      return f;
    }
    case 'Panache':
      return [{ key: 'target', label: 'Which of your riders', options: opt(mine) }];
    case 'Energy Gel': {
      const modes = boostOnly
        ? [{ value: 'boost', label: '+1 to a rider in the contest' }, { value: 'refresh', label: 'Refresh a rider' }]
        : [{ value: 'refresh', label: 'Refresh a rider and clear Empty Bottles' }];
      const f = [modeField(modes)];
      if (answers.mode === 'boost') f.push({ key: 'target', label: '+1 to', options: opt(inContest) });
      if (answers.mode === 'refresh') f.push({ key: 'target', label: 'Refresh', options: opt(all) });
      return f;
    }
    case 'Domestique': {
      const modes = [{ value: 'swap', label: 'Swap exhaustion or a bottle to a teammate' }];
      if (boostOnly) modes.unshift({ value: 'boost', label: '+1 to a rider in the contest' });
      const f = [modeField(modes)];
      if (answers.mode === 'boost') f.push({ key: 'target', label: '+1 to', options: opt(inContest) });
      if (answers.mode === 'swap') {
        f.push({
          key: 'what',
          label: 'Swap',
          options: [
            { value: 'exhaustion', label: 'Exhaustion' },
            { value: 'bottle', label: 'An Empty Bottle' },
          ],
        });
        f.push({ key: 'from', label: 'From', options: opt(mine) });
        if (answers.from) {
          const grp = mine.find((x) => x.r.cardId === answers.from)?.r.group;
          f.push({ key: 'to', label: 'To teammate', options: opt(mine.filter((x) => x.r.group === grp && x.r.cardId !== answers.from)) });
        }
      }
      return f;
    }
    case 'Tailwind':
    case 'Headwind': {
      const n = card.name === 'Tailwind' ? '+2' : '-2';
      const modes = [{ value: 'gap', label: card.name === 'Tailwind' ? 'The Break gains 3 minutes' : 'The Break loses 3 minutes' }];
      if (boostOnly) modes.push({ value: 'boost', label: `${n} to a rider in the contest` });
      const f = [modeField(modes)];
      if (answers.mode === 'boost') f.push({ key: 'target', label: `${n} to`, options: opt(inContest) });
      return f;
    }
  }
  return [];
}

export function paramsFrom(answers: Record<string, string>): CardParams {
  const p: Record<string, string> = {};
  for (const [k, val] of Object.entries(answers)) if (val) p[k] = val;
  return p as CardParams;
}
