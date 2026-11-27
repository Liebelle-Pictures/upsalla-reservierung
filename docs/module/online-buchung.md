# Modul: Online-Buchung (widget public de rezervare)

> Concept pentru Claude Code. Citește tot documentul înainte de prima linie de cod.
> Lucrează **o singură fază pe sesiune**, în ordine. La finalul fiecărei faze: `npm run build`
> fără erori → commit → bifează faza în secțiunea „Status” de la final.

## 0. Ce construim

O pagină publică, fără login: **`freizo.app/buchen/upsalla`**. Părinții o deschid de pe
upsalla-kinderpark.de (buton „Jetzt online buchen”), aleg data, slotul și loja, introduc
datele de contact și plătesc **Anzahlung 20%** prin Stripe Checkout. Rezervarea apare imediat
în calendarul Freizo (GELB), iar după plată devine GRÜN.

**Ce NU construim:**
- Alegerea meniului (se face la fața locului, în park)
- Rezervări de grup (`Gruppen`), încă neclarificate cu Upsalla, deci online dezactivate
- Cont sau login pentru clienți
- Modificare/anulare online de către client (rămâne prin telefon/Lena/staff)

## 1. Reguli obligatorii pentru acest repo

- **Next.js 16.2.9**, nu 14. Înainte de orice cod nou citește ghidul relevant din
  `node_modules/next/dist/docs/` (vezi `AGENTS.md`). Middleware-ul se numește `src/proxy.ts`.
- Textele din interfață și comentariile în **germană**. Clientul e tutuit la plural, ca Lena:
  „ihr/euch”.
- Accesul la DB din rutele publice se face **exclusiv server-side** prin `supabaseAdmin`
  (service role). Niciun acces anon/RLS din browser.
- Migrațiile SQL **nu** se rulează din terminal. Scrii fișierul în `supabase/migrations/`,
  iar Valeriu îl rulează manual în Supabase Dashboard → SQL Editor. Oprește-te și spune-i
  când e nevoie.
- Nu strica fluxurile existente (Lena, staff, cron-uri). Orice schimbare în cod comun
  (Stripe, webhook, disponibilitate) trebuie să păstreze comportamentul actual pentru Lena și staff.
- SMS-uri: doar caractere GSM-7 (fără „–” „—”, vezi comentariile existente), linkuri scurte.

## 2. Date existente (verificate în cod 28.10.2026, logen live 31.10.2026)

**Logen** (tabel `logen`, standort Wuppertal `00000000-0000-0000-0000-000000000001`), 12 în total.
Valori live, verificate de Valeriu pe 31.10.2026 (toate `aktiv = true`):

| Lojă | max_kinder | ist_babywelt | kapazitaet_flexibel | verfuegbarkeit_regel | online |
|---|---|---|---|---|---|
| Anna & Elsa, Einhorn Regenbogen, Einhorn Schloss, Marvel Spiderman, Paw Patrol Jungs, Paw Patrol Mädchen, Safari | 16 | false | false | NULL | da |
| Babywelt Junge, Babywelt Märchen | 20 | true | false | NULL | da |
| BBQ Zelt | 20 | false | true | NULL | da |
| Runde Tische unten | 18 | false | false | `KEIN_WE_NACHMITTAG` | da |
| Gruppen | 150 | false | true | `NUR_WOCHENTAG` | **NU** (`online_buchbar = false`) |

✅ Regula `SA_SO_SLOT1` din migrația 004 e învechită. În DB e `KEIN_WE_NACHMITTAG`, pe care
`logeIstVerfuegbarFuerSlot` o cunoaște deja, deci codul existent e corect.
`reserviere_online` citește `max_kinder` din DB, nu are nicio valoare fixă.

⚠️ În DB există rezervări `INTERN_GESPERRT` cu <10 copii (ex. 6 sau 8). După regulile Lenei, lângă
ele s-ar mai putea rezerva un al doilea grup. **Online**, un `INTERN_GESPERRT` blochează slotul complet.
(Pentru Lena nu s-a schimbat nimic. Dacă trebuie aliniat, e un task separat.)

**Reguli de capacitate** (identice cu `api/lena/verfuegbarkeit` și `api/lena/reservierungen`):
- Loje normale: max 2 grupuri pe slot. Un grup cu ≥10 copii blochează loja exclusiv. Al doilea
  grup e posibil doar dacă ambele au <10 copii și suma ≤ `max_kinder`. Rest minim afișat: 6.
- `kapazitaet_flexibel`: un singur grup pe slot. Online limitezi la `max_kinder`.
- Rezervările cu `status='STORNIERT'` nu ocupă loc.

**Sloturi și prețuri:** se refolosesc `src/lib/utils/zeitslots.ts`, `src/lib/utils/preise.ts`
și `istPreisteuerterTag()` din `src/lib/utils/feiertage.ts` (weekend + sărbători + vacanțe NRW).
Nu duplica niciun preț și nicio oră în codul nou.

**Tipul rezervării online:** `ist_babywelt` → `BABYWELT_GEBURTSTAG`, altfel `GEBURTSTAG`.

## 3. Probleme existente care trebuie rezolvate (în fazele de mai jos)

1. **Fără protecție la rezervare dublă în DB.** Constraint-ul UNIQUE a fost șters (004).
   Verificarea se face read-then-insert în TS, deci două cereri simultane pot rezerva
   aceeași lojă. Pentru public e obligatorie o funcție Postgres atomică (faza 2).
2. **Statistica Lena numără orice rezervare cu `erstellt_von IS NULL`**: `src/lib/supabase/queries.ts`
   (getLenaStatistik) și `src/app/api/webhooks/retell/route.ts` (2 locuri). Rezervările
   online ar fi socotite ca Lena. Fix: filtrează după `angenommen_von = 'KI LENA'` (faza 1).
3. **Rutele Lena actualizează numele/emailul unui client existent găsit după telefon.**
   Online asta e interzis (vezi 5.3).
4. **`cancel_url` din Stripe trimite la `/zahlung/abgebrochen`, dar pagina nu există.**
   Creeaz-o în faza 4 (o pagină simplă e suficientă, e folosită și de Lena).
5. **Webhook-ul Stripe trimite emailul de confirmare doar dacă emailul era necunoscut.**
   Online emailul e cunoscut de la început, deci clientul n-ar primi nimic. Vezi 5.4.

## 4. Structura fișierelor (nou = ★, modificat = ✎)

```
docs/module/online-buchung.md                       ★ acest document
supabase/migrations/011_online_buchung.sql          ★
scripts/test-online-doppelbuchung.ts                ★ test de concurență
src/lib/verfuegbarkeit.ts                           ★ logica de disponibilitate, comună Lena + online
src/lib/online-buchung/
  ├── konfiguration.ts                              ★ constante (vorlauf, hold, limite)
  ├── validierung.ts                                ★ validare input
  ├── schutz.ts                                     ★ Turnstile + rate limit
  └── bestaetigung.ts                               ★ SMS + email după plată (idempotent)
src/app/buchen/[standort]/
  ├── page.tsx                                      ★ wizard
  ├── layout.tsx                                    ★ layout public (fără Sidebar staff)
  ├── erfolg/page.tsx                               ★ după plată
  └── abgebrochen/page.tsx                          ★ plată anulată → eliberează slotul
src/components/buchen/                              ★ componente UI ale wizard-ului
src/app/api/buchen/[standort]/
  ├── monat/route.ts                                ★ GET ?monat=YYYY-MM
  ├── tag/route.ts                                  ★ GET ?datum=YYYY-MM-DD
  └── reservieren/route.ts                          ★ POST
src/app/zahlung/abgebrochen/page.tsx                ★ (bug existent, punctul 3.4)
src/app/datenschutz/page.tsx                        ★ sau link către Datenschutz Upsalla (vezi Faza 6)
src/lib/stripe/client.ts                            ✎ opțiuni: valabilitate, success/cancel URL
src/app/api/webhooks/stripe/route.ts                ✎ + checkout.session.expired, + confirmare online
src/app/api/lena/verfuegbarkeit/route.ts            ✎ folosește src/lib/verfuegbarkeit.ts
src/lib/supabase/queries.ts                         ✎ filtru statistică Lena
src/app/api/webhooks/retell/route.ts                ✎ filtru statistică Lena
src/proxy.ts                                        ✎ excepții buchen + api/buchen
next.config.ts                                      ✎ header frame-ancestors pentru /buchen
```

## 5. Specificație tehnică

### 5.1 Migrația `011_online_buchung.sql`

