# Att prova lokalt eller med riktig infrastruktur (2026-12-29)

Punkterna från natten står kvar i `../2026-12-28/NIGHT_LOCAL_FOLLOWUP.md`. Nytt sedan dess:

## Kräver en Mac

1. Synkens nya frågor i appen: godkänna en kollegas verktygsinställningar (PR 674) och bekräfta många borttagningar (PR 683). Panelerna har aldrig klickats.
2. Inställningen för att fortsätta av sig själv efter nollställd gräns (PR 675): av och på, och en körning som väntar.
3. Sandlådans git-skydd (PR 680) med riktig macOS-sandlåda: kör ett kommando som skapar en krok i `.git/hooks` och se att den är borta efteråt och att körningen säger det.
4. Godkännandefrågan för en datorapp (PR 682): att alla skript syns och att en lång fråga går att rulla.

## Kräver Windows

5. Sandlådans test körs nu i CI. Appens skydd för inbäddade förråd (`git-nested.test.ts`) hoppas fortfarande över på Windows.

## Kräver riktig infrastruktur eller ett beslut

6. Migrationerna i PR 672 (bara commercial) och PR 673 (dev och commercial) är inte körda någonstans. De behöver Philips godkännande.
   PR 672: driftsätt workern före migrationen; rulla tillbaka migrationen före workern.
7. Molnkörningar: gå igenom listan `deleted` i avslutade körningar och se om filer togs bort som körningen aldrig fick (rättat i PR 670).
8. Molnworkers: uppgradera alla samtidigt (PR 670). En körning som sparats före rättningen har kvar det gamla felet om den återupptas.
9. Live-servern (PR 655): driftsätt efter granskning och godkännande. Inget är driftsatt.
10. Bubblewrap och Docker: sandlådetester som hoppades över lokalt ska ha körts i CI-jobben `Docker` och gVisor.
