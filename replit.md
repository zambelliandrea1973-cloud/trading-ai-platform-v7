# VECTOR / AI

Piattaforma di trading assistito che rende leggibili segnali, news e contesto storico anche a un neofita, mantenendo l’esecuzione reale sotto controllo esplicito.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/trading-ai-platform` — interfaccia web e stato del sistema
- `artifacts/api-server` — API e adapter broker server-side
- `lib/api-spec/openapi.yaml` — contratto API source of truth
- `lib/db/src/schema` — schema PostgreSQL Drizzle
- `docs/mt5-bridge-protocol.md` — contratto operativo del bridge Axi/MT5

## Architecture decisions

- Il broker passa da un bridge esterno MetaTrader: MT4 e MT5 devono fornire dati e conferme equivalenti, senza dipendenze del motore AI dal terminale.
- Il sistema parte in PAPER e l’esecuzione LIVE richiede una revisione e un’abilitazione separate.
- News live, storico delle news e comportamento passato degli asset dovranno alimentare analisi spiegabili su orizzonti breve, medio e lungo.

## Product

- Un assistente AI confronta segnali tecnici, notizie mondiali in tempo reale e database di eventi storici per confermare o smentire i trend.
- Le decisioni mostrano contesto, rischio, invalidazione e orizzonte temporale invece di presentare segnali come garanzie.
- Una futura automazione potrà operare su Axi Select solo entro limiti e parametri scelti dal trader e dopo validazione PAPER end-to-end.

## BERTO e Cinque Cervelli — percorso di validazione

- Allineare BERTO alla guida Breakout QQQ v4.50; non inventare regole mancanti, in particolare la selezione dei suffissi vicini.
- Prima di attivare ordini: verificare congruenza delle direttive, collegamento Axi, tipo DEMO confermato dal terminale, contratto, margine, protezioni server-side e riconciliazione.
- Distinguere simulazioni interne da ordini effettivamente eseguiti sul conto broker DEMO. Soltanto questi ultimi costituiscono prova operativa.
- La prova BERTO deve durare almeno due mesi con test di funzionamento e posizionamento dei trade sul conto DEMO. Questo periodo non autorizza automaticamente il LIVE.
- LIVE con denaro reale resta disabilitato; un eventuale passaggio richiede risultati verificati, una nuova autorizzazione esplicita e una revisione separata.
- Durante la prova BERTO, completare anche i Cinque Cervelli per una loro prova DEMO indipendente, senza usare input mancanti o inventati.
- Per macro e fondamentali usare fonti pubbliche gratuite, mantenendo estensibilità per provider a pagamento.

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

_Populate as you build — sharp edges, "always run X before Y" rules._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