```sql
-- Standort-Slug für öffentliche URL + Schalter
alter table standorte add column if not exists slug text unique;
alter table standorte add column if not exists online_buchung_aktiv boolean not null default false;
update standorte set slug = 'upsalla' where id = '00000000-0000-0000-0000-000000000001';

-- Pro Loge online buchbar? (Gruppen: nein)
alter table logen add column if not exists online_buchbar boolean not null default true;
update logen set online_buchbar = false where name = 'Gruppen';

-- Online-Hold: bis wann blockiert eine unbezahlte Online-Buchung den Slot
alter table reservierungen add column if not exists online_hold_bis timestamptz;
-- Schutz gegen doppeltes Absenden (Client generiert UUID pro Wizard-Durchlauf)
alter table reservierungen add column if not exists idempotenz_schluessel uuid unique;
-- Idempotenz der Bestätigung (SMS/E-Mail nur einmal)
alter table reservierungen add column if not exists bestaetigung_gesendet_am timestamptz;

-- Rate-Limit-Protokoll (nur gehashte IP, DSGVO)
create table if not exists online_buchung_versuche (
  id bigserial primary key,
  ip_hash text not null,
  erstellt_am timestamptz not null default now()
);
create index if not exists online_buchung_versuche_idx on online_buchung_versuche (ip_hash, erstellt_am desc);
alter table online_buchung_versuche enable row level security;  -- keine Policies = nur service_role
```

**Funcția atomică** `reserviere_online(...)`: `SECURITY DEFINER`, `EXECUTE` revocat de la
`public, anon, authenticated` și acordat doar lui `service_role`.
- Parametri (prefix `p_`): standort_id, loge_id, kunde_id, datum, zeitslot, kinder_anzahl,
  erwachsene_anzahl, paket_preis_pro_kind, gesamtbetrag, anzahlung_betrag, notizen,
  idempotenz_schluessel, hold_minuten.
- Pași:
  1. `pg_advisory_xact_lock(hashtext(loge_id::text || datum::text || zeitslot::text))`
  2. Dacă `idempotenz_schluessel` există deja → returnează id-ul existent (fără eroare).
  3. Încarcă loja. Dacă nu există, nu e `aktiv`, nu e `online_buchbar` sau e alt standort → eroare `LOGE_UNGUELTIG`.
  4. Ocupare = rezervările pe loje/dată/slot cu `status <> 'STORNIERT'`, **exclusiv** cele online
     expirate (`angenommen_von='ONLINE' and status='BESTAETIGT_AUSSTEHEND' and online_hold_bis < now()`).
  5. Aplică regulile de capacitate din secțiunea 2. Eroare `SLOT_BELEGT` / `KAPAZITAET` cu text.
  6. INSERT cu `status='BESTAETIGT_AUSSTEHEND'`, `angenommen_von='ONLINE'`, `erstellt_von=null`,
     `online_hold_bis = now() + hold_minuten`.
  7. Returnează `{ id }` sau `{ fehler, hinweis }` (jsonb).
- **Nu** reutiliza rândurile STORNIERT, cum face Lena. Online se face mereu INSERT nou.
- **Implementat în Faza 2, cu abateri față de schița de mai sus:** `typ` nu mai e parametru, funcția îl
  derivă din `ist_babywelt`. Un `INTERN_GESPERRT` în slot blochează complet. Un `idempotenz_schluessel`
  repetat returnează `{ id, wiederholt: true, status }`. Dacă `status = 'STORNIERT'`, clientul are nevoie de cheie nouă.
  Test: `npx tsx --env-file=.env.local scripts/test-online-doppelbuchung.ts`.
- Rezervările online expirate nu sunt anulate în funcție (fără Stripe nu știm sigur că nu s-a
  plătit). Sunt doar ignorate la calculul ocupării. Statusul îl schimbă webhook-ul `expired`
  sau pagina `abgebrochen`.

Nota pentru mai târziu (nu în acest modul): Lena și staff încă nu folosesc lock-ul, deci o
cursă Lena-vs-online rămâne teoretic posibilă. După go-live, ruta Lena poate fi mutată pe aceeași
funcție (task separat).

### 5.2 Disponibilitate: `src/lib/verfuegbarkeit.ts`

- Extrage logica din `src/app/api/lena/verfuegbarkeit/route.ts` într-o funcție pură
  `berechneVerfuegbarkeit({ standortId, datum, nurOnlineBuchbar, ignoriereAbgelaufeneHolds })`.
- Ruta Lena o apelează cu parametrii care păstrează **exact** comportamentul actual
  (răspunsul JSON identic, inclusiv `hinweis_doppelbelegung`).
- Varianta online: `nurOnlineBuchbar=true`, `ignoriereAbgelaufeneHolds=true`.
- Funcție suplimentară `berechneMonatsuebersicht(standortId, 'YYYY-MM')` cu **un singur query**
  pentru toată luna. Returnează pentru fiecare zi: `geschlossen | ausgebucht | wenige | frei`
  (`wenige` = ≤2 combinații lojă/slot libere) și dacă e zi cu tarif de weekend.

- **Implementat în Faza 3, cu abateri:** în loc de `nurOnlineBuchbar` + `ignoriereAbgelaufeneHolds`
  există un singur parametru `modus: 'LENA' | 'ONLINE'`, ca regulile online să nu poată fi amestecate.
  `ONLINE` = exact regulile din `reserviere_online`: doar `online_buchbar`, `INTERN_GESPERRT` blochează complet,
  holds online expirate ignorate, flexibel limitat la `max_kinder`, al doilea grup max 9 copii.
  Online poate fi mai strict decât funcția (ex. `verfuegbarkeit_regel`, pe care funcția SQL nu o verifică →
  Faza 4 trebuie să valideze slotul cu `logeIstVerfuegbarFuerSlot` în `reservieren`), dar niciodată mai larg.
  Ruta Lena verificată identic byte cu byte pe 11 date × GET/POST + 401.
  Logica pură: `berechneFreieSlots(...)` (testabilă fără DB). Zile cu tarif weekend pe lună:
  `ladePreisteuerteTage(von, bis)` în `feiertage.ts` (un singur query pentru vacanțe).
  Test: `npx tsx --env-file=.env.local scripts/test-verfuegbarkeit.ts` (include comparația live cu `reserviere_online`).
  Dev local: `ONLINE_BUCHUNG_SCHALTER_IGNORIEREN=true npm run dev` ignoră `online_buchung_aktiv` (doar în development).

### 5.3 API public

Toate rutele: `export const dynamic = 'force-dynamic'`, rezolvă `[standort]` prin `standorte.slug`,
iar dacă `online_buchung_aktiv=false` răspund cu 404.

**GET `/api/buchen/[standort]/monat?monat=YYYY-MM`**: rezultatul din `berechneMonatsuebersicht`.
Zilele din trecut sau mai devreme de `MIN_VORLAUF_TAGE` și cele după `MAX_VORAUS_TAGE` → `nicht_buchbar`.

**GET `/api/buchen/[standort]/tag?datum=YYYY-MM-DD`**: sloturile, lojele libere, `max_kinder`
rămas, prețul pe copil și ora slotului (`zeitslotZeitraum`). Nu returnează nimic despre alți
clienți, doar disponibilitatea.

**POST `/api/buchen/[standort]/reservieren`**. Body:
```ts
{ datum, zeitslot, loge_id, kinder_anzahl, erwachsene_anzahl,
  vorname, nachname, telefon, email, notizen?,
  agb_akzeptiert: true, datenschutz_akzeptiert: true, newsletter_opt_in: boolean,
  turnstile_token, idempotenz_schluessel, website /* honeypot, trebuie să fie gol */ }
```
Pași:
1. Honeypot gol, Turnstile valid, rate limit (max 5 cereri / 10 min / ip_hash). Altfel 429/400.
2. Validare (`validierung.ts`): dată în fereastra permisă, park deschis, slot existent în ziua
   respectivă, `kinder_anzahl` 1–20, `erwachsene_anzahl` 0–20, telefon valid
   (`istGueltigeTelefonnummer`), email obligatoriu și valid, nume 1–60 caractere, notițe ≤500, ambele bife true.
3. Prețuri server-side: `istPreisteuerterTag` → `berechneGesamtbetrag` → `berechneAnzahlung`.
   **Nu accepta niciodată prețuri din client.**
4. Client: caută după telefonul normalizat.
   - Dacă există: folosește `kunde_id` și **NU modifica** nume/email. Dacă numele introdus diferă,
     adaugă în `notizen`: `Online angegeben: <Vorname Nachname>, <email>`.
   - Dacă nu există: INSERT cu `dsgvo_einwilligung=true` și `newsletter_opt_in` exact cum a bifat.
