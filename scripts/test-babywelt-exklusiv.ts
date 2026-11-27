// Test „Babywelt nicht teilbar“ (logen.teilbar = false, Migration 017 — docs/module/online-buchung.md, 15).
//
//   npx tsx --env-file=.env.local scripts/test-babywelt-exklusiv.ts          → nur Regeln (ohne DB)
//   npx tsx --env-file=.env.local scripts/test-babywelt-exklusiv.ts --db     → zusätzlich echte DB
//                                                                              (erst NACH Migration 017)
//
// A. Regeln ohne DB:
//    - Verfügbarkeit (LENA + ONLINE): Babywelt mit einer Gruppe (5 Kinder) wird nicht mehr angeboten,
//      eine normale Themenloge mit 5 Kindern weiterhin als teil_belegt
//    - Personal-Formular: zweite Gruppe in Babywelt abgelehnt, erste bis 20 Kinder ok
//    - „Ganze Loge“ in Babywelt wirkungslos (kein Aufpreis), Widget: Etikett „ganz“, keine Option
// B. Mit --db (Testtag weit in der Zukunft, alle Testdaten werden im finally gelöscht):
//    - Spalte teilbar: nur die beiden Babywelt-Logen false
//    - reserviere_online: 1. Gruppe (5 Kinder) ok, 2. Gruppe (4 Kinder) → SLOT_BELEGT;
//      ganze_loge = true in Babywelt wird als false gespeichert
//    - Lena verfuegbarkeit bietet die belegte Babywelt nicht an; Lena create_reservation → Hinweis
//    - Personal-Prüfung mit echten Belegungen → abgelehnt

import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { berechneFreieSlots, type LogeZeile, type BelegungZeile } from '../src/lib/verfuegbarkeit'
import { pruefePersonalBelegung, logeIstTeilbar } from '../src/lib/utils/belegung'
import { istGanzeLogeWirksam, berechneGeburtstagsBetrag } from '../src/lib/utils/preise'
import { ganzeLogeAngeboten, logenEtikett } from '../src/components/buchen/wizardLogik'

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

// ─── A. Regeln ohne DB ──────────────────────────────────────────────────────────

