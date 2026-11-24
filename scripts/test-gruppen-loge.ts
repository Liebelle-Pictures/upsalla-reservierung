// Test: mehrere Gruppen pro Slot in der Loge „Gruppen“ (Migration 016, docs/module/online-buchung.md 12).
// Braucht einen laufenden Dev-Server dieses Branches (Lena-Routen per HTTP).
//
//   npx tsx --env-file=.env.local scripts/test-gruppen-loge.ts           # räumt am Ende auf
//   npx tsx --env-file=.env.local scripts/test-gruppen-loge.ts --behalten # Testdaten bleiben (für Kalender-Fotos),
//                                                                         # danach: --aufraeumen
//
// A. rein: max_gruppen, Tageslimit, Personal-Regel, Verfügbarkeit (LENA)
// B. Lena (HTTP, Mittwoch im Jahr 2099):
//    - zwei Gruppen verschiedener Kunden im selben Slot der Loge Gruppen → beide OK
//    - dieselbe Telefonnummer gleich nochmal → Duplikat-Schutz greift weiterhin
//    - Personal: dritte Gruppe erlaubt (kein Tageslimit) → als Personal-Buchung angelegt
//    - Lena-Verfügbarkeit zeigt die Loge Gruppen trotz 3 Gruppen weiter an
//    - Tageslimit 200: weitere Lena-Gruppe → Hinweis (notiz_fuers_team), keine Buchung; ändern ebenso
//    - BBQ Zelt: erste Gruppe (typ GRUPPE) OK, zweite Gruppe (GRUPPE oder Geburtstag) → abgelehnt
// Alle Testdaten: Datum 2099, Telefonnummern 0000000016x, Notiz „TEST Gruppen-Loge“.

import { createClient } from '@supabase/supabase-js'
import { berechneFreieSlots, type LogeZeile } from '../src/lib/verfuegbarkeit'
import { flexibleLogeHatPlatz, maxGruppenDerLoge, pruefePersonalBelegung } from '../src/lib/utils/belegung'
import { gruppenTageslimitUeberschritten, LENA_GRUPPEN_MAX_KINDER_PRO_TAG } from '../src/lib/lena/gruppen'

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const BASIS = process.env.TEST_BASIS_URL ?? 'http://localhost:3000'
const STANDORT_ID = '00000000-0000-0000-0000-000000000001'
const GRUPPEN_ID = '809a5d75-ae6e-4a99-a433-197324c6d601'
const BBQ_ID = 'e3cf9f14-0d40-4271-b334-da8cdf822512'
const DATUM = '2099-12-02' // Mittwoch
const TELEFONE = ['00000000161', '00000000162', '00000000163', '00000000164', '00000000165', '00000000166']
const NOTIZ = 'TEST Gruppen-Loge'
const LENA_HEADERS = { 'Content-Type': 'application/json', 'x-api-key': process.env.LENA_API_KEY! }

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

function loge(id: string, extra: Partial<LogeZeile> = {}): LogeZeile {
  return { id, name: id, ist_babywelt: false, kapazitaet_flexibel: true, verfuegbarkeit_regel: null, max_kinder: 150, online_buchbar: false, hinweis: null, hinweis_kurz: null, ...extra }
}
const beleg = (logeId: string, kinder: number, status = 'GRUPPENANGEBOT') =>
  ({ loge_id: logeId, zeitslot: 1, kinder_anzahl: kinder, status, angenommen_von: 'Personal', online_hold_bis: null, ganze_loge: false })