5. `rpc('reserviere_online', …)` cu `hold_minuten = HOLD_MINUTEN`. La eroare → 409 cu `hinweis`.
6. Stripe Checkout (5.4). Salvează `stripe_session_id`, `stripe_payment_link`.
   Dacă Stripe eșuează → setează rezervarea STORNIERT și răspunde 502.
7. Răspuns `{ checkout_url }`. Browserul face redirect cu `window.top.location.href`
   (funcționează și din iframe).
- **Nu** se trimite SMS la creare. Doar după plată.

### 5.4 Stripe

- `erstelleAnzahlungsSession` primește opțiuni noi (cu default-urile actuale, ca Lena să nu
  se schimbe): `gueltigkeitSekunden` (default 24h), `successUrl`, `cancelUrl`, `metadata`
  suplimentare.
- Online: valabilitate **30 min** (minimul Stripe), `metadata.quelle='ONLINE'`,
  success → `/buchen/[standort]/erfolg?session_id={CHECKOUT_SESSION_ID}`,
  cancel → `/buchen/[standort]/abgebrochen?session_id={CHECKOUT_SESSION_ID}`.
  `customer_email` precompletat. Același `custom_text` cu condițiile de anulare.
- `HOLD_MINUTEN = 35` (5 minute marjă peste valabilitatea Stripe).
- **Webhook `checkout.session.expired`** (nou): dacă rezervarea are `angenommen_von='ONLINE'`,
  status `BESTAETIGT_AUSSTEHEND` și același `stripe_session_id` → `STORNIERT`, fără SMS.
  ⚠️ Valeriu trebuie să activeze evenimentul `checkout.session.expired` în Stripe Dashboard,
  pe endpoint-ul de webhook existent.
- **Webhook `checkout.session.completed`**: logica existentă rămâne. Pentru `angenommen_von='ONLINE'`
  se apelează în schimb `bestaetigeOnlineBuchung(id)` din `bestaetigung.ts`.
- **Pagina `abgebrochen`**: încarcă sesiunea din Stripe. Dacă nu e plătită → `stripe.checkout.sessions.expire`
  + rezervarea STORNIERT (slotul se eliberează imediat) + buton „Neuen Termin wählen”.
- Cron-ul `stripe-abgleich` acoperă deja și online (caută după `metadata.reservierung_id`).
  Verifică doar că apelează tot `bestaetigeOnlineBuchung` pentru rezervările online.
- Caz rar: plata confirmată pentru o rezervare online al cărei hold a expirat, iar slotul a fost
  între timp ocupat de altcineva. Webhook-ul o setează totuși BEZAHLT și creează o înregistrare
  în `kunden_anfragen` („Online-Buchung bezahlt, Slot evtl. doppelt belegt – bitte prüfen”).

- **Implementat în Faza 4, cu abateri/precizări:**
  - `client.ts`: funcție pură `baueAnzahlungsSessionParameter`; opțiuni noi `gueltigkeitSekunden`, `successUrl`,
    `cancelUrl`, `zusatzMetadata` (nu poate suprascrie `reservierung_id`). Textul de storno e în `src/lib/stripe/texte.ts`
    (fără import Stripe, utilizabil în widget). Lena verificată cu `scripts/test-stripe-lena-unveraendert.ts`
    (compară cu funcția reală de la commit-ul `167f2e1`, plus sesiune reală în test mode, plus text SMS).
  - Comutatorul în webhook/cron e `metadata.quelle === 'ONLINE'`: blocul Lena din webhook are **0 linii modificate**.
    Se tratează și `checkout.session.async_payment_succeeded` (doar online).
  - success/cancel URL se construiesc din `request.nextUrl.origin` (merge local, pe Vercel Preview și în producție).
  - `reservieren` răspunde la 409 cu `{ grund, hinweis }`. `grund`: `ABGELAUFEN` / `SCHLUESSEL_VERWENDET`
    → widget-ul generează cheie nouă; `SLOT_BELEGT` / `KAPAZITAET` / `LOGE_UNGUELTIG` → înapoi la pasul 2;
    `IN_BEARBEITUNG` → repetă același request; `BEREITS_BEZAHLT`. O cheie repetată cu rezervarea STORNIERT
    sau cu sesiunea expirată → `ABGELAUFEN` („Die Zeit ist abgelaufen, bitte startet die Buchung neu.”).
  - Căutarea clientului compară telefoanele normalizat (E.164), pentru că în DB formatele sunt amestecate
    (`0…`, `+49…`, cu spații). Clienții noi se salvează `0…` fără spații.
  - Sesiunile online setează explicit `payment_method_types`: `card` (include Apple Pay/Google Pay) + `paypal` / `klarna`
    doar dacă sunt active în cont (citit din `paymentMethodConfigurations`, cache 10 min, fallback `card`).
    Fără SEPA sau alte metode întârziate (hold 30 min). Sesiunile Lenei nu au `payment_method_types` (Dashboard decide, ca înainte).
  - `checkout.session.async_payment_failed` (online) → STORNIERT, fără SMS (plasă de siguranță).
  - Pagina `erfolg` la `complete` + `unpaid`: se reîncarcă de maximum 5 ori, apoi afișează textul final
    „Eure Zahlung wird bearbeitet. Sobald sie bestätigt ist, bekommt ihr SMS und E-Mail.”
  - Turnstile și rate limit nu sunt încă implementate (Faza 6). Marcajul e în `reservieren/route.ts`.
  - Test: `npx tsx --env-file=.env.local scripts/test-online-reservieren.ts` (cu dev server + `stripe listen`),
    `--zahlung` pentru cele 2 plăți manuale de test (linkurile se deschid automat în browser).
  - Verificat 31.10.2026: ambele scripturi verzi, inclusiv plăți reale în test mode (online + Lena);
    SMS și email primite. Lena: BEZAHLT, email preluat din Stripe, `bestaetigung_gesendet_am` rămâne NULL.

### 5.5 Confirmarea: `bestaetigung.ts`

`bestaetigeOnlineBuchung(reservierungId)`, **idempotentă** prin `bestaetigung_gesendet_am`
(UPDATE … WHERE bestaetigung_gesendet_am IS NULL RETURNING → trimite doar dacă a returnat un rând):
- SMS GSM-7, același text ca în webhook-ul actual (termen fix + Restbetrag la fața locului).
- Email `buchungsbestaetigungHtml` + atașament ICS (ca în webhook-ul actual).
- Email de notificare la staff „Neue Online-Buchung”: destinatarul vine din env `STAFF_NOTIFICARE_EMAIL`
  (local `valeriuleo@gmail.com`, producție `upsalla.reservierung@gmail.com`). Dacă variabila lipsește, nu se trimite nimic.

### 5.6 UI: `/buchen/[standort]`

Mobile-first (majoritatea părinților vin de pe telefon), butoane ≥48px, design curat, în
culorile Upsalla, fără Sidebar staff. Wizard în 5 pași, cu bară de progres:
1. **Datum**: calendar lunar din `/monat`. Zile gri = nerezervabile, punct portocaliu = `wenige`.
2. **Uhrzeit & Loge**: sloturile zilei, apoi cardurile lojelor libere (nume, „bis X Kinder”,
   eticheta „Babywelt”). Lojele parțial ocupate apar normal, cu limita corectă de copii.
3. **Personen**: număr copii (stepper, max = limita lojei; dacă e parțial ocupată, max 9),
   număr adulți (stepper). Preț live: „Gesamt X € · Anzahlung heute Y €”, cu nota
   „mindestens 6 Kinder werden berechnet · 3 Begleitpersonen frei”.
4. **Kontakt**: Vorname, Nachname, Telefon, E-Mail, Notizen (opțional),
   checkbox AGB (link `/agb`), checkbox Datenschutz (link), checkbox Newsletter (opțional, nebifat).
   Turnstile. Câmp honeypot ascuns `website`.
5. **Übersicht**: tot rezumatul + condițiile de anulare (același text ca în Stripe)
   → buton „Zahlungspflichtig buchen – Anzahlung Y €” → redirect către Stripe.
- `idempotenz_schluessel` = `crypto.randomUUID()` generat la încărcarea wizard-ului.
- Dacă POST-ul răspunde 409 (slot luat între timp): mesaj prietenos, întoarcere la pasul 2 cu
  disponibilitatea reîncărcată.
- **erfolg**: „Euer Termin ist fix!” + rezumat + „Bestätigung kommt per SMS und E-Mail”.
  Dacă webhook-ul n-a sosit încă: „Zahlung wird bestätigt…” cu reîncărcare automată după câteva secunde.

