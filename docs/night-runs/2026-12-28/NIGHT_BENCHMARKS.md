# Mätningar (före och efter)

Syntetiska projekt, samma harness före och efter, medianer av 3–9 upprepningar på en delad maskin med 4 kärnor.
Bastider varierade upp till cirka 1,6x, så vinster under cirka 1,3x är svaga. Inga modellanrop.
Mätt av prestandaspecialisten på dess egen gren, före sammanslagningen med nattens övriga rättelser. Inte mätt om efteråt.

| Mätning | Före | Efter |
|---|---|---|
| Resursindex, brett ord, 1 000 filer | 693 ms | 27 ms |
| Samma, 10 000 filer | 12 647 ms | 150 ms |
| Samma, 50 000 filer (indexet tar högst 5 000) | 13 016 ms | 142 ms |
| 60 körhändelser efter 30 körningar, skrivna byte | 253,8 MB | 9,0 MB |
| Samma efter 100 körningar | 839 MB | 29,5 MB |
| Begärda filer som en agent får, 10 000 filer (stickprov) | 10/477 | 477/477 |
| Samma, 50 000 filer | 2/496 | 496/496 |
| `search_files`, 10 000 filer, längsta blockering | 58 ms, träffen missad | 12 ms, träffen hittad |
| Planerarens prompt, 0rqestras kod | 16 603 tecken | 11 596 tecken (cirka 1 250 tokens mindre, uppskattat) |
| Uppdatering av körmappen utan ändringar, 10 000 filer | 297 ms | 111 ms |
| Samma, 50 000 filer | 1 459 ms | 590 ms |
| Ignoreringsregler, 42 regler, 50 000 filer | 471 ms | 290 ms |

Kostnader: hel sökning på 10 000 filer tar längre tid totalt (54 till 86 ms), eftersom dubbelt så många filer läses.
Första uppdateringen av körmappen blev 12–30 % långsammare. Effekten på planens kvalitet är inte mätt.