function teilA() {
  console.log('A. Regeln ohne DB')
  const basis = { kapazitaet_flexibel: false, verfuegbarkeit_regel: null, online_buchbar: true, hinweis: null, hinweis_kurz: null, max_gruppen: 1 }
  const babywelt: LogeZeile = { ...basis, id: 'bw', name: 'Babywelt Junge', ist_babywelt: true, max_kinder: 20, teilbar: false }
  const normal: LogeZeile = { ...basis, id: 'nl', name: 'Safari', ist_babywelt: false, max_kinder: 16, teilbar: true }
  const ohneSpalte: LogeZeile = { ...basis, id: 'alt', name: 'Alt', ist_babywelt: false, max_kinder: 16 }
  const gruppe = (loge_id: string, kinder: number): BelegungZeile => ({
    loge_id, zeitslot: 1, kinder_anzahl: kinder, status: 'BESTAETIGT_BEZAHLT', angenommen_von: 'Personal', online_hold_bis: null, ganze_loge: false,
  })
  const mittwoch = new Date('2027-09-15T00:00:00')

  for (const modus of ['LENA', 'ONLINE'] as const) {
    const frei = berechneFreieSlots(mittwoch, false, [babywelt, normal, ohneSpalte], [gruppe('bw', 5), gruppe('nl', 5), gruppe('alt', 5)], modus)
    pruefe(!frei.some(v => v.loge_id === 'bw'), `${modus}: Babywelt mit 5 Kindern belegt → nicht mehr angeboten`, frei)
    pruefe(frei.some(v => v.loge_id === 'nl' && v.teil_belegt), `${modus}: normale Loge mit 5 Kindern → weiter teil_belegt`)
    pruefe(frei.some(v => v.loge_id === 'alt' && v.teil_belegt), `${modus}: Loge ohne Spalte teilbar → wie bisher`)
    const leer = berechneFreieSlots(mittwoch, false, [babywelt], [], modus)
    pruefe(leer.length === 1 && !leer[0].teil_belegt && leer[0].max_kinder === 20, `${modus}: leere Babywelt → frei, bis 20 Kinder`, leer)
  }

  pruefe(!logeIstTeilbar({ teilbar: false }) && logeIstTeilbar({ teilbar: true }) && logeIstTeilbar({}), 'logeIstTeilbar: false / true / fehlt → teilbar')

  const neu = (kinder: number, extra: object = {}) => ({ kinderAnzahl: kinder, ganzeLoge: false, flexibel: false, maxKinder: 20, teilbar: false, ...extra })
  pruefe(pruefePersonalBelegung([{ kinder_anzahl: 5 }], neu(4)) !== null, 'Personal: zweite Gruppe in Babywelt → abgelehnt')
  pruefe(pruefePersonalBelegung([], neu(20)) === null, 'Personal: leere Babywelt, 20 Kinder → ok')
  pruefe(pruefePersonalBelegung([], neu(21)) !== null, 'Personal: leere Babywelt, 21 Kinder → abgelehnt')
  pruefe(pruefePersonalBelegung([{ kinder_anzahl: 5 }], { ...neu(4), teilbar: undefined, maxKinder: 16 }) === null, 'Personal: teilbare Loge, 5 + 4 → weiter ok')

  pruefe(!istGanzeLogeWirksam(true, 5, true), '„Ganze Loge“ in nicht teilbarer Loge → wirkungslos')
  pruefe(berechneGeburtstagsBetrag(5, false, 0, false) < berechneGeburtstagsBetrag(5, false, 0, true), 'Preis ohne „ganze Loge“ kleiner als mit (kein 10-Kinder-Aufschlag)')

  // Widget: Tag-API liefert Babywelt mit flexibel = true (nur eine Gruppe)
  const widgetLoge = { geteilt: false, flexibel: true }
  pruefe(!ganzeLogeAngeboten(widgetLoge, 5), 'Widget: Babywelt mit 5 Kindern → keine Option „ganze Loge“')
  pruefe(logenEtikett(widgetLoge, 5) === 'ganz', 'Widget: Etikett „Ganze Loge für euch“')
}

// ─── B. Mit echter DB (nach Migration 017) ─────────────────────────────────────

const STANDORT_ID = '00000000-0000-0000-0000-000000000001'
const TEST_TELEFON = '00000000171'

