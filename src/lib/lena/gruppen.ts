// Tageslimit für Gruppenbuchungen (Kita/Schule), die Lena SELBST bestätigt — Personal darf
// beliebig viel eintragen. Siehe docs/module/online-buchung.md, Abschnitt 12.
// Darüber nimmt Lena die Anfrage nur auf (notiz_fuers_team → kunden_anfragen), wie bei Gruppen
// über 150 Kindern.
import { supabaseAdmin } from '@/lib/supabase/admin'

// Höchstens so viele Kinder in Gruppen (typ GRUPPE) pro Tag; null = kein Limit
export const LENA_GRUPPEN_MAX_KINDER_PRO_TAG: number | null = 200

// Rein: würde die neue Gruppe das Tageslimit überschreiten?
export function gruppenTageslimitUeberschritten(
  bereitsKinder: number,
  neueKinder: number,
  limit: number | null = LENA_GRUPPEN_MAX_KINDER_PRO_TAG,
): boolean {
  return limit !== null && bereitsKinder + neueKinder > limit
}

// Kinder aller aktiven Gruppenbuchungen eines Tages (optional ohne die Reservierung, die gerade
// geändert wird)
export async function gruppenKinderAmTag(standortId: string, datum: string, ohneId?: string): Promise<number> {
  let q = supabaseAdmin
    .from('reservierungen')
    .select('id, kinder_anzahl')
    .eq('standort_id', standortId)
    .eq('datum', datum)
    .eq('typ', 'GRUPPE')
    .neq('status', 'STORNIERT')
  if (ohneId) q = q.neq('id', ohneId)
  const { data, error } = await q
  if (error) console.error('[Lena-Gruppen] Tagessumme laden fehlgeschlagen:', error.message)
  return (data ?? []).reduce((s, r) => s + r.kinder_anzahl, 0)
}

export function hinweisTageslimit(bereitsKinder: number, neueKinder: number, limit: number): string {
  return `Für diesen Tag sind bereits ${bereitsKinder} Kinder in Gruppen gebucht. Mit dieser Gruppe wären es ${bereitsKinder + neueKinder} — mehr als ${limit} Kinder in Gruppen pro Tag kann ich nicht selbstständig bestätigen. Bitte NICHT erneut buchen, sondern die Anfrage mit notiz_fuers_team ans Team weitergeben (Name, Telefonnummer, Wunschtermin, Kinderzahl) und dem Kunden sagen, dass sich das Team meldet.`
}
