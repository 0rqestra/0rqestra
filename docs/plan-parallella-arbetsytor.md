# Parallella arbetsytor, flera chattar och Activity Center

Status: **förslag och plan** för hela funktionen. Vad som faktiskt är byggt står i tabellen längst ner; övriga
rader är inte byggda.

## Nuläget i koden (kontrollerat)

| Område | Finns redan | Lucka |
|---|---|---|
| Flera chattar per projekt | `ui/chats.mjs`: öppen chatt i `project.messages`, övriga i `project.chats[].messages` | Byte spärras medan något körs; bara den öppna chatten får händelser |
| Svar | `main/chat-service.ts` | Ett svar per projekt, högst 3 totalt |
| Teamkörningar | `main/team/team-service.ts`, `runner.ts` | En körning per projekt (kontroll av projektmappen kräver det) |
| Reservationer | `main/teams/reservations.ts` (Supabase, mellan personer) | Ingen mellan körningar på samma dator |
| Workspace Library | `main/workspace/library.ts`, `ui/LibraryPanel.jsx` | Managern i chatten får inte fillistan |
| Frågor till användaren | `<orqestra-question>` i svar, `agentQuestion`-kort från körningar | Syns bara i den öppna chatten |
| Byte av AI vid slut kvot | Retry med `switchTo` i körkortet, backup-agenter | Räcker för teamkörningar |
| Kontoynk | `main/sync/sync-items.ts` | Nya chattfält måste följa med |

## Beslut för första leveransen (förslag som gäller tills Philip/Kevin/Edwin säger annat)

1. Datamodellen byggs ut på plats. Inga nya tabeller: en arbetsyta är `project.spaces[]` och en chatt får
   `spaceId`, `archived`. Gamla projekt behöver ingen migrering.
2. Ett svar per **chatt**. Tak per projekt (användarens val, 1–8) och totalt 8. Bara **ett** svar åt gången får
   skriva i projektmappen (Work directly).
3. Teamkörningar förblir en per projekt. En andra chatt får besked och väntar. Att släppa det kräver
   filreservationer mellan körningar och isolering för projektets tester (Kevins område).
4. Activity Center räknas fram ur meddelandena (`ui/activity.mjs`). Ingen LLM, ingen ny lagring.

## Senare delar (inte byggda, egna pull requests)

| Del | Vad som krävs | Ägare |
|---|---|---|
| Parallella teamkörningar, git-worktrees | Lokal reservationstabell som `writeGuard`, testkörning per arbetskopia | Kevin |
| Chattar i multiplayer (live, frågor med en vinnare) | Supabase-tabeller, RLS, `resolve_question`-RPC, live-server-händelser; migration kräver Philips ja | Edwin + Philip |
| Körning på server efter att appen stängts | Molnarbetaren kan inte köra användarens prenumerationer i dag; kräver ett beslut om inloggning på server | Philip |
| Delad/egen Manager och chattbundna agenter | Agentval per chatt i planer och körningar | Kevin |
| Meddelanden mellan chattar | Ämnesrouting på filer/kontrakt ovanpå `team/communication.ts` | Kevin |
| Split View | Chattrenderingen i `App.jsx` måste brytas ut till en komponent först | Edwin |

## Byggt

| Del | Läge |
|---|---|
| Flera chattar per projekt, flikar, arbetsytor (skapa, byta namn, ordna, arkivera, flytta) | Byggt. Enhetstester, och flikar provade i byggt gränssnitt |
| Ett svar per chatt, gräns per projekt (standard 3, högst 8), kö | Byggt. Enhetstester och provat i byggt gränssnitt |
| Aktivitetscenter med status, filter, gruppering och svar på frågor | Byggt. Provat i byggt gränssnitt. Status `recovering` finns inte |
| Återställning efter omstart (avbrutet markeras, inget startas om) | Byggt. Provat med omladdning av gränssnittet |
| Arbetsytor och arkivering i kontosynk | Byggt. Enhetstest, inte provat mellan två datorer |
| Kopiera en chatts inställningar | Inte byggt: en chatt har inga egna inställningar än |

Verifierat 2026-12-27: `npm run check` (4222 godkända, 313 överhoppade), webbygget, och röktestet av skrivbordsappen
på Linux som icke-root. Gränssnittet provades i Chromium med en påhittad AI, inte med riktig Claude Code eller Codex.
Inte verifierat: Windows, macOS, riktiga leverantörer, två datorer och prestanda med många chattar.