function teilA() {
  console.log('\nA. Reine Funktionen')
  pruefe(maxGruppenDerLoge({}) === 1 && maxGruppenDerLoge({ max_gruppen: null }) === null && maxGruppenDerLoge({ max_gruppen: 3 }) === 3, 'max_gruppen: fehlt → 1, null → unbegrenzt, 3 → 3')
  pruefe(flexibleLogeHatPlatz([{}, {}, {}], null), 'unbegrenzt: 4. Gruppe passt')
  pruefe(!flexibleLogeHatPlatz([{}], 1), 'max 1: 2. Gruppe passt nicht')
  pruefe(!flexibleLogeHatPlatz([{ status: 'INTERN_GESPERRT' }], null), 'interne Sperrung blockiert auch unbegrenzte Loge')
  pruefe(LENA_GRUPPEN_MAX_KINDER_PRO_TAG === 200, 'Tageslimit Lena = 200')
  pruefe(!gruppenTageslimitUeberschritten(150, 50) && gruppenTageslimitUeberschritten(150, 51) && !gruppenTageslimitUeberschritten(500, 500, null), 'Tageslimit: 200 ok, 201 nicht, null = kein Limit')
  const zwei = [{ kinder_anzahl: 30, status: 'GRUPPENANGEBOT' }, { kinder_anzahl: 40, status: 'GRUPPENANGEBOT' }]
  pruefe(pruefePersonalBelegung(zwei, { kinderAnzahl: 50, ganzeLoge: false, flexibel: true, maxKinder: 150, maxGruppen: null }) === null, 'Personal: 3. Gruppe in Loge Gruppen erlaubt')
  pruefe(pruefePersonalBelegung([zwei[0]], { kinderAnzahl: 20, ganzeLoge: false, flexibel: true, maxKinder: 20, maxGruppen: 1 }) === 'Dieser Slot ist bereits belegt.', 'Personal: 2. Gruppe im BBQ Zelt abgelehnt')
  pruefe(pruefePersonalBelegung([zwei[0]], { kinderAnzahl: 20, ganzeLoge: false, flexibel: true, maxKinder: 20 }) === 'Dieser Slot ist bereits belegt.', 'Personal: ohne maxGruppen wie bisher (1)')

  const mittwoch = new Date(DATUM + 'T00:00:00')
  const logen = [loge('gruppen', { max_gruppen: null, verfuegbarkeit_regel: 'NUR_WOCHENTAG' }), loge('bbq', { max_gruppen: 1, max_kinder: 20, online_buchbar: true })]
  const lena = berechneFreieSlots(mittwoch, false, logen, [beleg('gruppen', 30), beleg('gruppen', 40), beleg('bbq', 25)], 'LENA')
  pruefe(lena.some(v => v.loge_id === 'gruppen') && !lena.some(v => v.loge_id === 'bbq'), 'LENA: Gruppen mit 2 Gruppen weiter frei, BBQ mit 1 Gruppe belegt')
  const lenaIntern = berechneFreieSlots(mittwoch, false, logen, [beleg('gruppen', 1, 'INTERN_GESPERRT')], 'LENA')
  pruefe(!lenaIntern.some(v => v.loge_id === 'gruppen'), 'LENA: interne Sperrung blockiert Loge Gruppen')
  const online = berechneFreieSlots(mittwoch, false, logen, [], 'ONLINE')
  pruefe(!online.some(v => v.loge_id === 'gruppen'), 'ONLINE: Loge Gruppen nicht online buchbar')
}

async function lena(pfad: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await fetch(`${BASIS}/api/lena/${pfad}`, { method: 'POST', headers: LENA_HEADERS, body: JSON.stringify({ args: body }) })
  return r.json() as Promise<Record<string, unknown>>
}

function lenaGruppe(logeId: string, kinder: number, telefon: string, typ = 'GRUPPE') {
  return lena('reservierungen', {
    datum: DATUM, loge_id: logeId, zeitslot: 1, typ, kinder_anzahl: kinder, erwachsene_anzahl: Math.ceil(kinder / 10),
    vorname: 'Test', nachname: `Kita ${telefon.slice(-2)}`, telefon, notizen: NOTIZ,
  })
}

async function imSlot(logeId: string) {
  const { data } = await db.from('reservierungen').select('id, kinder_anzahl, typ, status, kunde_id').eq('loge_id', logeId).eq('datum', DATUM).eq('zeitslot', 1).neq('status', 'STORNIERT')
  return data ?? []
}

