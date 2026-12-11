import { randomInt } from 'crypto'
import { supabaseAdmin } from '@/lib/supabase/admin'

// Ohne verwechselbare Zeichen (0/O, 1/I/l)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const CODE_LAENGE = 7
const GUELTIGKEIT_TAGE = 90 // deckt sich grob mit der Lebensdauer der Stripe-Checkout-Session

function zufallsCode(): string {
  let code = ''
  for (let i = 0; i < CODE_LAENGE; i++) code += ALPHABET[randomInt(ALPHABET.length)]
  return code
}

// SMS-Kurzlinks: 01.–11.12.2026 filterten die deutschen Netze jede SMS mit der Domain freizo.app
// (Twilio-Fehler 30007, Ticket #30654055). Seit 11.12.2026 wieder freigegeben (getestet: zugestellt).
// Falls 30007 bei Link-SMS erneut auftritt: auf false → direkter Stripe-Link (~4 statt 2 Segmente).
export const KURZLINKS_IN_SMS = true

// Link für eine SMS: direkter Stripe-Link, solange KURZLINKS_IN_SMS = false; sonst Kurzlink
// (bei Fehler ebenfalls der direkte Link).
export async function linkFuerSms(zielUrl: string, reservierungId?: string): Promise<string> {
  if (!KURZLINKS_IN_SMS) return zielUrl
  try {
    return await erstelleKurzlink(zielUrl, reservierungId)
  } catch (e) {
    console.error('[Kurzlink] Fehler beim Erstellen, verwende langen Link:', e)
    return zielUrl
  }
}

// Erstellt einen kurzen freizo.app/p/{code}-Link, der auf zielUrl weiterleitet.
// Genutzt für Stripe-Zahlungslinks in SMS — der rohe Checkout-Link ist so lang, dass
// er 3 SMS-Segmente statt 1 braucht (3x Kosten pro SMS).
export async function erstelleKurzlink(zielUrl: string, reservierungId?: string): Promise<string> {
  const laeuftAbAm = new Date(Date.now() + GUELTIGKEIT_TAGE * 24 * 60 * 60 * 1000).toISOString()

  for (let versuch = 0; versuch < 5; versuch++) {
    const code = zufallsCode()
    const { error } = await supabaseAdmin
      .from('sms_kurzlinks')
      .insert({ code, ziel_url: zielUrl, reservierung_id: reservierungId ?? null, laeuft_ab_am: laeuftAbAm })

    if (!error) return `https://freizo.app/p/${code}`
    if (error.code !== '23505') throw error // nur bei Code-Kollision erneut versuchen
  }

  throw new Error('Konnte keinen eindeutigen Kurzlink-Code erzeugen')
}