- **Implementat în Faza 5, cu precizări:**
  - Componente în `src/components/buchen/`: `BuchungsWizard` (client, starea celor 5 pași), `Schritt*`, `Fortschritt`,
    `ui.tsx` (butoane ≥48px), `OeffentlicherRahmen` (logo + footer, folosit și de `/zahlung/abgebrochen`).
    Logica pură e în `wizardLogik.ts` (preț live din `preise.ts`, validare contact, reacția la răspunsurile `reservieren`).
    Test: `npx tsx scripts/test-buchen-wizard.ts`.
  - Culori Upsalla (din CSS-ul upsalla-kinderpark.de) ca token-uri Tailwind `ups-*` în `globals.css`; titluri în Fredoka; logo în `public/buchen/`.
  - Fiecare pas e o intrare în istoricul browserului (butonul „înapoi” de pe telefon = pasul anterior).
  - 409: `ABGELAUFEN`/`SCHLUESSEL_VERWENDET` → cheie nouă, datele rămân, mesaj în Übersicht; `SLOT_BELEGT`/`KAPAZITAET`/`LOGE_UNGUELTIG`
    → pasul 2, `/tag` reîncărcat, loja deselectată; `IN_BEARBEITUNG` → reîncercare automată (max 5 × 2 s); 400 cu `feld` → pasul câmpului.
  - Datenschutz: provizoriu link la `upsalla-kinderpark.de/datenschutzerklaerung` (`konfiguration.ts`), decizia finală în Faza 6.
    `turnstile_token` se trimite `null` până în Faza 6.
- **Faza 5b:**
  - `/tag` returnează pe fiecare lojă `geteilt` (= `teil_belegt`, fără detalii despre celălalt grup) și `bild_url`.
    Card: etichetă scurtă „Geteilte Loge · eigener Tisch” sau „Ganze Loge für euch”; deasupra listei, o singură dată
    (doar dacă există loje geteilt), explicația completă. În Übersicht: caseta lungă „Geteilte Loge – ihr habt euren eigenen Tisch…”.
  - Iconițe SVG proprii, generice (`LogenSymbol.tsx`, alocare după numele lojei, fallback balon), fără personaje/logouri.
  - Fără emoji în widget și în paginile de stare: `StatusSymbol.tsx` (erfolg, warten, zurück, warnung, info, bifă).
  - Migrația `012_logen_bild.sql`: `logen.bild_url` (doar https). Dacă e setată, cardul arată poza, altfel iconița.
    Se încarcă separat (`logenBilder.ts`), deci ruta Lena nu se schimbă, iar fără migrație nu apare nicio eroare.

### 5.7 Securitate și integrare

- `src/proxy.ts`: adaugă `buchen` și `api/buchen` în lista de excepții a matcher-ului (lângă `zahlung|agb|p/`).
- `next.config.ts`: pentru `/buchen/:path*` setează header
  `Content-Security-Policy: frame-ancestors 'self' https://upsalla-kinderpark.de https://www.upsalla-kinderpark.de`.
