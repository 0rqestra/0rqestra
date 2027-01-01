# Experiment från AI-motorstudien

Skript och mätresultat som studieagenterna körde natten till 2 januari 2027. De använder bara simulerade AI:er
(`packages/provider-fake`) och inga riktiga modeller. Filerna har fått ändelsen `.txt` så att `npm run check` inte
kör eller lintar dem. Ta bort `.txt` och kör från repots rot för att upprepa dem:

- `E1/`: promptstorlekar och klassificerare i främre delen (`measure.test.ts`, `classifiers.test.ts`). Resultat i `*.json`.
- `E2/`: antal AI-anrop per läge med fakes (`calls.test.ts`, `results.json`).
- `B1/`: simulering av benchmarkens framgångskriterium och styrkeberäkning (`sim.mjs`, `sim2.mjs`, `n.mjs`).
- `L2/`: simulering av best-of-N med olika domare och av routerns inlärning (`sim.py`, `sim2.py`).

Kör E1 och E2 med `npx vitest run --config <mapp>/vitest.config.mjs <mapp>/<fil>.test.ts` efter att ha kopierat dem till en
egen mapp utanför repot.
