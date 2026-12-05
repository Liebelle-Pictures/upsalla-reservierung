'use server'

import { revalidatePath } from 'next/cache'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { pruefeNotiz } from '@/lib/utils/anfrageNotiz'

// Fuer das Badge in der Navigation — kein Auth-Check noetig, wird nur innerhalb des
// bereits geschuetzten Dashboards aufgerufen (Sidebar/MobileNav rendern nur eingeloggt)
export async function getOffeneAnfragenAnzahl(): Promise<number> {
  const { count } = await supabaseAdmin
    .from('kunden_anfragen')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'OFFEN')
  return count ?? 0
}

async function pruefeLogin(): Promise<boolean> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return !!user
}

// Als erledigt markieren, optional mit Notiz (Migration 018).
// Leere Notiz → eine bereits vorhandene Notiz bleibt unverändert.
export async function anfrageErledigt(id: string, notiz?: string): Promise<{ fehler?: string }> {
  if (!(await pruefeLogin())) return { fehler: 'Nicht angemeldet.' }

  const pruefung = pruefeNotiz(notiz)
  if (!pruefung.ok) return { fehler: pruefung.fehler }

  const jetzt = new Date().toISOString()
  const { error } = await supabaseAdmin
    .from('kunden_anfragen')
    .update({
      status: 'ERLEDIGT',
      erledigt_am: jetzt,
      ...(pruefung.notiz ? { notiz: pruefung.notiz, notiz_am: jetzt } : {}),
    })
    .eq('id', id)
  if (error) {
    console.error('[Anfragen] Erledigt fehlgeschlagen:', error.message)
    return { fehler: 'Speichern fehlgeschlagen. Bitte erneut versuchen.' }
  }

  revalidatePath('/anfragen')
  return {}
}

// Notiz jederzeit bearbeiten (offen oder erledigt). Leerer Text löscht die Notiz.
// Status und erledigt_am bleiben unverändert.
export async function anfrageNotizSpeichern(id: string, notiz: string): Promise<{ fehler?: string }> {
  if (!(await pruefeLogin())) return { fehler: 'Nicht angemeldet.' }

  const pruefung = pruefeNotiz(notiz)
  if (!pruefung.ok) return { fehler: pruefung.fehler }

  const { error } = await supabaseAdmin
    .from('kunden_anfragen')
    .update({ notiz: pruefung.notiz, notiz_am: pruefung.notiz ? new Date().toISOString() : null })
    .eq('id', id)
  if (error) {
    console.error('[Anfragen] Notiz speichern fehlgeschlagen:', error.message)
    return { fehler: 'Speichern fehlgeschlagen. Bitte erneut versuchen.' }
  }

  revalidatePath('/anfragen')
  return {}
}
