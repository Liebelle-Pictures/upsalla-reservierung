// Tägliche Absicherung (Cron staff-benachrichtigung): künftige Reservierungen in einem Zeitslot,
// den es an ihrem Tag nicht gibt (z.B. zeitslot=2 an einem Wochentag, Vorfall 24.11.2026).
// Solche Buchungen fehlen im Kalender-Raster und umgehen die Belegungsprüfung von Slot 1.
import { supabaseAdmin } from '@/lib/supabase/admin'
import { ladePreisteuerteTage } from '@/lib/utils/feiertage'
import { slotExistiertAmTag } from '@/lib/utils/zeitslots'

export interface UngueltigerSlot {
  id: string
  datum: string
  zeitslot: number
  angenommen_von: string | null
  kunde: string
  loge: string
}

export async function findeUngueltigeSlots(abDatum: string): Promise<UngueltigerSlot[]> {
  const { data, error } = await supabaseAdmin
    .from('reservierungen')
    .select('id, datum, zeitslot, angenommen_von, kunden(vorname, nachname), logen(name)')
    .gte('datum', abDatum)
    .neq('status', 'STORNIERT')
    .order('datum')
    .limit(5000)
  if (error) {
    console.error('[Zeitslot-Prüfung] Laden fehlgeschlagen:', error.message)
    return []
  }
  const zeilen = data ?? []
  if (zeilen.length === 0) return []
  const teuer = await ladePreisteuerteTage(abDatum, zeilen[zeilen.length - 1].datum)
  return zeilen
    .filter(r => !slotExistiertAmTag(new Date(r.datum + 'T00:00:00'), r.zeitslot, teuer.has(r.datum)))
    .map(r => {
      const k = (Array.isArray(r.kunden) ? r.kunden[0] : r.kunden) as { vorname: string; nachname: string } | null
      const l = (Array.isArray(r.logen) ? r.logen[0] : r.logen) as { name: string } | null
      return { id: r.id, datum: r.datum, zeitslot: r.zeitslot, angenommen_von: r.angenommen_von, kunde: k ? `${k.vorname} ${k.nachname}` : '—', loge: l?.name ?? '—' }
    })
}
