// Test: SMS-Zahlungslinks und Lena-Auto-Storno (Störung freizo.app 01.–11.12.2026, siehe kurzlink.ts).
//
//   npx tsx --env-file=.env.local scripts/test-sms-direktlink.ts
//
// Ohne DB-Schreibzugriff (linkFuerSms würde bei aktiven Kurzlinks in sms_kurzlinks schreiben → nicht aufgerufen).
// A. Kurzlinks wieder aktiv, Kurzlink-Format freizo.app/p/{code}.
// B. Alle SMS-Versandwege laufen über linkFuerSms (ein Schalter für alle).
// C. Auto-Storno aktiv, aber nur nach Erinnerungen mit Storno-Androhung (ab 11.12.2026 18:00 UTC).

import { readFileSync } from 'fs'
import { KURZLINKS_IN_SMS } from '../src/lib/utils/kurzlink'

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

function main() {
  console.log('A. Kurzlinks')
  pruefe(KURZLINKS_IN_SMS === true, 'Kurzlinks in SMS wieder eingeschaltet')
  const kurz = readFileSync('src/lib/utils/kurzlink.ts', 'utf8')
  pruefe(kurz.includes('return `https://freizo.app/p/${code}`'), 'Kurzlink-Format https://freizo.app/p/{code}')
  pruefe(/if \(!KURZLINKS_IN_SMS\) return zielUrl/.test(kurz) && /return zielUrl\n  \}/.test(kurz), 'Fallback auf direkten Link (Schalter aus oder Fehler)')

  console.log('B. Versandwege')
  for (const d of [
    'src/app/actions/reservierungen.ts',
    'src/app/api/lena/reservierungen/route.ts',
    'src/app/api/lena/reservierungen/zahlungslink-erneut/route.ts',
    'src/app/api/cron/lena-zahlungserinnerung/route.ts',
  ]) {
    const s = readFileSync(d, 'utf8')
    pruefe(s.includes('linkFuerSms') && !s.includes('erstelleKurzlink'), `${d.split('/').slice(-2).join('/')} nutzt linkFuerSms`)
  }

  console.log('C. Auto-Storno')
  const cron = readFileSync('src/app/api/cron/lena-zahlungserinnerung/route.ts', 'utf8')
  pruefe(/const AUTO_STORNO_PAUSIERT = false/.test(cron), 'Auto-Storno wieder aktiv')
  pruefe(cron.includes(".gte('zahlungserinnerung_gesendet_am', STORNO_NUR_FUER_ERINNERUNGEN_AB)"), 'Storno nur nach Erinnerung mit Androhung')
  const ab = cron.match(/STORNO_NUR_FUER_ERINNERUNGEN_AB = '([^']+)'/)?.[1]
  pruefe(!!ab && new Date(ab) > new Date('2026-12-11T10:34:00Z'), 'Erinnerung aus der Pause (11.12. 10:34 UTC) zählt nicht', ab)

  if (fehlgeschlagen > 0) {
    console.error(`\n${fehlgeschlagen} Prüfung(en) fehlgeschlagen`)
    process.exit(1)
  }
  console.log('\nAlle Prüfungen bestanden')
}

main()
