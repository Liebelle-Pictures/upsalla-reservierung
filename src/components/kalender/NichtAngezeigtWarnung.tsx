'use client'
// Warnung über dem Kalender: Reservierungen, die im Raster keinen Platz haben (Zeitslot gibt es
// an diesem Tag nicht oder Loge nicht aktiv). Damit kann der Kalender nie eine Buchung verstecken.
import Link from 'next/link'
import type { Reservierung } from '@/types/reservierung'
import type { VersteckGrund } from '@/lib/utils/kalenderPruefung'

interface Props {
  eintraege: Array<{ reservierung: Reservierung & { kunden?: { vorname: string; nachname: string }; logen?: { name: string } | null }; grund: VersteckGrund }>
  logenNamen: Map<string, string>
}

export function NichtAngezeigtWarnung({ eintraege, logenNamen }: Props) {
  if (eintraege.length === 0) return null
  return (
    <div role="alert" className="rounded-xl" style={{ background: '#FEF2F2', border: '1.5px solid #FCA5A5', padding: '12px 16px' }}>
      <div style={{ fontWeight: 800, color: '#991B1B', fontSize: '0.9rem' }}>
        ⚠ {eintraege.length === 1 ? '1 Reservierung passt' : `${eintraege.length} Reservierungen passen`} nicht ins Raster dieses Tages — bitte prüfen
      </div>
      <ul className="mt-2 flex flex-col gap-1" style={{ fontSize: '0.85rem', color: '#7F1D1D' }}>
        {eintraege.map(({ reservierung: r, grund }) => (
          <li key={r.id}>
            <Link href={`/reservierungen/${r.id}`} className="font-bold underline underline-offset-2">
              {r.kunden ? `${r.kunden.vorname} ${r.kunden.nachname}` : 'Reservierung'}
            </Link>
            {' · '}{logenNamen.get(r.loge_id) ?? r.logen?.name ?? 'Loge?'} · {r.kinder_anzahl} Kinder · {r.status}
            {' — '}{grund === 'zeitslot' ? `Zeitslot ${r.zeitslot} gibt es an diesem Tag nicht` : 'Loge ist nicht aktiv'}
          </li>
        ))}
      </ul>
    </div>
  )
}
