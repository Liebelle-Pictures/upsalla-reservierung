'use client'
// Mehrere Gruppen in einer flexiblen Loge (z.B. Loge „Gruppen“, logen.max_gruppen = null):
// kompakte Liste aller Gruppen im Slot mit Summe, scrollt bei vielen Einträgen innerhalb der Zelle.
import { useRouter } from 'next/navigation'
import type { Reservierung } from '@/types/reservierung'
import { statusStil } from './ReservierungKarte'

interface Props {
  reservierungen: Array<Reservierung & { kunden?: { vorname: string; nachname: string } }>
  farbe: string
  // Link „+ Weitere Gruppe“ (null = Loge voll)
  onNeu: (() => void) | null
}

export function GruppenListe({ reservierungen, farbe, onNeu }: Props) {
  const router = useRouter()
  const kinder = reservierungen.reduce((s, r) => s + r.kinder_anzahl, 0)
  return (
    <div className="flex h-full flex-col" style={{ gap: '6px', padding: '6px' }}>
      <div className="flex items-baseline justify-between px-1" style={{ fontSize: '0.72rem', fontWeight: 700, color: farbe }}>
        <span>{reservierungen.length} {reservierungen.length === 1 ? 'Gruppe' : 'Gruppen'}</span>
        <span>{kinder} Kinder</span>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto" style={{ gap: '4px' }}>
        {reservierungen.map(r => {
          const cfg = statusStil(r)
          return (
            <li key={r.id}>
              <button
                onClick={() => router.push(`/reservierungen/${r.id}`)}
                className="flex w-full items-center justify-between rounded-lg text-left"
                style={{ background: cfg.bg, border: `1.5px solid ${cfg.border}`, borderLeft: `4px solid ${cfg.dot}`, padding: '5px 8px', gap: '6px', minHeight: '44px' }}
              >
                <span className="min-w-0">
                  <span className="block truncate" style={{ fontSize: '0.76rem', fontWeight: 700, color: '#1E1B4B' }}>
                    {r.kunden ? `${r.kunden.vorname} ${r.kunden.nachname}` : '—'}
                  </span>
                  <span className="block" style={{ fontSize: '0.68rem', fontWeight: 600, color: cfg.text }}>{cfg.label}</span>
                </span>
                <span className="shrink-0" style={{ fontSize: '0.78rem', fontWeight: 800, color: '#374151' }}>{r.kinder_anzahl} K</span>
              </button>
            </li>
          )
        })}
      </ul>
      {onNeu && (
        <button
          onClick={onNeu}
          style={{ flexShrink: 0, height: '40px', borderRadius: '8px', background: `${farbe}15`, border: `1.5px dashed ${farbe}60`, color: farbe, fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer', width: '100%' }}
        >
          + Weitere Gruppe
        </button>
      )}
    </div>
  )
}