async function teilB() {
  console.log(`\nB. Lena + Personal (${DATUM})`)
  const r1 = await lenaGruppe(GRUPPEN_ID, 30, TELEFONE[0])
  const r2 = await lenaGruppe(GRUPPEN_ID, 40, TELEFONE[1])
  pruefe(r1.erfolg === true && r2.erfolg === true, 'Lena: zwei Gruppen (verschiedene Kunden) im selben Slot → beide OK', { r1, r2 })
  const dup = await lenaGruppe(GRUPPEN_ID, 30, TELEFONE[0])
  pruefe(String(dup.hinweis ?? '').includes('vor Kurzem bereits eine sehr ähnliche Reservierung'), 'Lena: gleiche Telefonnummer nochmal → Duplikat-Schutz', dup)

  // Personal: dritte Gruppe (wie reservierungErstellen: Regel + Insert)
  const vorher = await imSlot(GRUPPEN_ID)
  const fehler = pruefePersonalBelegung(vorher, { kinderAnzahl: 50, ganzeLoge: false, flexibel: true, maxKinder: 150, maxGruppen: null })
  pruefe(fehler === null, 'Personal: dritte Gruppe erlaubt', fehler)
  const { data: k3 } = await db.from('kunden').insert({ standort_id: STANDORT_ID, vorname: 'Test', nachname: 'Schule 63', telefon: TELEFONE[2], dsgvo_einwilligung: true, newsletter_opt_in: false }).select('id').single()
  await db.from('reservierungen').insert({
    standort_id: STANDORT_ID, loge_id: GRUPPEN_ID, kunde_id: k3!.id, typ: 'GRUPPE', status: 'GRUPPENANGEBOT', datum: DATUM, zeitslot: 1,
    kinder_anzahl: 50, erwachsene_anzahl: 5, paket_preis_pro_kind: 9.0, gesamtbetrag: 450, anzahlung_betrag: 0, angenommen_von: 'Personal', notizen: NOTIZ,
  })
  pruefe((await imSlot(GRUPPEN_ID)).length === 3, '3 Gruppen im Slot der Loge Gruppen (120 Kinder)')

  const lv = await (await fetch(`${BASIS}/api/lena/verfuegbarkeit`, { method: 'POST', headers: LENA_HEADERS, body: JSON.stringify({ args: { datum: DATUM } }) })).json() as { verfuegbar: Array<{ loge_name: string; zeitslot: number }> }
  pruefe(lv.verfuegbar.some(v => v.loge_name === 'Gruppen'), 'Lena-Verfügbarkeit zeigt Gruppen trotz 3 Gruppen')

  // Tageslimit: 120 + 90 = 210 > 200
  const zuViel = await lenaGruppe(GRUPPEN_ID, 90, TELEFONE[3])
  pruefe(String(zuViel.hinweis ?? '').includes('mehr als 200 Kinder in Gruppen pro Tag') && String(zuViel.hinweis).includes('notiz_fuers_team'), 'Lena: über Tageslimit → Hinweis notiz_fuers_team', zuViel)
  pruefe((await imSlot(GRUPPEN_ID)).length === 3, 'keine 4. Gruppe angelegt')
  const genau = await lenaGruppe(GRUPPEN_ID, 80, TELEFONE[3])
  pruefe(genau.erfolg === true, 'Lena: genau 200 Kinder am Tag → OK', genau)
  const id1 = (await imSlot(GRUPPEN_ID)).find(r => r.kinder_anzahl === 30)!.id
  const aendern = await lena('reservierungen/aendern', { id: id1, kinder_anzahl: 31 })
  pruefe(String(aendern.hinweis ?? '').includes('mehr als 200 Kinder'), 'Lena ändern (30 → 31 Kinder, Tag dann 201) → Hinweis Tageslimit', aendern)
  pruefe((await imSlot(GRUPPEN_ID)).some(r => r.id === id1 && r.kinder_anzahl === 30), 'Reservierung unverändert')
  // Für die Kalender-Fotos wieder auf 3 Gruppen
  const { data: vierte } = await db.from('reservierungen').select('id').eq('loge_id', GRUPPEN_ID).eq('datum', DATUM).eq('kinder_anzahl', 80).single()
  await db.from('reservierungen').delete().eq('id', vierte!.id)

  // BBQ Zelt: eine Gruppe pro Slot, auch für typ GRUPPE
  // Erste Gruppe vom Personal (sonst greift bei Lena zuerst der Duplikat-Schutz für dieselbe Loge)
  const { data: k5 } = await db.from('kunden').insert({ standort_id: STANDORT_ID, vorname: 'Test', nachname: 'Kita 65', telefon: TELEFONE[4], dsgvo_einwilligung: true, newsletter_opt_in: false }).select('id').single()
  pruefe(pruefePersonalBelegung(await imSlot(BBQ_ID), { kinderAnzahl: 25, ganzeLoge: false, flexibel: true, maxKinder: 20, maxGruppen: 1 }) === null, 'BBQ Zelt: erste Gruppe (Personal, typ GRUPPE) erlaubt')
  await db.from('reservierungen').insert({
    standort_id: STANDORT_ID, loge_id: BBQ_ID, kunde_id: k5!.id, typ: 'GRUPPE', status: 'GRUPPENANGEBOT', datum: DATUM, zeitslot: 1,
    kinder_anzahl: 25, erwachsene_anzahl: 3, paket_preis_pro_kind: 9.5, gesamtbetrag: 237.5, anzahlung_betrag: 0, angenommen_von: 'Personal', notizen: NOTIZ,
  })
  pruefe(pruefePersonalBelegung(await imSlot(BBQ_ID), { kinderAnzahl: 20, ganzeLoge: false, flexibel: true, maxKinder: 20, maxGruppen: 1 }) === 'Dieser Slot ist bereits belegt.', 'BBQ Zelt: Personal, zweite Gruppe → abgelehnt')
  const b2 = await lenaGruppe(BBQ_ID, 20, TELEFONE[5])
  pruefe(String(b2.hinweis ?? '').includes('bereits belegt'), 'BBQ Zelt: Lena, zweite Gruppe (typ GRUPPE) → abgelehnt', b2)
  const b3 = await lenaGruppe(BBQ_ID, 8, TELEFONE[5], 'GEBURTSTAG')
  pruefe(String(b3.hinweis ?? '').includes('bereits belegt'), 'BBQ Zelt: Lena, Geburtstag in belegtem Slot → abgelehnt (wie bisher)', b3)
  pruefe((await imSlot(BBQ_ID)).length === 1, 'BBQ Zelt: genau eine Reservierung im Slot')
}

