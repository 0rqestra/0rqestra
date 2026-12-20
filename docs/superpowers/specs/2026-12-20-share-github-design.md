# Share per område utan Cloud (GitHub-transport): designdokument

Status: **godkänt av Edwin (2026-12-20), tillsammans med Share-för-Cloud-dokumentet.** Ingen kod, inget körts, inget i Supabase är rört. Hänger på Share-för-Cloud
(`2026-12-20-share-cloud-design.md`, godkänt; de tre ändringarna i avsnitt 2 här gäller även det) och Områden (PR #245–#248, inte mergade). Byggordningen står i `2026-12-20-share-build-order.md`; bygget startar först när Edwin säger till. **[Beslut]** Edwin, **[Förslag]** mitt,
**[Läst]** läst i kod, **[Antagande]** inte kontrollerat (inget nät, inget körts).

**[Beslut]** Knappen, beskedet och prickan är som i Cloud; bara filtransporten byter. Koordinationen går via Supabase. Share pushar områdets filer till en
**delningsgren** (aldrig `main`, aldrig aktuell gren, aldrig PR, aldrig force) med personens egen inloggning och på knapptryck, aldrig av en agent. Kollegans app hämtar grenen och
tillämpar bara det områdets filer. Det går inte på sekunder (gränssnittet säger "arrives when shared"). Lokala ändringar skrivs aldrig över.

## 1. Vad som finns (läst)

- **Kan brokern pusha en annan gren än den aktuella? Ja, men bara sina egna.** `Broker.branch` gör ett eget arbetsträd med grenen `orqestra/<runId>/<slug>`, och `push` skickar `refs/heads/<gren>:refs/heads/<gren>`
  därifrån (`github/broker.ts:276, 372`). Grenen måste heta `orqestra/<runId>/…` (`isWorkBranch`, rad 66) och styrs av agentnivåerna 0/1/2. Den passar inte direkt för Share.
- **Personens Push-knapp** (`access/git.ts:96`, `gitPush`) pushar bara den aktuella grenen, aldrig force; en avvisad push ger "someone else pushed first".
- **Återanvändbara skydd:** `checkLink` (origin är det länkade repot, även alla push-adresser), https/ssh, hookar av, `--no-verify`, hemlighetsskanning av varje byte, spärrade sökvägar, packade filer vägras. Inloggning: personens egen, appen läser aldrig en token (`docs/github-autonomy.md`).
- **Hämtning utan att röra något:** `updateFromOrigin` (`teams/shared-checkout.ts:219`) hämtar med uttrycklig refspec, testar med `merge-tree`, vägrar vid osparade ändringar, aldrig reset eller force.
- **Granska-och-tillämpa finns** i `AccessService.reviewRun/applyRun` (`access/access-service.ts:668, 730`): diff per fil, och en lokalt ändrad fil **behålls** (`now !== item.hash`). Men bara för agentkörningar.
- **"Keep mine / Use theirs / Keep both"** finns i `Workspace.jsx` bara för synkmotorns konflikter. **Skillnad mot prompten:** för en arbetsmapp finns de tre valen inte i dag.

**Delningsgren eller dold ref.** Git kan pusha en ref utanför `refs/heads` (t.ex. `refs/orqestra/share/…`) med uttrycklig refspec. **[Antagande]** att GitHub tar emot den med personens inloggning och att organisationsregler eller tokens inte stoppar den; jag kan inte pröva det.
**[Förslag] Vanlig gren `0rqestra/share/<område>/<delare>`**: fungerar där grenar fungerar, syns och går att ta bort; nackdelen är brus i grenlistan (högst personer × områden, prefixet gör dem lätta att gruppera). Den dolda refen är renare men bygger på antagandet. `<delare>` behövs så att två som delar samma område inte pushar till samma gren (fråga 2).

## 2. Där dokumentet hänger på ShareTransport, och ändringarna som behövs i Cloud-dokumentet

Cloud-gränssnittet (`kind`, `available`, `plan`, `send`, `ShareOutcome`) passar **till hälften**: de tre metoderna går att göra för GitHub, men tre saker saknas. **Ändra detta i Cloud-dokumentet före godkännande:**
1. **Avsnitt 6:** lägg `receives: "auto" | "manual"` (styr texten "arrives when shared"), `incoming(share): IncomingSet` (mottagarsidan) och i `ShareOutcome` fälten `failed?: { kind: "rejected" | "auth" | "offline" | "no_repo" | "blocked"; message }`, `ref?` och `commit?`. `clashes` och `pending` är Cloud-ord: GitHub har ingen uppladdningskö.
2. **Avsnitt 5:** `area_shares` får valfria `transport` (`cloud`/`github`), `ref` och `commit` (Cloud: null), och `record_area_share` tar dem. Annars vet kollegan inte vad som ska hämtas.
3. **Avsnitt 10:** "Bring into my folder" blir det delade applicera-steget i avsnitt 4 här, inte en egen funktion.

## 3. Flödet [Förslag]

**Dela:** `plan` jämför områdets filer mot delningsgrenens senaste commit (första gången mot personens `HEAD`) och filtrerar strikt (`.env`, nycklar, `.git`, nyckelmönster; 25 MiB per fil, 50 filer, 100 MiB per Share, som Cloud). `send` använder ett **separat arbetsträd** (personens gren och osparade filer rörs aldrig), committar bara de filtrerade filerna med ett kort genererat meddelande
(`Share <område>: <n> files`; ingen notering, sökväg, prompt eller kommando) och pushar grenen med uttrycklig refspec, utan force. **Först när GitHub tagit emot** anropas `record_area_share`. Det är en liten utgivare för personens knapp (som `gitPush`) som delar brokerns hjälpfunktioner men inte dess körningar eller nivåer; ett test visar att ingen agentväg når den. Nivå 0 ("GitHub av") stänger knappen (fråga 3).
**Ta emot:** kollegans app hämtar bara den grenen och bygger en `IncomingSet` (områdets filer i senaste commit). Inget skrivs än.

## 4. Ett enda applicera-steg [Förslag]

`applyIncoming(set)` används av både Cloud-"Bring into my folder" och GitHub-Share. **Källor:** live-kopian, delningsgrenen (och senare agentkörningar). **Diff och ett klick** genom den generaliserade granska-vyn från `reviewRun/applyRun`; inget skrivs före klicket.
**Skydd:** per fil jämförs arbetsmappen med `base` (hashen vid förra tillämpningen, lokalt i `share-applied.json`, eller första gången filens version i `HEAD`). Skiljer den sig har kollegan lokala ändringar: **Keep mine** (standard, inget sker), **Use theirs** (eget klick och säkerhetskopia) eller **Keep both** (deras version bredvid som `<namn>.shared.<ändelse>`). Steget skriver bara filer; ingen commit, reset eller `.git`.

## 5. Felfall

| Fall | Beteende |
|---|---|
| Push nekas (nyare commits, ingen skrivrätt, regel mot `0rqestra/*`) | Inget ändras, ingen annonsering, texten säger varför. Aldrig force. |
| Kollegan har lokala ändringar | Konflikt i applicera-steget; Keep mine är standard. |
| Grenen är borttagen | "No longer on GitHub, ask <delare> to share again"; inget ändras lokalt. |
| Ingen inloggning | Share avstängd med "Sign in to GitHub first", annars felet "push once in a terminal to sign in". Inget sparas. |
| Offline | Push och hämtning misslyckas direkt; ingen kö eller dold annonsering. |
| För stor eller hemlig fil | Som Cloud: listas, delas aldrig. En pushad fil ligger kvar i Git-historiken även om grenen tas bort. |

## 6. Data och gränser

Supabase: samma `area_shares` plus `transport`, `ref`, `commit` (metadata; inga filer, innehåll eller lokala sökvägar). Lokalt: `share-applied.json` och delningsgrenens senaste commit. **GitHubs egna gränser [Antagande, från minnet]:** över 50 MB varning och 100 MB blockerar pushen. Stora binärer stannar i historiken, så jag föreslår varning över 5 MB per fil (fråga 4).
**Test** (lokalt bart repo som origin, som `shared-checkout.test.ts`; ingen modell, ingen riktig GitHub): en hemlig fil i området hamnar **aldrig** på grenen; bara områdets ändrade filer; `main`/aktuell gren rörs inte och inget `--force`; avvisad push ändrar inget; hämtningen rör inte arbetsmappen; lokala ändringar ger konflikt; borttagen gren, ingen inloggning och offline ger tydliga fel. Manuellt med två personer: `docs/e2e-two-user-plan.md`.

## 7. Frågor till Edwin

*Edwins svar (2026-12-20): **1** de tre ändringarna är nu infogade i Cloud-dokumentet. **2 [Beslut]** grennamnet är `0rqestra/share/<område>/<delare>`. **3 [Beslut]** "GitHub av" (nivå 0) stänger GitHub-Share, och Share kräver inte nivå 1 eller 2. **4 [Beslut]** varning över 5 MB per fil, med texten att filen stannar i repots historik. **5 [Beslut]** det delade applicera-steget byggs före Cloud-"Bring into my folder".*

1. Gör du de tre ändringarna i avsnitt 2 i Cloud-dokumentet (eller säger till att jag gör dem) före godkännande?
2. Grennamn: `0rqestra/share/<område>/<delare>` (mitt förslag) eller bara `…/<område>`?
3. Ska "GitHub av" (nivå 0) stänga Share, utan att Share kräver nivå 1 eller 2?
4. Varning över 5 MB per fil på GitHub, eller samma 25 MiB som Cloud utan varning?
5. Ska det delade applicera-steget byggas före Cloud-"Bring into my folder"?
