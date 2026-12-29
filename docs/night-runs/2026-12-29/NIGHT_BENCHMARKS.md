# Mätningar 2026-12-29 (integrerad kod jämfört med `main`)

`main` = `ec2ce381`. Integrerad kod = alla pull requests sammanslagna (`a153375f`; efter det ändrades bara ett test).
Syntetiska projekt, Linux, en maskin utan annan last, inga modellanrop. Medianer av 3 till 9 upprepningar. Vinster under cirka 1,3x är inom brus.

| Mätning | `main` | Integrerat |
|---|---|---|
| Första indexsökningen, längsta blockering, 1 000 filer | 250 ms | 50 ms |
| Samma, 10 000 filer | 1 018 ms | 208 ms |
| Resursindex, brett ord, 1 000 filer | 635 ms | 45 ms |
| Samma, 10 000 filer | 15 857 ms | 197 ms |
| Samma, 50 000 filer | 15 869 ms | 247 ms |
| 60 körhändelser efter 30 körningar, skrivna byte | 253,8 MB | 9,0 MB |
| Samma efter 100 körningar | 839 MB | 29,5 MB |
| Begärda filer som en agent får, 10 000 filer (stickprov) | 10/477 | 477/477 |
| Samma, 50 000 filer | 2/496 | 496/496 |
| Planerarens prompt, ursprunglig kodbas | 17 000 tecken | 11 952 tecken (cirka 1 260 tokens mindre, uppskattat) |
| Uppdatering av körmappen utan ändringar, 10 000 filer | 401 ms | 157 ms |
| Samma, 50 000 filer | 1 964 ms | 823 ms |
| Första uppdateringen av körmappen, 10 000 filer | 1 699 ms | 772 ms |
| Ignoreringsregler, 42 regler, 50 000 filer | 688 ms | 422 ms |
| Omdöpningar hittas, 5 000 flyttade filer | 43 ms | 1 ms |
| Slutkontroller, 10 001 filer: filer som kontrolleras | 2 000 | 10 001 |
| Slutkontroller: integration + oanvända filer | 61 + 167 ms (synkront) | 119 + 759 ms, längst 28 ms åt gången |

## Det som blivit långsammare, med flit

`search_files` söker nu igenom hela projektet. Förut slutade den tidigt och kunde missa träffar.

| `search_files`, ovanligt ord | `main` | Integrerat |
|---|---|---|
| 10 000 filer, total tid | 81 ms (träffen missad) | 228 ms (hittad) |
| 10 000 filer, längsta blockering | 77 ms | 13 ms |
| 50 000 filer, total tid | 75 ms (gav upp tidigt) | 1 131 ms |
| 50 000 filer, längsta blockering | 81 ms | 13 ms |

Appen har inte mätts i sitt gränssnitt, och planens kvalitet med den kortare prompten är inte mätt.
