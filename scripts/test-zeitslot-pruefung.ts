// Test Zeitslot-Prüfung (Vorfall 24.11.2026: Lena buchte zeitslot=2 an einem Wochentag).
// Braucht einen laufenden Dev-Server dieses Branches für Teil B (TEST_BASIS_URL, Standard :3000).
//
//   npx tsx --env-file=.env.local scripts/test-zeitslot-pruefung.ts
//
// A. rein: slotExistiertAmTag, Hinweistext, nichtAngezeigteReservierungen (Kalender)
// B. Lena (HTTP, Jahr 2099): Wochentag + zeitslot=2 → Hinweis, nichts angelegt; Samstag + zeitslot=2
//    → OK; ändern Samstag-Slot-2 → Wochentag ohne neuen Slot → Hinweis; mit zeitslot=1 → OK
// C. Cron-Prüfung (nur lesen): findeUngueltigeSlots ab heute
// Testdaten: 2099, Telefon 00000000171/172, werden gelöscht.

import { createClient } from '@supabase/supabase-js'
import { slotExistiertAmTag, hinweisSlotGibtEsNicht } from '../src/lib/utils/zeitslots'
import { nichtAngezeigteReservierungen } from '../src/lib/utils/kalenderPruefung'

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const BASIS = process.env.TEST_BASIS_URL ?? 'http://localhost:3000'
const LENA_HEADERS = { 'Content-Type': 'application/json', 'x-api-key': process.env.LENA_API_KEY! }
const MITTWOCH = '2099-12-09'
const SAMSTAG = '2099-12-12'
const TELEFONE = ['00000000171', '00000000172']

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}
const d = (s: string) => new Date(s + 'T00:00:00')

function teilA() {
  console.log('\nA. Reine Funktionen')
  pruefe(slotExistiertAmTag(d(MITTWOCH), 1, false) && !slotExistiertAmTag(d(MITTWOCH), 2, false), 'Wochentag: Slot 1 ja, Slot 2 nein')
  pruefe(slotExistiertAmTag(d(SAMSTAG), 1, true) && slotExistiertAmTag(d(SAMSTAG), 2, true), 'Samstag: Slot 1 und 2')
  pruefe(slotExistiertAmTag(d('2099-12-16'), 2, true), 'Ferientag unter der Woche (teuer): Slot 2 ja')
  pruefe(!slotExistiertAmTag(d('2099-12-31'), 1, true), 'Silvester (geschlossen): kein Slot')
  pruefe(hinweisSlotGibtEsNicht(d(MITTWOCH), false).includes('nur einen Termin: 15:00–19:00 Uhr (zeitslot=1)'), 'Hinweis nennt den einzigen Termin')
  const res = [
    { id: 'a', loge_id: 'L1', zeitslot: 1 },
    { id: 'b', loge_id: 'L1', zeitslot: 2 },
    { id: 'c', loge_id: 'ALT', zeitslot: 1 },
  ]
  const versteckt = nichtAngezeigteReservierungen(res, ['L1'], [1])
  pruefe(JSON.stringify(versteckt.map(v => [v.reservierung.id, v.grund])) === JSON.stringify([['b', 'zeitslot'], ['c', 'loge']]), 'Kalender: Slot 2 am Wochentag + inaktive Loge werden gemeldet', versteckt)
  pruefe(nichtAngezeigteReservierungen(res.slice(0, 1), ['L1'], [1]).length === 0, 'Kalender: normale Reservierung → keine Warnung')
}

async function lena(pfad: string, body: Record<string, unknown>) {
  const r = await fetch(`${BASIS}/api/lena/${pfad}`, { method: 'POST', headers: LENA_HEADERS, body: JSON.stringify({ args: body }) })
  return r.json() as Promise<Record<string, unknown>>
}
const buchung = (datum: string, zeitslot: number, telefon: string) => lena('reservierungen', {
  datum, loge_name: 'Safari', zeitslot, typ: 'GEBURTSTAG', kinder_anzahl: 7, erwachsene_anzahl: 2,
  vorname: 'Test', nachname: 'Zeitslot', telefon, notizen: 'TEST Zeitslot-Prüfung',
})