async function teilB() {
  console.log('B. Echte DB (Migration 017)')
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const { berechneVerfuegbarkeit } = await import('../src/lib/verfuegbarkeit')
  const { POST: lenaAnlegen } = await import('../src/app/api/lena/reservierungen/route')
  const angelegt: string[] = []
  let kundeId: string | null = null

  try {
    const { data: logen, error } = await db.from('logen').select('id, name, ist_babywelt, teilbar, max_kinder').eq('standort_id', STANDORT_ID).eq('aktiv', true)
    if (error) throw new Error(`Spalte teilbar fehlt? Migration 017 ausführen. (${error.message})`)
    const nichtTeilbar = (logen ?? []).filter(l => l.teilbar === false).map(l => l.name).sort()
    pruefe(JSON.stringify(nichtTeilbar) === JSON.stringify(['Babywelt Junge', 'Babywelt Märchen']), 'nur Babywelt Junge + Märchen nicht teilbar', nichtTeilbar)
    const junge = logen!.find(l => l.name === 'Babywelt Junge')!
    const maerchen = logen!.find(l => l.name === 'Babywelt Märchen')!

    // Testtag: Mittwoch weit in der Zukunft, beide Babywelt-Logen in Slot 1 frei
    let datum = ''
    for (let d = new Date('2027-10-06T00:00:00'); !datum; d.setDate(d.getDate() + 7)) {
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const v = await berechneVerfuegbarkeit({ standortId: STANDORT_ID, datum: iso, modus: 'LENA' })
      const frei = (id: string) => v.verfuegbar.some(s => s.loge_id === id && s.zeitslot === 1 && !s.teil_belegt)
      if (!v.geschlossen && frei(junge.id) && frei(maerchen.id)) datum = iso
    }
    console.log(`  Testtag ${datum}`)

    const { data: kunde } = await db.from('kunden').insert({ standort_id: STANDORT_ID, vorname: 'Test', nachname: 'Babywelt', telefon: TEST_TELEFON, dsgvo_einwilligung: true }).select('id').single()
    kundeId = kunde!.id

    const online = async (logeId: string, kinder: number, ganzeLoge = false) => {
      const { data, error } = await db.rpc('reserviere_online', {
        p_standort_id: STANDORT_ID, p_loge_id: logeId, p_kunde_id: kundeId, p_datum: datum, p_zeitslot: 1,
        p_kinder_anzahl: kinder, p_erwachsene_anzahl: 0, p_paket_preis_pro_kind: 23, p_gesamtbetrag: 138, p_anzahlung_betrag: 27.6,
        p_notizen: 'TEST Babywelt exklusiv', p_idempotenz_schluessel: randomUUID(), p_hold_minuten: 30, p_ganze_loge: ganzeLoge,
      })
      if (error) throw new Error(error.message)
      const r = data as { id?: string; fehler?: string }
      if (r.id) angelegt.push(r.id)
      return r
    }

    const erste = await online(junge.id, 5)
    pruefe(!!erste.id, 'reserviere_online: 1. Gruppe (5 Kinder) in Babywelt Junge → ok', erste)
    const zweite = await online(junge.id, 4)
    pruefe(zweite.fehler === 'SLOT_BELEGT', 'reserviere_online: 2. Gruppe (4 Kinder) → SLOT_BELEGT', zweite)

    const ganz = await online(maerchen.id, 5, true)
    const { data: gespeichert } = await db.from('reservierungen').select('ganze_loge').eq('id', ganz.id!).single()
    pruefe(!!ganz.id && gespeichert?.ganze_loge === false, 'reserviere_online: ganze_loge in Babywelt → als false gespeichert', gespeichert)

    for (const modus of ['LENA', 'ONLINE'] as const) {
      const v = await berechneVerfuegbarkeit({ standortId: STANDORT_ID, datum, modus })
      pruefe(!v.verfuegbar.some(s => s.loge_id === junge.id && s.zeitslot === 1), `${modus}-Verfügbarkeit: belegte Babywelt Junge nicht angeboten`)
    }

    const antwort = await lenaAnlegen(new NextRequest('http://localhost/api/lena/reservierungen', {
      method: 'POST',
      headers: { 'x-api-key': process.env.LENA_API_KEY!, 'content-type': 'application/json' },
      body: JSON.stringify({ args: { datum, loge_id: junge.id, zeitslot: 1, typ: 'BABYWELT_GEBURTSTAG', kinder_anzahl: 4, vorname: 'Test', nachname: 'Babywelt', telefon: TEST_TELEFON } }),
    }))
    const lena = await antwort.json() as { hinweis?: string; id?: string }
    if (lena.id) angelegt.push(lena.id)
    pruefe(!lena.id && /nicht geteilt/.test(lena.hinweis ?? ''), 'Lena create_reservation in belegter Babywelt → Hinweis, nichts angelegt', lena)

    const { data: belegt } = await db.from('reservierungen').select('kinder_anzahl, ganze_loge, status').eq('loge_id', junge.id).eq('datum', datum).eq('zeitslot', 1).neq('status', 'STORNIERT')
    pruefe(pruefePersonalBelegung(belegt ?? [], { kinderAnzahl: 4, ganzeLoge: false, flexibel: false, maxKinder: 20, teilbar: false }) !== null, 'Personal-Prüfung mit echter Belegung → abgelehnt')
  } finally {
    if (angelegt.length) await db.from('reservierungen').delete().in('id', angelegt)
    if (kundeId) {
      await db.from('reservierungen').delete().eq('kunde_id', kundeId)
      await db.from('kunden').delete().eq('id', kundeId)
    }
    console.log(`  Aufgeräumt: ${angelegt.length} Reservierungen, Testkunde`)
  }
}

async function main() {
  teilA()
  if (process.argv.includes('--db')) await teilB()
  console.log(fehlgeschlagen ? `\n${fehlgeschlagen} Prüfung(en) fehlgeschlagen` : '\nAlle Prüfungen bestanden')
  process.exit(fehlgeschlagen ? 1 : 0)
}

void main()