- Env noi: `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `IP_HASH_SALT`
  (local în `.env.local` + în Vercel). În development, fără chei → Turnstile e sărit, cu log de avertizare.
- `konfiguration.ts`: `MIN_VORLAUF_TAGE = 2`, `MAX_VORAUS_TAGE = 180`, `HOLD_MINUTEN = 35`,
  `STRIPE_GUELTIGKEIT_SEKUNDEN = 1800`, `RATE_LIMIT = { anzahl: 5, minuten: 10 }`.
  Valorile de vorlauf se confirmă cu Upsalla.
- Cron `anfragen-cleanup` (sau unul existent, nu adăuga cron nou): șterge `online_buchung_versuche` mai vechi de 7 zile.

- **Implementat în Faza 6, cu abateri/precizări:**
  - **Datenschutz fără consimțământ:** prelucrarea pentru rezervare se bazează pe Art. 6 Abs. 1 lit. b DSGVO (contract).
    Checkbox-ul Datenschutz a fost scos; deasupra butonului de plată: „Mit der Buchung gelten unsere Datenschutzhinweise.” (link
    `DATENSCHUTZ_URL`). `datenschutz_akzeptiert` nu mai e cerut de server (e ignorat). Clienții noi online: `dsgvo_einwilligung = false`.
    Rămân: checkbox AGB (obligatoriu) și newsletter (opțional, consimțământ real).
  - `schutz.ts`: ordinea în `reservieren` = honeypot → validare → cheie de idempotență existentă (fără Turnstile/rate limit,
    token-urile sunt de unică folosință) → rate limit (5 / 10 min / `ip_hash` = SHA-256(`IP_HASH_SALT`:IP), IP-ul nu se salvează)
    → Turnstile (`siteverify`). Răspunsuri: 400 `feld=turnstile_token`, 429, 503 dacă lipsesc cheile/salt-ul în afara development.
  - Turnstile e în **Übersicht** (nu în Kontakt), chiar deasupra butonului, mod `interaction-only`; după fiecare răspuns care nu e
    redirect, widget-ul se reîncarcă (token nou). Butonul arată „Sicherheitsprüfung…” până vine token-ul.
  - IP: `x-real-ip` (setat de Vercel), altfel primul `x-forwarded-for`.
  - `next.config.ts`: `Content-Security-Policy: frame-ancestors 'self' https://upsalla-kinderpark.de https://www.upsalla-kinderpark.de`
    pe `/buchen/:path*`.
  - Cron `anfragen-cleanup` șterge și `online_buchung_versuche` mai vechi de 7 zile.
  - Local (`.env.local`): cheile publice de test Cloudflare (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`).
  - Test: `npx tsx --env-file=.env.local scripts/test-schutz.ts --http` (Cloudflare live cu chei de test, header CSP, honeypot, 429).
    `test-online-reservieren.ts` trimite câte un `x-real-ip` diferit per request, ca rate limit-ul să nu încurce testul.
- **Ajustări înainte de go-live (31.10.2026):**
  - Newsletter: checkbox-ul a fost scos. În locul lui textul „Etwa einmal im Jahr schicken wir euch ein Angebot für den nächsten
    Kindergeburtstag. Ihr könnt dem jederzeit widersprechen.” Serverul ignoră `newsletter_opt_in`; clienții noi online au mereu `false`.
  - Fișa clientului (dashboard): `dsgvo_einwilligung = false` + prima rezervare `angenommen_von = 'ONLINE'` → „Online-Buchung (Vertrag)”
    (`src/lib/utils/kundeAnzeige.ts`). Exportul Google Sheets e neschimbat.
  - `vercel.json`: `"ignoreCommand": "[ \"$VERCEL_GIT_COMMIT_REF\" != \"main\" ]"` → exit 0 (sare build-ul) pentru orice branch
    în afară de `main`, exit 1 (construiește) pe `main`. Cron-urile neschimbate.

## 6. Faze

Prompt de start pentru fiecare fază în terminal:
`Lies docs/module/online-buchung.md. Wir machen jetzt Phase N. Erst Plan zeigen, dann umsetzen.`

- **Faza 0: pregătire.** Branch `feature/online-buchung`. Citește documentele Next 16 relevante
  (route handlers, dynamic params ca Promise, headers în next.config, proxy).
- **Faza 1: fix statistică Lena** (3.2). Mică și independentă, se poate face deploy imediat.
- **Faza 2: DB.** Migrația 011 + funcția `reserviere_online` + `scripts/test-online-doppelbuchung.ts`
  (20 de apeluri RPC paralele pe aceeași lojă/slot → exact 1 sau 2 reușite, conform regulilor;
  rulează pe o dată de test îndepărtată, apoi șterge datele de test). STOP: Valeriu rulează migrația.
- **Faza 3: disponibilitate.** `src/lib/verfuegbarkeit.ts` + refactor ruta Lena (verifică
  răspuns identic înainte/după pe 3 date: zi de lucru, sâmbătă, zi deja ocupată) + rutele `monat` și `tag` + `proxy.ts`.
- **Faza 4: rezervare + plată.** `reservieren` + extindere Stripe + webhook `expired` +
  `bestaetigung.ts` + paginile `erfolg`, `abgebrochen` și `/zahlung/abgebrochen`.
  Test cu `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.
- **Faza 5: UI wizard.** Componentele din `src/components/buchen/`. Testează pe viewport 375px.
- **Faza 6: protecție + legal.** Turnstile, rate limit, honeypot, header iframe, link Datenschutz.
- **Faza 7: go-live direct în producție** (fără Vercel Preview, decizie 31.10.2026). Pașii exacți: secțiunea 6b.

## 6b. Faza 7: go-live în producție (pașii lui Valeriu)

Principiu: codul ajunge în producție **cu widget-ul oprit** (`standorte.online_buchung_aktiv = false` → toate rutele
`/buchen/...` și `/api/buchen/...` răspund 404). Pornirea e un singur UPDATE în DB, oprirea la fel, fără deploy.
Baza de date e una singură (migrațiile 011 și 012 sunt deja rulate și sunt compatibile cu codul vechi).

**Verificat local înainte de merge (31.10.2026):** `next build` + `next start` **fără** `NEXT_PUBLIC_TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY`, `IP_HASH_SALT`, `STAFF_NOTIFICARE_EMAIL` (dar cu variabilele vechi): build OK, dashboard 200/307,
Lena `verfuegbarkeit` 200 (401 fără cheie), `/zahlung/abgebrochen` și `/agb` 200, widget + API online 404.
Dacă cineva pornește comutatorul fără chei, `reservieren` răspunde 503 (nu se poate rezerva neprotejat).

**Pasul 1: merge în `main` și deploy (widget-ul rămâne oprit)**
1. Local: `git checkout main && git pull`, apoi `git merge --no-ff feature/online-buchung`.
2. `npm run build` local trebuie să treacă. Apoi `git push origin main`.
3. Vercel construiește doar `main` (vezi `ignoreCommand` în `vercel.json`). Aștepți deployment-ul „Ready”.
4. Notezi în Vercel → Deployments care era deployment-ul de producție **dinainte** (pentru pasul 5).
5. Verificare în browser: `https://<domeniu-productie>/buchen/upsalla` → **404**, `/api/buchen/upsalla/monat?monat=2026-11` → **404**.

**Pasul 2: Lena funcționează normal în producție**
1. Un apel de test la Lena: întrebi de disponibilitate pentru o zi, eventual faci o rezervare de test pe o dată îndepărtată.
2. Dashboard → calendar: rezervarea de test apare corect. O anulezi apoi ca de obicei.
3. Dashboard → Lena-Statistik: apelul de test e numărat, cifrele arată ca înainte.
4. Vercel → Logs: fără erori noi la `/api/lena/...` și `/api/webhooks/retell`.

**Pasul 3: variabile în Vercel Production + Stripe, apoi redeploy**
1. Cloudflare → Turnstile → widget nou, hostname = domeniul de producție al aplicației (cel din care se servește
   `/buchen/upsalla`; nu e nevoie de upsalla-kinderpark.de). Mod „Managed”.
2. Vercel → Settings → Environment Variables, **doar Production**:
   - `NEXT_PUBLIC_TURNSTILE_SITE_KEY` = Site Key din Cloudflare
   - `TURNSTILE_SECRET_KEY` = Secret Key din Cloudflare
   - `IP_HASH_SALT` = valoare nouă din `openssl rand -hex 32` (alta decât cea locală)
   - `STAFF_NOTIFICARE_EMAIL` = `upsalla.reservierung@gmail.com`
3. Stripe Dashboard (**live mode**) → Developers → Webhooks → endpoint-ul existent `/api/webhooks/stripe` → adaugi evenimentele
   `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
   (`checkout.session.completed` rămâne). Secretul endpoint-ului nu se schimbă.
4. Vercel → Deployments → ultimul deployment de producție → **Redeploy** (necesar: `NEXT_PUBLIC_*` se citește la build).
5. Verificare: `/buchen/upsalla` tot **404** (comutatorul e încă oprit).

**Pasul 4: pornire + rezervare reală cu suma minimă, apoi storno + rambursare**
1. Supabase → SQL Editor: `update standorte set online_buchung_aktiv = true where slug = 'upsalla';`
2. Deschizi `/buchen/upsalla` pe telefon. Suma minimă: o zi **de lucru la cel puțin 7 zile distanță** (vezi pct. 5), 1 copil,
   0 adulți → se facturează 6 copii × 23 € = 138 €, **Anzahlung 27,60 €**. Contact: telefonul și emailul tău. Card real (Stripe live).
3. Verifici:
   - pagina „Euer Termin ist fix!” după plată;
   - SMS de confirmare și email cu atașament ICS la tine;
   - emailul „Neue Online-Buchung” la `upsalla.reservierung@gmail.com`;
   - calendarul Freizo: rezervarea e GRÜN, la loja/ora aleasă, `angenommen_von = ONLINE`;
   - Lena-Statistik **nu** numără rezervarea online; fișa clientului arată „Online-Buchung (Vertrag)”.
4. (Recomandat) Al doilea test fără plată: începi o rezervare, pe pagina Stripe apeși „Zurück” → pagina „Zahlung abgebrochen”,
   iar slotul e imediat din nou liber în widget.
5. Storno: în Freizo anulezi rezervarea ca de obicei. Dacă termenul e la **≥ 7 zile**, Freizo face **automat** rambursarea
   integrală prin Stripe și trimite SMS-ul de storno („…wird innerhalb von 5-10 Werktagen erstattet”). Verifici în Stripe Dashboard
   → Payments că plata de 27,60 € apare „Refunded”. **Nu** face încă o rambursare manuală. Doar dacă termenul e < 7 zile (fără
   rambursare automată) sau rambursarea automată a eșuat (Vercel Logs: `[Stripe] Rückerstattung fehlgeschlagen`): Payments → plata →
   **Refund**. Taxa Stripe pentru tranzacție nu se returnează.
6. Decizie: comutatorul rămâne pornit (go-live) sau îl oprești (`... set online_buchung_aktiv = false ...`) până e gata butonul
   de pe upsalla-kinderpark.de.

**Pasul 5: rollback**
1. **Cel mai rapid (secunde, fără deploy):** `update standorte set online_buchung_aktiv = false where slug = 'upsalla';` →
   widget-ul și API-ul online dau imediat 404; Lena/staff nu sunt afectate.
2. **Dacă e afectat altceva (Lena, dashboard, webhook-uri):** Vercel → Deployments → deployment-ul de producție notat la pasul 1.4
   → ⋯ → **Promote to Production** (instant, fără build). Atenție: după un rollback, Vercel nu mai mută automat noile deploy-uri
   din `main` în producție până nu anulezi rollback-ul (Undo Rollback / Promote pe deployment-ul nou).
3. DB: nu e nevoie de rollback. Migrațiile 011/012 doar adaugă coloane/tabele și funcționează și cu codul vechi.

## 6a. Note din Faza 0 (Next 16.2.9, verificat în `node_modules/next/dist/docs/`)

- **Route handlers**: `params` e **Promise** (accesul sincron e scos complet în 16):
  `export async function GET(req: NextRequest, ctx: RouteContext<'/api/buchen/[standort]/tag'>) { const { standort } = await ctx.params }`.
  `RouteContext` / `PageProps` / `LayoutProps` sunt helper-e globale (generate la `next build`/`next dev`, fără import).
  Query: `request.nextUrl.searchParams`. Body: `await request.json()`.
- **Pagini**: `PageProps<'/buchen/[standort]'>` → `await props.params`, `await props.searchParams`.
  La fel `cookies()` / `headers()` din `next/headers` sunt doar async.
- **`export const dynamic = 'force-dynamic'`** e încă valabil (repo-ul nu are `cacheComponents` activat,
  iar toate rutele Lena îl folosesc deja). GET-urile din route handlers sunt oricum dinamice implicit din v15.
- **Proxy** (`src/proxy.ts`): rulează pe Node.js runtime, matcher-ul trebuie să fie constant.
  Excepțiile actuale sunt în negative lookahead-ul unic:
  `...|api/webhooks|api/lena|api/cron|zahlung|agb|p/).*)`. În Faza 3 adaugi `buchen|api/buchen` în aceeași listă.
  Atenție: lookahead-ul e prefix fără `/`, deci `buchen` exclude și `/buchenXYZ` (acceptabil, ca la `zahlung`).
  `updateSession` redirecționează tot ce nu e exclus și nu e `/auth` către `/auth/login`.
- **Headers în `next.config.ts`**: `async headers() { return [{ source: '/buchen/:path*', headers: [...] }] }`.
  Se aplică **înaintea** proxy-ului, iar la aceeași cheie câștigă ultima regulă.
  `:path*` acoperă și `/buchen/upsalla` și `/buchen/upsalla/erfolg`. `X-Frame-Options` e depășit de `frame-ancestors`.
  Azi `next.config.ts` are doar `serverExternalPackages: ['googleapis']`, deci nu există conflicte.
- `next dev` scrie în `.next/dev`, deci `next build` poate rula în paralel cu dev.

## 7. De făcut de Valeriu (în afara codului)

- [x] Rulează migrația 011 în Supabase (31.10.2026)
- [x] Rulează migrația 012 (`logen.bild_url`) în Supabase (31.10.2026, verificat: coloana există, `http://` respins de CHECK)
- [ ] Opțional: poze per lojă în `logen.bild_url` (URL https, ex. bucket public Supabase Storage)
- [ ] (Faza 7, pasul 3) Stripe Dashboard: webhook + evenimentele `checkout.session.expired`, `checkout.session.async_payment_succeeded`
      și `checkout.session.async_payment_failed`
