# Attack the Pack online

Online version of the Attack the Pack cycling card game, for 2 to 4 players.

- `src/engine` holds the rules engine: pure TypeScript, no I/O. Every move goes through `applyAction`, which throws `RuleError` for anything the rules don't allow.
- Rulings for cases the printed rules leave open live in `DEFAULT_RULINGS` (`src/engine/types.ts`) and match the open questions in the rules spec.

```
npm install
npm test        # unit tests plus random full races
npm run typecheck
```

Cloudflare deploys `main` automatically: https://attack-the-pack.simon-c6c.workers.dev
