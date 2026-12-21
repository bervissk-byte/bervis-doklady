# BERVIS Doklady → FLOWii

Odfotíte doklad, aplikácia ho prečíta, navrhne kategóriu (Materiál / Réžia / Mzdy) a zákazku
a zapíše výdavok do FLOWii. Fotka sa uloží do Google Drive.

- `src/` – server v Google Apps Script (`Kod.gs`) a stránky servírované priamo zo skriptu.
- `docs/` – tá istá aplikácia ako samostatná stránka (GitHub Pages), kde funguje aj mikrofón.
  Pri prvom otvorení sa zadá adresa skriptu (končí na `/exec`) a PIN.
- `web/` – zdroj stránok; `python3 build.py` z neho vygeneruje `src/*.html` a `docs/`.

V repozitári nie sú žiadne heslá ani kľúče. Zadávajú sa v aplikácii v ⚙️ Nastaveniach
a ukladajú sa do vlastností skriptu v Google účte. Postup nasadenia je v `NAVOD.md`.