async function aufraeumen() {
  const { data: kunden } = await db.from('kunden').select('id').in('telefon', TELEFONE)
  const ids = (kunden ?? []).map(k => k.id)
  const { data: res } = await db.from('reservierungen').select('id').eq('datum', DATUM).or(`notizen.eq.${NOTIZ}${ids.length ? `,kunde_id.in.(${ids.join(',')})` : ''}`)
  const resIds = (res ?? []).map(r => r.id)
  if (resIds.length) {
    await db.from('kunden_anfragen').delete().in('reservierung_id', resIds)
    await db.from('reservierungen').delete().in('id', resIds)
  }
  await db.from('kunden_anfragen').delete().in('telefon', TELEFONE)
  if (ids.length) await db.from('kunden').delete().in('id', ids)
  console.log(`\nAufgeräumt: ${resIds.length} Reservierungen, ${ids.length} Testkunden`)
}

async function main() {
  if (process.argv.includes('--aufraeumen')) { await aufraeumen(); return }
  await aufraeumen() // Reste eines früheren Laufs
  teilA()
  try {
    await teilB()
  } finally {
    if (!process.argv.includes('--behalten')) await aufraeumen()
    else console.log(`\nTestdaten behalten (${DATUM}) — danach: --aufraeumen`)
  }
  console.log(fehlgeschlagen ? `\n❌ ${fehlgeschlagen} Prüfung(en) fehlgeschlagen` : '\n✅ Alle Prüfungen grün')
  process.exit(fehlgeschlagen ? 1 : 0)
}
void main()
