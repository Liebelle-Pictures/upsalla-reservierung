// Test Hinweis pro Loge (Migration 015, docs/module/online-buchung.md Abschnitt 11).
//
//   npx tsx --env-file=.env.local scripts/test-logen-hinweis.ts              # A + B (ohne Server)
//   npx tsx --env-file=.env.local scripts/test-logen-hinweis.ts --http       # + C (Dev-Server)
//
// A. rein: berechneFreieSlots hängt „hinweis“ nur bei Logen mit Hinweis an, als LETZTES Feld;
//    E-Mail-Kasten nur mit Hinweis, Text escaped, ohne Hinweis HTML unverändert.
// B. DB: BBQ Zelt hat Hinweis + Kurz-Etikett; Lena-Route (Handler) liefert hinweis nur beim BBQ Zelt.
// C. HTTP: /api/buchen/upsalla/tag liefert hinweis/hinweis_kurz, Logen mit Hinweis stehen am Ende.

import { createClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { berechneFreieSlots, type LogeZeile } from '../src/lib/verfuegbarkeit'
import { buchungsbestaetigungHtml, logeHinweisBox } from '../src/lib/resend/templates'

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const BASIS = process.env.TEST_BASIS_URL ?? 'http://localhost:3000'
const MIT_HTTP = process.argv.includes('--http')

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

function loge(id: string, extra: Partial<LogeZeile> = {}): LogeZeile {
  return { id, name: id, ist_babywelt: false, kapazitaet_flexibel: false, verfuegbarkeit_regel: null, max_kinder: 16, online_buchbar: true, hinweis: null, hinweis_kurz: null, ...extra }
}

function teilA() {
  console.log('\nA. Reine Funktionen')
  const mittwoch = new Date('2099-09-09T00:00:00')
  const slots = berechneFreieSlots(mittwoch, false, [
    loge('innen'),
    loge('zelt', { kapazitaet_flexibel: true, max_kinder: 20, hinweis: 'Draußen <kalt> & beheizt', hinweis_kurz: 'Draußen' }),
  ], [], 'LENA')
  const innen = slots.find(s => s.loge_id === 'innen')!
  const zelt = slots.find(s => s.loge_id === 'zelt')!
  pruefe(!('hinweis' in innen), 'Loge ohne Hinweis: kein Feld „hinweis“')
  pruefe(zelt.hinweis === 'Draußen <kalt> & beheizt', 'Loge mit Hinweis: Feld „hinweis“ gesetzt')
  pruefe(Object.keys(zelt).at(-1) === 'hinweis', `„hinweis“ ist das letzte Feld (${Object.keys(zelt).join(',')})`)
  pruefe(!('hinweis_kurz' in zelt), 'hinweis_kurz geht nicht an Lena')

  pruefe(logeHinweisBox(null) === '' && logeHinweisBox('') === '', 'E-Mail: ohne Hinweis kein Kasten')
  const box = logeHinweisBox('Draußen <kalt> & beheizt')
  pruefe(box.includes('Draußen &lt;kalt&gt; &amp; beheizt') && box.includes('Bitte beachten'), 'E-Mail: Kasten mit escaptem Text')
  const basis = { vorname: 'Anna', nachname: 'M', datum: 'Montag, 30.11.2026', zeitslot: 'Slot 1 — 15:00–19:00 Uhr', logeName: 'Safari', kinderAnzahl: 7, erwachseneAnzahl: 2, gesamtbetrag: 161, anzahlungBetrag: 32.2, stripePaymentLink: null }
  pruefe(buchungsbestaetigungHtml(basis) === buchungsbestaetigungHtml({ ...basis, logeHinweis: null }), 'E-Mail ohne Hinweis: HTML unverändert')
  pruefe(buchungsbestaetigungHtml({ ...basis, logeHinweis: 'Text X' }).includes('Text X'), 'E-Mail mit Hinweis: Text enthalten')
}

async function teilB() {
  console.log('\nB. DB + Lena-Route')
  const { data } = await db.from('logen').select('name, hinweis, hinweis_kurz').not('hinweis', 'is', null)
  pruefe(data?.length === 1 && data[0].name === 'BBQ Zelt' && data[0].hinweis_kurz === 'Draußen · beheiztes Zelt', 'DB: nur BBQ Zelt hat einen Hinweis', data)

  const { GET } = await import('../src/app/api/lena/verfuegbarkeit/route')
  const log = console.log
  console.log = () => {}
  // Nächster Mittwoch ab heute + 14 Tage (Werktag, BBQ Zelt meist frei)
  const d = new Date(); d.setDate(d.getDate() + 14); while (d.getDay() !== 3) d.setDate(d.getDate() + 1)
  const datum = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const r = await GET(new NextRequest(`http://localhost/api/lena/verfuegbarkeit?datum=${datum}`, { headers: { 'x-api-key': process.env.LENA_API_KEY! } }))
  console.log = log
  const body = await r.json() as { verfuegbar: Array<Record<string, unknown>> }
  const mitHinweis = body.verfuegbar.filter(v => 'hinweis' in v)
  pruefe(mitHinweis.length > 0 && mitHinweis.every(v => v.loge_name === 'BBQ Zelt'), `Lena ${datum}: hinweis nur beim BBQ Zelt (${mitHinweis.length} Einträge)`)
  pruefe(mitHinweis.every(v => Object.keys(v).at(-1) === 'hinweis'), 'Lena: hinweis jeweils letztes Feld')
}

async function teilC() {
  console.log('\nC. Tages-API (Dev-Server)')
  const d = new Date(); d.setDate(d.getDate() + 14); while (d.getDay() !== 3) d.setDate(d.getDate() + 1)
  const datum = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const tag = await (await fetch(`${BASIS}/api/buchen/upsalla/tag?datum=${datum}`)).json() as { slots: Array<{ logen: Array<{ name: string; hinweis: string | null; hinweis_kurz: string | null }> }> }
  const logen = tag.slots[0]?.logen ?? []
  const zelt = logen.find(l => l.name === 'BBQ Zelt')
  pruefe(!!zelt?.hinweis && zelt.hinweis_kurz === 'Draußen · beheiztes Zelt', 'BBQ Zelt: hinweis + hinweis_kurz', zelt)
  pruefe(logen.filter(l => l.name !== 'BBQ Zelt').every(l => l.hinweis === null && l.hinweis_kurz === null), 'andere Logen: null')
  const ersterMitHinweis = logen.findIndex(l => l.hinweis)
  pruefe(ersterMitHinweis === -1 || logen.slice(ersterMitHinweis).every(l => l.hinweis), `Logen mit Hinweis am Ende (${logen.map(l => l.name).join(', ')})`)
}

async function main() {
  teilA()
  await teilB()
  if (MIT_HTTP) await teilC()
  else console.log('\n(C übersprungen — mit --http und laufendem Dev-Server)')
  console.log(fehlgeschlagen ? `\n❌ ${fehlgeschlagen} Prüfung(en) fehlgeschlagen` : '\n✅ Alle Prüfungen grün')
  process.exit(fehlgeschlagen ? 1 : 0)
}
void main()
