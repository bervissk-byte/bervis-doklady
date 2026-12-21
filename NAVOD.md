# BERVIS Doklady v Google Apps Script – návod na spustenie

Aplikácia beží zadarmo vo vašom Google účte. Funguje všade, kde má telefón internet.
Make ani platený hosting netreba. Rozpoznávanie dokladov beží cez Google Gemini v bezplatnom limite (Google môže obsah z bezplatného limitu použiť na zlepšovanie svojich služieb).

## Čo budete potrebovať
- Google účet, do ktorého sa majú ukladať fotky dokladov (Google Drive).
- FLOWii API kľúč: FLOWii → Nastavenia → Rozšírenia → API → Nové FLOWii REST API.
- E-mail a heslo používateľa FLOWii. Odporúčame samostatného používateľa, napr. „doklady“.
- Gemini API kľúč (zadarmo): aistudio.google.com → Get API key → Create API key. Kľúč skopírujte a vložte len do Nastavení aplikácie.

Kľúče a heslá **nezadávate do kódu**. Zadáte ich až v aplikácii v ⚙️ Nastaveniach.

## 1. Vytvorenie skriptu (10 minút, na počítači)
1. Otvorte https://script.google.com a kliknite na **Nový projekt**. Pomenujte ho „BERVIS Doklady“.
2. Súbor **Kód.gs**: zmažte jeho obsah a vložte celý obsah súboru `Kod.gs`.
3. Vľavo pri „Súbory“ kliknite na **+** → **HTML** a pomenujte ho presne `Index` (bez .html).
   Zmažte jeho obsah a vložte celý obsah súboru `Index.html`.
4. Rovnako pridajte HTML súbor `Hromadne` a vložte obsah súboru `Hromadne.html`.
5. Kliknite na 💾 **Uložiť**.
6. Hore v zozname funkcií vyberte **nastavenie** a kliknite na ▶ **Spustiť**.
   Google si vypýta povolenia (Disk, Tabuľky, pripojenie na internet).
   Zobrazí sa „Google tento app neoveril“: kliknite na **Rozšírené** → **Prejsť na BERVIS Doklady** → **Povoliť**.
   Je to váš vlastný skript, preto ho Google neoveruje.
   Vo vašom Disku sa vytvorí priečinok **Doklady** a tabuľka **Doklady – história**.

## 2. Zverejnenie ako webová aplikácia
1. Vpravo hore **Nasadiť** → **Nové nasadenie** → ozubené koliesko → **Webová aplikácia**.
2. Spustiť ako: **Ja**. Kto má prístup: **Ktokoľvek**.
   (Aplikáciu chráni PIN. Bez neho sa nedá nič prečítať ani zapísať.)
3. **Nasadiť** → skopírujte **URL webovej aplikácie** (končí na `/exec`).

## 3. Prvé spustenie v telefóne
1. Otvorte URL v telefóne (Chrome alebo Safari).
2. Zvoľte si **PIN** (aspoň 4 číslice).
3. ⚙️ **Nastavenia**: zadajte FLOWii API kľúč, e-mail, heslo a Gemini API kľúč → **Uložiť** → **Otestovať rozpoznávanie**.
4. **Otestovať spojenie s FLOWii**: má ukázať názov firmy, počet zákaziek a kategórie Materiál, Réžia a Mzdy.
   Ak sa kategória nenájde, vyberte ju v časti „Kategórie výdavkov vo FLOWii“ a uložte.
5. **Otestovať Google Drive**: ukáže odkaz na priečinok Doklady.
6. V prehliadači: **Pridať na plochu**. Aplikácia sa potom otvára ako bežná appka.

## 4. Pilotný doklad
Ťuknite na **ODFOŤ DOKLAD** → odfoťte bloček → aplikácia ho prečíta a spýta sa **Pridel zákazku**.
Ťuknite na navrhnutú zákazku (alebo **Povedz zákazku**, alebo **Bez zákazky**).
Výsledok skontrolujte:
- vo FLOWii medzi výdavkami (kategória a rozpočítanie na zákazku),
- v Google Drive v priečinku Doklady / rok / mesiac / zákazka,
- v tabuľke Doklady – história.

**Hromadné nahratie** starších dokladov: na počítači otvorte tú istú URL a kliknite na „Hromadné nahratie“.

## Keď zmeníte kód
Po vložení novej verzie kódu: **Nasadiť** → **Spravovať nasadenia** → ✏️ → Verzia: **Nová verzia** → **Nasadiť**.
URL ostáva rovnaká.

## Obmedzenia
- Hlasové ovládanie: stránky z Google Apps Script bežia vo vloženom rámčeku a niektoré prehliadače v ňom nepovolia mikrofón.
  Ak 🎤 nebude fungovať, dá sa tá istá aplikácia (priečinok `site/`) zverejniť ako samostatná stránka (napr. GitHub Pages zadarmo).
  Pri prvom otvorení sa vtedy zadá URL skriptu a PIN.
- Endpoint kategórií výdavkov (`/cashflowcategories`) nie je v oficiálnej dokumentácii FLOWii.
  Ak ho FLOWii nevráti, vyberiete kategórie ručne v Nastaveniach.
- Po 8 nesprávnych PIN-och sa aplikácia na 10 minút zablokuje.