- [ ] (Faza 7, pasul 3) Vercel: env `STAFF_NOTIFICARE_EMAIL=upsalla.reservierung@gmail.com` (Production)
- [ ] Cont Cloudflare Turnstile (gratuit), widget pentru hostname-ul de producție (+ Preview) → în Vercel:
      `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `IP_HASH_SALT` (Production; Preview poate folosi cheile de test)
- [x] Vercel Preview: renunțăm (31.10.2026). Cauza căderilor (reprodusă local): build fără variabile de mediu →
      `supabaseUrl is required.`. Din `vercel.json` (`ignoreCommand`) Vercel construiește doar `main`.
- [ ] Upsalla: confirmă vorlauf-ul minim (2 zile?) și cât de departe în viitor se poate rezerva
- [ ] Upsalla: textul Datenschutz pentru rezervarea online (Upsalla e operatorul de date, SmartCallService
      e procesator → AVV). Verifică AGB-ul existent (`/agb`)
- [ ] Upsalla/David: butonul „Jetzt online buchen” pe upsalla-kinderpark.de

## 8. Task-uri separate după go-live (nu în acest modul)

- **Normalizarea telefoanelor din `kunden`.** În DB formatele sunt amestecate (`0…`, `+49…`, cu și fără spații;
  la 31.10.2026: 355 × `0…`, 36 × `+…`, 9 × alt format, 141 cu spații). Unele numere sunt salvate fără 0 inițial
  (ex. `15255805519`): nu sunt recunoscute online, iar SMS-urile Twilio către ele eșuează (`zuE164` nu le poate converti).
  De făcut: numără câți clienți au format greșit, stabilește formatul țintă (`0…` fără spații, ca la clienții online)
  și normalizează (cu verificare de duplicate după normalizare). Rutele Lena ar trebui apoi să salveze același format.
- Lena/staff pe funcția atomică `reserviere_online` (vezi 5.1).
- **Lock lipsă la Lena/staff (notat 06.11.2026).** `api/lena/reservierungen`, `api/lena/reservierungen/aendern` și
  `reservierungErstellen` (staff) verifică ocuparea prin citire și apoi inserează, fără lock. Două rezervări simultane pe
  același slot pot trece amândouă (inclusiv peste o rezervare `ganze_loge`). Doar `reserviere_online` folosește
  advisory lock. Comportament existent dinainte, nu se rezolvă în modulul „Ganze Loge”.

## 9. Incident: webhook-ul Stripe din producție nu ajungea (descoperit 02.11.2026)

**Constatare (Valeriu, Stripe live mode):** există un singur webhook endpoint, „Upsalla Reservierung”, cu URL
`https://freizo.app/api/webhooks/stripe` (**fără www**), iar endpoint-ul e **Disabled**.

**Cauza (foarte probabilă):** aplicația rulează pe `www.freizo.app`; Vercel răspunde la `freizo.app/...` cu **308**
(redirecționare spre www, verificat 02.11.2026). Stripe **nu urmează redirecționări**: orice răspuns în afară de 2xx e o
livrare eșuată. După eșecuri repetate, Stripe a dezactivat endpoint-ul. De atunci, plățile Lenei/staff s-au confirmat doar prin:
- `/zahlung/erfolg` (clientul revine din Stripe după plată): status BEZAHLT + SMS + email;
- cron-ul `stripe-abgleich` (zilnic, din 19.10.2026): status + SMS.

**Legătura cu incidentul din 19.10.2026** (plată Lena primită, rezervarea rămasă neplătită; 3 din 214 plăți): exact clienții
care, după plată, **nu** au revenit pe `/zahlung/erfolg` (au închis browserul/aplicația de plată). De aici „niciun tipar comun”.
De confirmat în Stripe → Webhooks → endpoint → *Event deliveries*: răspunsuri 308 și data dezactivării.

**Risc la reactivare (rezolvat înainte):** cu webhook-ul funcțional, la plățile Lenei trimiteau două căi: webhook-ul trimitea SMS-ul
la **fiecare** livrare (Stripe livrează „cel puțin o dată”, și la reîncercări), iar `/zahlung/erfolg` trimitea SMS + email dacă
ajungea înaintea webhook-ului → 2 SMS-uri (texte diferite), uneori 2 emailuri. Test cu 5 livrări simultane pe codul vechi: **5 SMS**.
- Fix: `src/lib/stripe/zahlungsbestaetigung.ts` „rezervă” atomic confirmarea prin `reservierungen.bestaetigung_gesendet_am`
  (aceeași coloană ca la online). Webhook, `/zahlung/erfolg` și `stripe-abgleich` trimit doar dacă rezervarea le reușește.
  Statusul BEZAHLT și preluarea emailului din Stripe rulează ca înainte; textele mesajelor sunt neschimbate.
- Migrația `013_zahlungsbestaetigung_einmalig.sql`: toate rezervările deja BEZAHLT sunt marcate ca confirmate (altfel un webhook
  întârziat sau un link `/zahlung/erfolg` redeschis ar trimite încă o dată).
- Ramura online era deja idempotentă (`bestaetigeOnlineBuchung`).
- Test: `npx tsx --env-file=.env.local scripts/test-zahlungsbestaetigung.ts --http=<dev.log>` (10 rezervări paralele → 1;
  5 webhook-uri simultane → 1 SMS; pe codul vechi: 5).

**Ordinea de reactivare:** (1) migrația 013 în Supabase → (2) deploy cu fix-ul → (3) Stripe: URL cu www + evenimente + Enable,
același secret ca `STRIPE_WEBHOOK_SECRET` din Vercel Production → (4) test event din Stripe → 200.
**Nu** retrimite („Resend”) evenimentele vechi eșuate: blocul Lena din webhook setează BEZAHLT fără să verifice statusul, deci un
`checkout.session.completed` vechi ar putea muta pe BEZAHLT o rezervare anulată între timp (comportament existent, task separat).

## 10. Modul „Ganze Loge reservieren” (branch `feature/ganze-loge`, din 06.11.2026)

**Context:** un client cu 7 copii a crezut că are toată loja (cardul arăta „Ganze Loge für euch” și „bis 16 Kinder”).
Regula reală: de la 10 copii loja e exclusivă; cu 1–9 copii grupa are un tisch, iar al doilea tisch poate fi rezervat de
altă grupă. BBQ Zelt (`kapazitaet_flexibel`) e mereu o singură grupă. Nou: un grup mic poate rezerva toată loja contra cost.

**Regula:** `ganze_loge = true` blochează loja exclusiv, exact ca o grupă cu ≥10 copii, peste tot unde se calculează
ocuparea (`reserviere_online`, `verfuegbarkeit.ts` LENA + ONLINE, rutele Lena `reservierungen` și `aendern`, acțiunea staff,
calendarul staff). Se facturează minimum `GANZE_LOGE_MIN_KINDER = 10` copii la prețul zilei (`berechneGesamtbetrag` +
`istPreisteuerterTag`); `kinder_anzahl` rămâne cel real. Cu ≥10 copii sau pe BBQ Zelt, `ganze_loge` e ignorat.

**Migrația `014_ganze_loge.sql`:** coloana `reservierungen.ganze_loge boolean not null default false` și
`reserviere_online` cu `p_ganze_loge boolean default false` (drop + create într-o singură tranzacție). Compatibilă cu
codul vechi: apelul fără `p_ganze_loge` (13 parametri, cum trimite `main`) funcționează identic. Verificare după rulare:
`npx tsx --env-file=.env.local scripts/test-migration-014.ts`.

**Implementare (branch `feature/ganze-loge`):**
- Regula comună: `src/lib/utils/belegung.ts` (`istExklusiveBelegung`, `pruefePersonalBelegung`); preț:
  `preise.ts` (`GANZE_LOGE_MIN_KINDER`, `istGanzeLogeWirksam`, `abrechnungsKinder`, `berechneGeburtstagsBetrag`).
- Widget: pașii Datum → Kinder → Uhrzeit & Loge → Kontakt → Übersicht. Lojile se filtrează după `max_kinder` din API-ul
  `tag` (nou: `flexibel`). Regula în două căsuțe deasupra listei, eticheta de pe card după numărul de copii, checkbox
  „Ganze Loge nur für euch (+X €)” sub cardul selectat (diferența calculată cu prețul zilei alese).
