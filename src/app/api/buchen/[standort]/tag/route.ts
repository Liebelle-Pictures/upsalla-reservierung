// GET /api/buchen/[standort]/tag?datum=YYYY-MM-DD — freie Slots und Logen eines Tages für die
// Online-Buchung. Gibt nur Verfügbarkeit zurück, nichts über andere Kunden oder Buchungen.
// Regeln wie reserviere_online (siehe src/lib/verfuegbarkeit.ts).
import { NextRequest, NextResponse } from 'next/server'
import { ladeOnlineStandort } from '@/lib/online-buchung/standort'
import { istGueltigesDatum, istImBuchungsfenster } from '@/lib/online-buchung/validierung'
import { berechneVerfuegbarkeit } from '@/lib/verfuegbarkeit'
import { ladeLogenBilder } from '@/lib/online-buchung/logenBilder'
import { getVerfuegbareSlots, zeitslotZeitraum } from '@/lib/utils/zeitslots'
import { KIND_PREIS_WOCHENENDE, KIND_PREIS_WOCHENTAG, ERWACHSENE_PREIS_WOCHENENDE, ERWACHSENE_PREIS_WOCHENTAG } from '@/lib/utils/preise'
import { logeIstTeilbar } from '@/lib/utils/belegung'

export const dynamic = 'force-dynamic'

const KEIN_CACHE = { 'Cache-Control': 'no-store' }

interface LogeAntwort {
  loge_id: string
  name: string
  ist_babywelt: boolean
  // Höchstzahl Kinder, die ihr in dieser Loge/diesem Slot buchen könnt
  max_kinder: number
  // Am zweiten Tisch feiert bereits eine andere Gruppe (keine Details über diese Gruppe)
  geteilt: boolean
  // BBQ Zelt o.ä.: immer nur eine Gruppe → Loge gehört euch ganz, keine Option „ganze Loge“
  flexibel: boolean
  // Foto der Loge (Migration 012), sonst null → Widget zeigt das Themen-Symbol
  bild_url: string | null
  // Hinweis der Loge (Migration 015): ganzer Text + kurzes Etikett für die Karte, sonst null
  hinweis: string | null
  hinweis_kurz: string | null
}

interface SlotAntwort {
  zeitslot: number
  start: string
  ende: string
  logen: LogeAntwort[]
}

export async function GET(request: NextRequest, ctx: RouteContext<'/api/buchen/[standort]/tag'>) {
  const { standort: slug } = await ctx.params
  const standort = await ladeOnlineStandort(slug)
  if (!standort) return NextResponse.json({ fehler: 'Nicht gefunden' }, { status: 404, headers: KEIN_CACHE })

  const datum = request.nextUrl.searchParams.get('datum')
  if (!istGueltigesDatum(datum)) {
    return NextResponse.json({ fehler: 'Parameter datum fehlt oder ist ungültig (YYYY-MM-DD).' }, { status: 400, headers: KEIN_CACHE })
  }

  if (!istImBuchungsfenster(datum)) {
    return NextResponse.json({ datum, buchbar: false, grund: 'nicht_buchbar', slots: [] }, { headers: KEIN_CACHE })
  }

  const [ergebnis, bilder] = await Promise.all([
    berechneVerfuegbarkeit({ standortId: standort.id, datum, modus: 'ONLINE' }),
    ladeLogenBilder(standort.id),
  ])
  // Nur eine Gruppe pro Slot (BBQ Zelt, nicht teilbare Babywelt-Logen) → Etikett „ganz“, keine Option „ganze Loge“
  const flexibel = new Set(ergebnis.logen.filter(l => l.kapazitaet_flexibel || !logeIstTeilbar(l)).map(l => l.id))
  const logenInfo = new Map(ergebnis.logen.map(l => [l.id, l]))
  if (ergebnis.geschlossen) {
    return NextResponse.json({ datum, buchbar: false, grund: 'geschlossen', slots: [] }, { headers: KEIN_CACHE })
  }

  const teuer = ergebnis.teuerterTag
  const slots: SlotAntwort[] = getVerfuegbareSlots(new Date(datum + 'T00:00:00'), teuer).map(s => ({
    zeitslot: s.nummer,
    ...zeitslotZeitraum(s.nummer, teuer),
    logen: ergebnis.verfuegbar
      .filter(v => v.zeitslot === s.nummer && v.max_kinder !== null)
      .map(v => ({
        loge_id: v.loge_id,
        name: v.loge_name,
        ist_babywelt: v.ist_babywelt,
        max_kinder: v.max_kinder as number,
        geteilt: v.teil_belegt,
        flexibel: flexibel.has(v.loge_id),
        bild_url: bilder.get(v.loge_id) ?? null,
        hinweis: logenInfo.get(v.loge_id)?.hinweis ?? null,
        hinweis_kurz: logenInfo.get(v.loge_id)?.hinweis_kurz ?? null,
      }))
      // Logen mit Hinweis (z.B. BBQ Zelt draußen) ans Ende, sonst Reihenfolge wie bisher (stabil)
      .sort((a, b) => Number(!!a.hinweis) - Number(!!b.hinweis)),
  }))

  return NextResponse.json({
    datum,
    buchbar: slots.some(s => s.logen.length > 0),
    wochenendpreis: teuer,
    preis_pro_kind: teuer ? KIND_PREIS_WOCHENENDE : KIND_PREIS_WOCHENTAG,
    preis_pro_erwachsener: teuer ? ERWACHSENE_PREIS_WOCHENENDE : ERWACHSENE_PREIS_WOCHENTAG,
    slots,
  }, { headers: KEIN_CACHE })
}
