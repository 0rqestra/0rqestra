# Publicera en sida: välj adress, betala, sedan är den ute

Status: **förslag** (2026-12-27, Claude). Inget i det här är byggt eller driftsatt. Philip bad om flödet: "trycka publish,
skriva in sin domän man vill ha, betala Orqestra en summa för att lägga ut den och sedan är det ute. Jättesimpelt, likt
Lovable."

## Så ska det kännas för kunden (förslag)

1. I förhandsvisningen av en webbsida finns knappen **Publish** uppe till höger.
2. En liten ruta öppnas med ett enda fält: **Your address**, `[padelklubben].orqestra-sites.se`. Medan man skriver står
   det om namnet är ledigt. Under fältet finns länken **Use your own domain**: man skriver `padelklubben.se` i stället.
3. En rad om priset, till exempel "Publish for 49 kr a month. Cancel anytime.", och knappen **Pay and publish**. Den
   öppnar Stripe Checkout.
4. Tillbaka i appen: **Your site is live** med adressen, **Copy link** och **Open**. Med egen domän visas först två
   DNS-poster att lägga in hos den som sålde domänen, och knappen **Check again**. Statusen blir **Live** när domänen
   pekar rätt och certifikatet är klart.
5. När sidan ändras senare visar samma knapp **Publish changes**. Hostingen vet redan om den körande versionen är byggd
   från de aktuella filerna.

## Det som redan finns (enligt dokumenten, inte provat av mig på någon server)

- **Hosting** (Edwin, `docs/hosting-plan.md`, `docs/hosting-acceptance.md`):
  - deploy från arbetsrummet, versioner, återställning;
  - åtkomstnivåerna Only you, Project members och Anyone with the link;
  - gatewayen, och adressfunktionen `<projekt>.orqestra-sites.se` med sslip.io som reserv (`apps/cloud/src/hosting/routing.ts`).
  - Testerna A–H är körda lokalt. Ingenting är provat på en maskin med publik adress.
- **Betalning:** Stripe i testläge, med Checkout för planer, en verifierad webhook och kundportalen (`docs/betalning.md`).
  Funktionen vägrar nycklar och händelser från live-läge.
- **Domänen** `orqestra-sites.se` ska vara köpt (17 december, enligt hostingplanen). Det har jag inte kontrollerat.

## Det som saknas

| Del | Vem | Kräver |
|---|---|---|
| Publik adress på worker-1: DNS `*.orqestra-sites.se`, TLS, och nivån Anyone utan länk | Edwin eller Philip (`apps/cloud`, Caddy) | Philips ja: ändring i drift. Hosting på worker-1 medan molnet är avstängt är hans beslut (hostingplanen, beslut 6.2) |
| Egen domän: certifikat bara för verifierade och betalda domäner (Caddys "on demand"-TLS med en kontrollfråga), och DNS-verifiering med en TXT-post | Edwin eller Philip | Samma |
| Databas: sidans adress (namn, projekt, ägare, subdomän eller egen domän, status, Stripe-abonnemang), funktioner för att kontrollera, ta och släppa ett namn, RLS, återställning | Claude (som förslag) | Philip tillämpar, först i Dev |
| Betalning: Checkout för en sida, med ett eget pris-id. Webhooken slår på eller av adressen | Claude | Philip skapar priset i Stripe (test) och driftsätter funktionen |
| Gränssnitt: Publish, rutan och statusen | Claude, ihop med Edwin (`HostingBar.jsx` är hans) | Inget |
| Missbruk: regler för innehåll (nätfiske och liknande), en länk för att anmäla, nedtagning, gräns per konto | Philip (regler och juridiska texter), Claude (kod) | Philip. Jag skriver inga villkor |

## Beslut som Philip behöver fatta

1. **Pris och modell.**
   - **Mitt förslag:** ett månadspris per publicerad sida, där egen domän ingår. Hosting kostar varje månad, så ett
     engångspris går inte ihop.
   - Andra alternativ: ett engångspris, eller att publicering ingår i de betalda planerna. Lovable gör så för egna domäner.
2. **Egen domän:**
   - **Mitt förslag till att börja med:** kunden köper domänen själv och lägger in två poster. Det kräver inget
     återförsäljarkonto och innebär ingen kostnad för oss.
   - Att Orqestra säljer domäner kräver avtal med en registrar och kostar pengar. Det kan komma senare.
3. **Riktiga betalningar:** allt stannar i Stripes testläge tills du själv slår på live-läge.
4. **Kapacitet:** worker-1 finns redan (24 USD/mån, ingen ny droplet). Statiska sidor är billiga. Jag föreslår en gräns
   på antal publicerade sidor tills vi har mätt.
5. **Migreringen:** du godkänner den, först för Dev och sedan för Commercial.

## Ordning, en PR i taget (förslag)

| PR | Vad | Kan göras nu? |
|---|---|---|
| P1 | Den här planen | Ja |
| P2 | Migrering för sidans adress, deklarerad för Dev, med återställning och tester mot lokal PostgreSQL. Inte tillämpad | Ja |
| P3 | Betalningsfunktionen: Checkout för en sida och webhooken, med tester mot `stripe-mock` | Ja, när priset är bestämt (pris-id som inställning) |
| P4 | Gränssnittet bakom flaggan `publishSite`, avstängd: knappen, rutan med namnkontroll, statusen | Ja |
| P5 | Publik adress och TLS på worker-1 | Edwin eller Philip, efter ditt ja |
| P6 | Prov hela vägen i Dev med testkort, sedan Commercial | Efter P2–P5 |
