// Test: Zahlungslink-SMS mit direktem Stripe-Link statt freizo.app-Kurzlink, Auto-Storno pausiert (09.12.2026).
//
//   npx tsx --env-file=.env.local scripts/test-sms-direktlink.ts
//
// Prüft ohne DB-Schreibzugriff: linkFuerSms gibt den Stripe-Link unverändert zurück (kein Kurzlink,
// kein Insert in sms_kurzlinks), kein SMS-Versandweg ruft erstelleKurzlink noch direkt auf,
// und der Cron storniert nicht, solange AUTO_STORNO_PAUSIERT = true.

import { readFileSync } from 'fs'
import { KURZLINKS_IN_SMS, linkFuerSms } from '../src/lib/utils/kurzlink'

let fehlgeschlagen = 0
function pruefe(bedingung: boolean, text: string, details?: unknown) {
  if (bedingung) console.log(`  ✓ ${text}`)
  else { fehlgeschlagen++; console.error(`  ✗ ${text}`, details ?? '') }
}

async function main() {
  console.log('A. linkFuerSms')
  pruefe(KURZLINKS_IN_SMS === false, 'Kurzlinks in SMS ausgeschaltet')
  const stripe = 'https://checkout.stripe.com/c/pay/cs_live_beispiel#abc'
  const link = await linkFuerSms(stripe, '00000000-0000-0000-0000-000000000000')
  pruefe(link === stripe, 'direkter Stripe-Link unverändert', link)
  pruefe(!link.includes('freizo.app'), 'kein freizo.app im SMS-Link')

  console.log('B. Versandwege')
  const dateien = [
    'src/app/actions/reservierungen.ts',
    'src/app/api/lena/reservierungen/route.ts',
    'src/app/api/lena/reservierungen/zahlungslink-erneut/route.ts',
    'src/app/api/cron/lena-zahlungserinnerung/route.ts',
  ]
  for (const d of dateien) {
    const s = readFileSync(d, 'utf8')
    pruefe(s.includes('linkFuerSms') && !s.includes('erstelleKurzlink'), `${d.split('/').slice(-2).join('/')} nutzt linkFuerSms`)
  }

  console.log('C. Auto-Storno')
  const cron = readFileSync('src/app/api/cron/lena-zahlungserinnerung/route.ts', 'utf8')
  pruefe(/const AUTO_STORNO_PAUSIERT = true/.test(cron), 'AUTO_STORNO_PAUSIERT = true')
  pruefe(cron.includes('for (const r of AUTO_STORNO_PAUSIERT ? [] : faelligStorno ?? [])'), 'Storno-Schleife läuft bei Pause leer')

  if (fehlgeschlagen > 0) {
    console.error(`\n${fehlgeschlagen} Prüfung(en) fehlgeschlagen`)
    process.exit(1)
  }
  console.log('\nAlle Prüfungen bestanden')
}

main()