async function teilB() {
  console.log('\nB. Lena (HTTP)')
  const w = await buchung(MITTWOCH, 2, TELEFONE[0])
  pruefe(String(w.hinweis ?? '').includes('nur einen Termin: 15:00–19:00 Uhr (zeitslot=1)') && !w.erfolg, 'Wochentag + zeitslot=2 → Hinweis, keine Buchung', w)
  const { count } = await db.from('reservierungen').select('id', { count: 'exact', head: true }).eq('datum', MITTWOCH).eq('notizen', 'TEST Zeitslot-Prüfung')
  pruefe(count === 0, 'nichts angelegt')

  const s = await buchung(SAMSTAG, 2, TELEFONE[1])
  pruefe(s.erfolg === true, 'Samstag + zeitslot=2 → OK', s)
  const id = String(s.reservierung_id)
  const v1 = await lena('reservierungen/aendern', { id, datum: MITTWOCH })
  pruefe(String(v1.hinweis ?? '').includes('nur einen Termin') && !v1.erfolg, 'Verschieben Samstag-Slot-2 → Wochentag ohne Slot → Hinweis', v1)
  const { data: unver } = await db.from('reservierungen').select('datum, zeitslot').eq('id', id).single()
  pruefe(unver?.datum === SAMSTAG && unver?.zeitslot === 2, 'Reservierung unverändert')
  const v2 = await lena('reservierungen/aendern', { id, datum: MITTWOCH, zeitslot: 1 })
  pruefe(v2.erfolg === true, 'Verschieben mit zeitslot=1 → OK', v2)
  const { data: neu } = await db.from('reservierungen').select('datum, zeitslot').eq('id', id).single()
  pruefe(neu?.datum === MITTWOCH && neu?.zeitslot === 1, 'jetzt Mittwoch, Slot 1')
}

async function teilC() {
  console.log('\nC. Cron-Prüfung (nur lesen)')
  const { findeUngueltigeSlots } = await import('../src/lib/zeitslotPruefung')
  const heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
  const liste = await findeUngueltigeSlots(heute)
  console.log(`  ${liste.length} künftige Reservierung(en) in ungültigem Zeitslot:`, liste.map(u => `${u.datum} ${u.loge} ${u.kunde} Slot ${u.zeitslot}`).join('; ') || '—')
  pruefe(liste.every(u => u.zeitslot !== 1 || u.datum.endsWith('-12-31') || u.datum.endsWith('-01-01')), 'nur echte Fälle (Slot ≠ 1 oder Schließtag)')
}

async function aufraeumen() {
  const { data: k } = await db.from('kunden').select('id').in('telefon', TELEFONE)
  const ids = (k ?? []).map(x => x.id)
  const { data: r } = await db.from('reservierungen').select('id').eq('notizen', 'TEST Zeitslot-Prüfung')
  const rIds = [...new Set([...(r ?? []).map(x => x.id)])]
  if (ids.length) { const { data: r2 } = await db.from('reservierungen').select('id').in('kunde_id', ids); for (const x of r2 ?? []) if (!rIds.includes(x.id)) rIds.push(x.id) }
  if (rIds.length) { await db.from('kunden_anfragen').delete().in('reservierung_id', rIds); await db.from('reservierungen').delete().in('id', rIds) }
  if (ids.length) await db.from('kunden').delete().in('id', ids)
  console.log(`\nAufgeräumt: ${rIds.length} Reservierungen, ${ids.length} Testkunden`)
}

async function main() {
  await aufraeumen()
  teilA()
  try { await teilB() } finally { await aufraeumen() }
  await teilC()
  console.log(fehlgeschlagen ? `\n❌ ${fehlgeschlagen} Prüfung(en) fehlgeschlagen` : '\n✅ Alle Prüfungen grün')
  process.exit(fehlgeschlagen ? 1 : 0)
}
void main()
