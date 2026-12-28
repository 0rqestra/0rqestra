# Nattrapport 2026-12-28 (pågår)

Commits på grenen: `git log 9f05276..claude/gifted-cerf-yhbmf5`. Varje commit beskriver problem och orsak.

## Viktigast att granska
- Synken kunde skicka radering av teamets filer (oläsbar fil eller borttagen mapp).
- En godkänd version som lades tillbaka kunde göra en ogranskad startfil "granskad" (infört och rättat i natt).
- Live-servern har en rättelse som bör driftsättas tidigt. Grenen är publik.

## `match.js`
Trolig orsak: en granskning av hela jobbet sparades bara på sista uppgiften, så övriga filer var inte förikryssade.
Återskapat i test. Inte bevisat för den verkliga körningen (se NIGHT_LOCAL_FOLLOWUP punkt 3).

## Beslut som behövs
- Ska verktygsinställningar (`.claude`, `.vscode`, `.mcp.json` med flera) få synkas mellan teammedlemmar?
- Ska en bekräftelse krävas före massradering i synken?
- Ska `private.is_syncable_path` få en migrering som nekar en fil med namnet `.git`?
- Ska en upptagen reservagent få köas i stället för att uppgiften misslyckas?

Fynd som inte är rättade och rör säkerhet står inte här, eftersom arkivet är publikt. De finns i sessionens svar.

## Kvar, utan säkerhetsinnehåll
- `teams/live-sync.ts` saknar tidsgräns före "ready" (öppna PR:er i området).
- `teams-service.ts`: vid återanslutning hämtas bara filsignalen.
- `SupabaseProjectFiles.pull` i molnet hoppar över oläsbara filer.
- Lång teamkörning: ett uttömt verktyg öppnas inte igen förrän man trycker Retry.