- Server online: `ganze_loge` din cerere → `istGanzeLogeWirksam` → preț pentru min. 10 copii → `p_ganze_loge`.
- Lena: textele neschimbate; doar condiția „exklusiv” ține cont de `ganze_loge` (anlegen, ändern, verfuegbarkeit).
  Lena nu mută o rezervare `ganze_loge` într-un slot ocupat; la schimbarea numărului de copii păstrează prețul pentru 10.
- Staff: checkbox „Ganze Loge (exklusiv)” în Neu și Bearbeiten (la Bearbeiten: refuzat dacă în slot e altă grupă);
  „Ganze Loge” în calendar (card întreg, fără „zweite Gruppe”), detalii, Tagesübersicht (și varianta tipărită;
  `TagesuebersichtPDF.tsx` e încă un stub gol).
- Confirmare online: SMS cu „ Ganze Loge für euch.” (GSM-7), email/ICS „Loge (ganze Loge)”, email staff cu rândul
  „Ganze Loge”. Confirmările pe drumul Lena/staff (webhook, erfolg, cron) rămân neschimbate.
- Fix găsit pe parcurs: Lena și staff refolosesc un rând STORNIERT din același slot (`update`). Câmpurile nesetate
  rămâneau vechi: un `bestaetigung_gesendet_am` vechi (Migrația 013) ar fi blocat confirmarea plății noii rezervări,
  un `ganze_loge` vechi ar fi blocat loja. Acum se resetează explicit (`ganze_loge`, `bestaetigung_gesendet_am`,
  `online_hold_bis`, `idempotenz_schluessel`). Verificat 06.11.2026: niciun rând afectat în DB.
- Teste: `test-ganze-loge.ts` (dev server; 7 copii → 230 € zi lucrătoare, 270 € sâmbătă și Vinerea Mare; blocare
  online/Lena/staff; ignorat la 12 copii și BBQ), `test-migration-014.ts`, `test-buchen-wizard.ts`,
  `test-stripe-lena-unveraendert.ts`, `lena-snapshot.ts` (main vs. branch: 150 zile × GET/POST identice; cu o rezervare
  `ganze_loge` singura diferență e slotul ei).

**Ordinea de go-live:**
1. ✅ (06.11.2026) Migrația 014 în Supabase (SQL Editor), cu codul vechi încă pe `main`; interogarea de control → o singură semnătură,
   terminată cu `p_ganze_loge boolean DEFAULT false`.
2. ✅ (06.11.2026) Verificare că widget-ul live merge: `scripts/test-migration-014.ts` verde (apelul vechi reușește) + o deschidere a
   `/buchen/upsalla` până la Übersicht.
3. Merge `feature/ganze-loge` → `main` + deploy (doar după confirmarea lui Valeriu).

## 11. Hinweis pro Loge (BBQ Zelt draußen) — branch `feature/logen-hinweis`, 24.11.2026

**Cerință Upsalla:** BBQ Zelt e un cort în exterior, încălzit cu radiatoare pe gaz. Clientul trebuie să afle asta înainte
să rezerve, online și la telefon. Soluție generală: orice lojă cu `logen.hinweis` îl afișează, fără cod special pentru Zelt.

- **Migrația 015** (rulată 24.11.2026): `logen.hinweis` (text complet) + `logen.hinweis_kurz` (etichetă, max. 40 caractere),
  completate pentru BBQ Zelt.
- **Widget:** eticheta `hinweis_kurz` cu termometru pe card; caseta cu textul complet sub cardul selectat și în Übersicht
  (rândul Loge). Lojile cu hinweis stau la finalul listei (API `tag`, sortare stabilă).
- **Emailuri de confirmare:** caseta „Bitte beachten” în toate (online, webhook Stripe, `/zahlung/erfolg`, staff),
  prin `logeHinweis` în `buchungsbestaetigungHtml`. Fără hinweis, HTML-ul e byte cu byte cel de dinainte.
- **Lena:** `api/lena/verfuegbarkeit` adaugă `hinweis` doar la lojile care îl au, ca ultim câmp; `hinweis_kurz` nu ajunge
  la Lena. Regula din prompt (spune hinweis-ul și întreabă înainte de create_reservation; BBQ Zelt după lojile din interior)
  se publică în Retell separat (vezi 13).
- **Teste:** `scripts/test-logen-hinweis.ts [--http]`; comparația Lenei `main` ↔ branch (150 zile): după eliminarea
  `hinweis`, 0 diferențe; `hinweis` doar la BBQ Zelt, ca ultim câmp.

## 12. Mai multe grupuri pe slot la loja „Gruppen” — branch `feature/logen-hinweis`, 24.11.2026

**Cerință Upsalla:** loja Gruppen (Kita/școală) trebuie să primească oricâte grupuri în același slot. BBQ Zelt rămâne
cu un singur grup.

- **Migrația 016** (rulată 24.11.2026): `logen.max_gruppen integer default 1`, evaluată doar la lojile flexibile
  (`kapazitaet_flexibel`): `1` = un grup pe slot, `n` = maxim n, `null` = nelimitat. Gruppen = `null`, BBQ Zelt = 1.
  Lojile tematice păstrează regula cu 2 tische.
- **Regula comună** în `src/lib/utils/belegung.ts`: `maxGruppenDerLoge`, `flexibleLogeHatPlatz` (o rezervare
  `INTERN_GESPERRT` în slot blochează mereu loja), `pruefePersonalBelegung` (staff).
- **Schimbare confirmată de Valeriu:** `max_gruppen` se aplică și rezervărilor de tip `GRUPPE` pe lojile flexibile (înainte
  `GRUPPE` sărea peste orice verificare). BBQ Zelt e acum cu adevărat un singur grup, la Lena și la staff.
- **Lena:** `verfuegbarkeit` (modul LENA) oferă Gruppen și când are deja grupuri (același format JSON); `reservierungen`
  și `aendern` folosesc `max_gruppen`. **Limita zilnică** `LENA_GRUPPEN_MAX_KINDER_PRO_TAG = 200`
  (`src/lib/lena/gruppen.ts`, `null` = fără limită): suma copiilor din rezervările `GRUPPE` ale zilei + grupul nou;
  peste limită Lena primește un `hinweis` și trimite cererea cu `notiz_fuers_team` (ca la grupurile peste 150 de copii).
  Se aplică și la `aendern` când se schimbă data sau numărul de copii. Staff-ul nu are limită.
- **Protecția anti-duplicat a Lenei** (aceeași lojă și dată în 15 minute): la lojile cu mai multe grupuri contează doar dacă
  e **același telefon**; altfel două grădinițe diferite în același sfert de oră s-ar bloca reciproc. Celelalte loje: neschimbat.
- **Online:** neschimbat (`reserviere_online` și modul ONLINE: lojile flexibile au un grup; Gruppen nu e online).
- **Calendar staff:** celula unei loje cu mai multe grupuri arată lista tuturor grupurilor (nume, status, copii), totalul
  și butonul „+ Weitere Gruppe” (`GruppenListe.tsx`). BBQ Zelt: card întreg, fără „+ Zweite Gruppe” (era greșit).
- **Tagesübersicht:** la mai multe grupuri în aceeași lojă: „Gruppe i/n · zus. X Kinder”.
- **Teste:** `scripts/test-gruppen-loge.ts` (dev server; `--behalten` / `--aufraeumen` pentru capturi); comparația Lenei
  `main` ↔ branch: în afară de `hinweis`, singura diferență = Gruppen oferită în cele 5 zile reale cu un grup existent.

## 13. Publicarea în Retell (Lena) — pachet comun pentru 11 + 12

Agent „Lena-Upsalla- Production” (`agent_62b509e2…`), LLM `llm_251384ef…`, versiunea activă înainte: **68**
(backup local, în afara git: `retell/backup-2026-11-24/`). Cheia API: `RETELL_API_KEY` în `.env.local`.
Pachetul (publicare doar după „publică” de la Valeriu):
1. prompt nou (`retell/lena-system-prompt.txt`): regula hinweis/BBQ Zelt + regulile noi pentru grupuri;
2. baza de cunoștințe completă (fișierul local; Retell avea versiunea din 16.09, fără regulile de grupuri din 18.09);
3. URL-urile celor 7 tool-uri: `https://freizo.app/…` → `https://www.freizo.app/…` (header-ele neschimbate).

**Publicat 24.11.2026:** `POST /create-agent-version` (base 68) → ciornă v69 (agent + LLM); `PATCH /update-retell-llm`
(prompt + URL-uri; un LLM publicat nu poate fi modificat, de aceea întâi ciorna); `POST /publish-agent-version` v69.
Baza de cunoștințe: documentul nou adăugat (`kb_source_82951a97…`), sursa veche (`kb_source_00da0b51…`) ștearsă. Baza de
cunoștințe nu are versiuni: schimbarea e imediat live. Verificat prin API: agent v69 publicat, prompt = fișierul local,
7 URL-uri pe www, header-ele identice cu v68. Rollback: `POST /create-agent-version` cu `base_version: 68` + publicare,
iar baza de cunoștințe din `retell/backup-2026-11-24/wissensdatenbank-retell.txt`.

