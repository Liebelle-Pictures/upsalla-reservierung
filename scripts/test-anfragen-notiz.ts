// Test Notiz pro Lena-Anfrage (Migration 018, Seite /anfragen).
//
//   npx tsx scripts/test-anfragen-notiz.ts                              # A (ohne DB)
//   npx tsx --env-file=.env.local scripts/test-anfragen-notiz.ts --db   # + B (nur lesend)
//
// A. rein: pruefeNotiz (leer → null, trimmen, max. 2000 Zeichen, ungültige Typen), Zeitformat.
// B. DB, nur lesend: Spalten notiz + notiz_am existieren (Migration 018 gelaufen), keine Autor-Spalten.

import { createClient } from '@supabase/supabase-js'
import { NOTIZ_MAX_ZEICHEN, formatiereNotizZeit, pruefeNotiz } from '../src/lib/utils/anfrageNotiz'

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

function teilA() {
  console.log('A. Validierung der Notiz')
  const leer = pruefeNotiz('')
  pruefe(leer.ok && leer.notiz === null, 'leerer Text → keine Notiz (null)', leer)
  const leerzeichen = pruefeNotiz('   \n\t ')
  pruefe(leerzeichen.ok && leerzeichen.notiz === null, 'nur Leerzeichen → keine Notiz (null)', leerzeichen)
  const fehlt = pruefeNotiz(undefined)
  pruefe(fehlt.ok && fehlt.notiz === null, 'undefined (Erledigt ohne Notiz) → null', fehlt)
  pruefe(pruefeNotiz(null).ok, 'null → ok')

  const normal = pruefeNotiz('  Zurückgerufen, Termin passt – Anna  ')
  pruefe(normal.ok && normal.notiz === 'Zurückgerufen, Termin passt – Anna', 'Text wird getrimmt', normal)
  const mehrzeilig = pruefeNotiz('Zeile 1\nZeile 2')
  pruefe(mehrzeilig.ok && mehrzeilig.notiz === 'Zeile 1\nZeile 2', 'Zeilenumbrüche bleiben erhalten', mehrzeilig)

  const genau = pruefeNotiz('x'.repeat(NOTIZ_MAX_ZEICHEN))
  pruefe(genau.ok && genau.notiz?.length === NOTIZ_MAX_ZEICHEN, `genau ${NOTIZ_MAX_ZEICHEN} Zeichen → ok`)
  const zuLang = pruefeNotiz('x'.repeat(NOTIZ_MAX_ZEICHEN + 1))
  pruefe(!zuLang.ok && /maximal 2000/.test(zuLang.fehler), `${NOTIZ_MAX_ZEICHEN + 1} Zeichen → Fehler`, zuLang)
  const zuLangMitRand = pruefeNotiz('  ' + 'x'.repeat(NOTIZ_MAX_ZEICHEN) + '  ')
  pruefe(zuLangMitRand.ok, 'Leerzeichen am Rand zählen nicht zur Länge')

  pruefe(!pruefeNotiz(42).ok, 'Zahl → Fehler')
  pruefe(!pruefeNotiz({ text: 'x' }).ok, 'Objekt → Fehler')

  console.log('A. Zeitformat')
  pruefe(formatiereNotizZeit('2026-12-05T13:30:00Z') === '05.12.2026, 14:30', 'Winterzeit → Europe/Berlin', formatiereNotizZeit('2026-12-05T13:30:00Z'))
  pruefe(formatiereNotizZeit('2026-07-01T08:05:00Z') === '01.07.2026, 10:05', 'Sommerzeit → Europe/Berlin', formatiereNotizZeit('2026-07-01T08:05:00Z'))
}

async function teilB() {
  console.log('B. DB (nur lesend)')
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  const { error } = await db.from('kunden_anfragen').select('id, notiz, notiz_am').limit(1)
  pruefe(!error, 'Spalten notiz + notiz_am vorhanden (Migration 018)', error?.message)
  const { error: autorFehler } = await db.from('kunden_anfragen').select('notiz_von').limit(1)
  pruefe(!!autorFehler, 'keine Autor-Spalte notiz_von')
}

async function main() {
  teilA()
  if (process.argv.includes('--db')) await teilB()

  if (fehlgeschlagen > 0) {
    console.error(`\n${fehlgeschlagen} Prüfung(en) fehlgeschlagen`)
    process.exit(1)
  }
  console.log('\nAlle Prüfungen bestanden')
}

main()