## 14. Plan (neexecutat): cheie proprie pentru Lena → Freizo

**Situația (24.11.2026):** `LENA_API_KEY` din Freizo (header `x-api-key` al tool-urilor Lenei) are aceeași valoare ca
cheia API a contului Retell. Cine are acces la env-ul Freizo/Vercel are acces complet la contul Retell.
**Ordinea sigură:**
1. Generez o cheie nouă, aleatoare (32+ octeți), doar pentru Freizo: `LENA_API_KEY_NEU`.
2. `pruefeLenaAuth` acceptă **temporar ambele** chei (veche + nouă), cu log care cheie a fost folosită. Deploy.
   Valeriu pune `LENA_API_KEY_NEU` în Vercel (Production) înainte de deploy.
3. În Retell: header-ul `x-api-key` al celor 7 tool-uri trece pe cheia nouă (o publicare nouă, cu diferențele arătate).
4. Test: apeluri la telefon (verfuegbarkeit, rezervare, căutare) + log-urile arată doar cheia nouă câteva zile.
5. Cheia veche e scoasă din `pruefeLenaAuth` și din env-ul Freizo (Vercel + `.env.local`); `LENA_API_KEY` = cheia nouă.
   `RETELL_API_KEY` rămâne doar pentru administrarea Retell (local, nu în Vercel).
Rollback la orice pas: Freizo acceptă încă ambele chei până la pasul 5.
## 15. Babywelt nu se mai împarte (o singură grupă pe slot) — branch `feature/babywelt-exklusiv`, 27.11.2026

**Cerința Upsalla:** lojile Babywelt (Junge, Märchen) nu pot fi împărțite între două grupuri. De acum
primesc **o singură grupă pe slot**, indiferent de numărul de copii (maxim 20).
**Prețul rămâne pe copil**, fără minim de 10 copii (decizia din 27.11.2026).

**Regula (coloana `logen.teilbar`, migrația 017):**
- `teilbar = false`: un singur grup pe slot; „Ganze Loge” nu are efect (salvat `false`, fără supliment).
- `teilbar = true` (default): regula cu mesele, ca până acum (2 mese, exclusiv de la 10 copii).
- Lipsă / nu e încărcată → teilbar (`logeIstTeilbar`).
- Se poate aplica oricând și altei loje: `update logen set teilbar = false where name = '…'`, fără deploy.

**Unde se aplică:**
- `reserviere_online` (migrația 017, aceeași semnătură ca 014);
- `verfuegbarkeit.ts` (LENA + ONLINE): o lojă care nu e `teilbar` și are deja o grupă nu mai apare, nu există `teil_belegt`;
- Lena `reservierungen` + `aendern`: refuz cu hinweis („Babywelt-Logen werden nicht geteilt”);
- staff: `pruefePersonalBelegung(..., { teilbar })`; formularul nu mai afișează căsuța „Ganze Loge” și nici nota „halbe Loge”;
- widget: API-ul `tag` trimite `flexibel = true` pentru lojile care nu sunt `teilbar` → eticheta „Ganze Loge für euch”, fără opțiunea „ganze Loge”; textul regulii: „ab 10 Kindern und in der Babywelt: die ganze Loge gehört euch”;
- calendarul: un card întreg, fără „+ Zweite Gruppe”.

**Date existente:** sloturile deja împărțite rămân neatinse (de exemplu 28.11.2026, Babywelt Junge, slotul 1:
Romakh 9 + Temel 6). Calendarul le afișează în continuare pe amândouă.

**Ordinea de go-live:**
1. Valeriu rulează **migrația 017** în SQL Editor (înainte de deploy: codul nou citește `teilbar`).
2. `npx tsx --env-file=.env.local scripts/test-babywelt-exklusiv.ts --db` (curăță singur datele de test).
3. Lena snapshot main vs. branch (`scripts/lena-snapshot.ts`): diferă doar sloturile Babywelt cu o grupă.
4. Merge + deploy.
5. Retell: prompt-ul (REGEL DOPPELBELEGUNG + rândul Babywelt) și baza de cunoștințe → publicare **doar după „publică”**.

**Status 27.11.2026:** migrația 017 rulată, test `--db` verde, snapshot Lena main vs. branch: doar 3 sloturi
Babywelt Märchen cu o grupă dispar (28.11 s1+s2, 18.12 s1), restul byte-identic. Merge `5931c56`, deploy Ready.

**Retell v70 publicat (27.11.2026):** ciornă din v69 → doar `general_prompt` schimbat (verificat: restul LLM/agent
identic cu v69) → publicat ca „v70 Babywelt nicht teilbar”. Baza de cunoștințe: sursa nouă
`kb_source_95c6dd21988cbb2b` („…Wissensdatenbank fuer Lena (2026-11-27).txt”, conținut identic cu fișierul local),
sursa veche `kb_source_82951a97542a1871` ștearsă. Backup v69 în `retell/backup-2026-11-27/` (ignorat de git, cheie mascată).
Rollback: `create-agent-version` cu `base_version: 69` + publicare; baza de cunoștințe din fișierul de la `ae86175^`.

## Incident 24.11.2026: rezervări Lena în `zeitslot = 2` în zile lucrătoare (branch `fix/zeitslot-pruefung`)

**Simptom (Upsalla):** pe 24.11 calendarul arăta 3 rezervări, Tagesübersicht 4. Marvel Spiderman – Oberfeld (Lena, plătit)
avea `zeitslot = 2` într-o zi lucrătoare (acolo există doar slotul 1, 15:00–19:00) → lipsea din calendar, loja părea liberă.

**Diagnoză (doar citire):** 7 rezervări nestornate cu slotul 2 în zile fără preț de weekend, toate de la KI LENA: 2 viitoare
(24.11 Oberfeld, 14.12 Dahlhaus) și 5 trecute (10.09, 16.09, 09.10, 16.10, 02.11); 5 dintre ele se suprapuneau cu o
rezervare în slotul 1 al aceleiași loje (verificarea de ocupare filtrează după `zeitslot`). Clienții au primit totuși ora
corectă (slotul 2 în zi lucrătoare se afișează tot 15:00–19:00).
**Cauză:** în apelul Retell (11.11, agent v68) `check_availability` a întors doar slotul 1, dar Lena a întrebat
„vormittags oder nachmittags?” și a trimis `zeitslot: 2`; `api/lena/reservierungen` nu verifica dacă slotul există în ziua
respectivă. Același defect: `aendern` (mutare pe altă dată păstra slotul vechi) și formularul staff Neu.

**Corecție date (rulată de Valeriu, 24.11.2026):** Oberfeld 24.11 și Quick 10.09 → `zeitslot = 1` (slotul 1 liber).
14.12 Einhorn Schloss (Dahlhaus 6 copii + Weber 7 copii): decide Upsalla (mutare sau loje împărțită). Conflictele din trecut
rămân neatinse.

**Fix:**
1. `slotExistiertAmTag` + `hinweisSlotGibtEsNicht` în `zeitslots.ts` (sursă comună; `slotExistiert` online o folosește).
2. Lena `reservierungen`: slot inexistent → hinweis („nur einen Termin: 15:00–19:00 Uhr (zeitslot=1) … erneut aufrufen”),
   fără rezervare (refuz, nu corecție automată: Lena trebuie să confirme ora cu clientul).
3. Lena `aendern`: același control când se schimbă data sau slotul.
4. Staff Neu: mesaj de eroare.
5. Calendar: `nichtAngezeigteReservierungen` + banda „⚠ … passt nicht ins Raster dieses Tages” (slot inexistent sau lojă
   inactivă) — calendarul nu mai poate ascunde o rezervare.
6. Cron zilnic `staff-benachrichtigung`: email separat către staff pentru rezervări viitoare în sloturi inexistente
   (`src/lib/zeitslotPruefung.ts`).
7. Retell (pachetul „publică”): „Liefert check_availability nur zeitslot 1, NIE nach vormittags/nachmittags fragen.”
8. Test: `scripts/test-zeitslot-pruefung.ts` (dev server; `TEST_BASIS_URL` pentru alt port).

## Status

- [x] Faza 0  - [x] Faza 1  - [x] Faza 2  - [x] Faza 3
- [x] Faza 4  - [x] Faza 5  - [x] Faza 6  - [ ] Faza 7
