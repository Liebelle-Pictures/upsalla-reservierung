'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { anfrageErledigt, anfrageNotizSpeichern } from '@/app/actions/anfragen'
import type { KundenAnfrage } from '@/lib/supabase/queries'
import { NOTIZ_MAX_ZEICHEN, formatiereNotizZeit, pruefeNotiz } from '@/lib/utils/anfrageNotiz'

interface Props {
  offen: KundenAnfrage[]
  erledigt: KundenAnfrage[]
}

// anzeige: normale Karte · erledigen: Notiz-Feld vor „Als erledigt speichern“ · bearbeiten: Notiz ändern
type Modus = 'anzeige' | 'erledigen' | 'bearbeiten'

function AnfrageKarte({ a, erledigt }: { a: KundenAnfrage; erledigt: boolean }) {
  const [pending, startTransition] = useTransition()
  const [modus, setModus] = useState<Modus>('anzeige')
  const [text, setText] = useState('')
  const [fehler, setFehler] = useState<string | null>(null)

  const zeit = new Date(a.erstellt_am).toLocaleDateString('de-DE', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
  const name = [a.vorname, a.nachname].filter(Boolean).join(' ')

  const oeffnen = (m: Modus) => {
    setText(m === 'bearbeiten' ? (a.notiz ?? '') : '')
    setFehler(null)
    setModus(m)
  }

  const speichern = () => {
    const pruefung = pruefeNotiz(text)
    if (!pruefung.ok) { setFehler(pruefung.fehler); return }
    startTransition(async () => {
      const ergebnis = modus === 'erledigen'
        ? await anfrageErledigt(a.id, text)
        : await anfrageNotizSpeichern(a.id, text)
      if (ergebnis.fehler) { setFehler(ergebnis.fehler); return }
      setModus('anzeige')
      if (modus === 'erledigen') window.dispatchEvent(new Event('anfragen-aktualisiert'))
    })
  }

  return (
    <div
      className="w-full p-4 rounded-xl"
      style={{
        background: erledigt ? 'var(--color-bg)' : 'var(--color-surface)',
        border: erledigt ? '1.5px solid var(--color-border)' : '1.5px solid #FED7AA',
        boxShadow: erledigt ? 'none' : '0 1px 4px rgba(0,0,0,0.05)',
      }}
    >
      <div className="flex items-start justify-between gap-4">
        {/* Nur der Anfrage-Inhalt wird im Archiv abgeblendet — die Notiz bleibt gut lesbar */}
        <div className="flex-1 min-w-0" style={{ opacity: erledigt ? 0.6 : 1 }}>
          <p className="font-medium" style={{ color: 'var(--color-text)', whiteSpace: 'pre-wrap' }}>
            {a.anliegen}
          </p>
          <div className="text-sm flex gap-3 flex-wrap mt-2 font-medium" style={{ color: 'var(--color-text-muted)' }}>
            {name && <span>{name}</span>}
            {a.telefon && <span>{a.telefon}</span>}
            <span>{zeit} Uhr</span>
            {a.reservierung_id && (
              <Link href={`/reservierungen/${a.reservierung_id}`} className="underline" style={{ color: 'var(--color-primary)' }}>
                Zur Reservierung
              </Link>
            )}
          </div>
        </div>

        {!erledigt && modus === 'anzeige' && (
          <button
            onClick={() => oeffnen('erledigen')}
            disabled={pending}
            className="shrink-0 h-12 px-4 rounded-lg text-sm font-semibold disabled:opacity-50"
            style={{ background: '#EA580C', color: '#fff' }}
          >
            Erledigt
          </button>
        )}
      </div>

      {/* Vorhandene Notiz */}
      {modus === 'anzeige' && a.notiz && (
        <div
          className="mt-3 p-3 rounded-lg"
          style={{ background: '#FFFBEB', border: '1px solid #FDE68A' }}
        >
          <p className="text-xs font-semibold" style={{ color: '#92400E' }}>
            Notiz{a.notiz_am ? ` · ${formatiereNotizZeit(a.notiz_am)} Uhr` : ''}
          </p>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {a.notiz}
          </p>
        </div>
      )}

      {modus === 'anzeige' && (
        <button
          onClick={() => oeffnen('bearbeiten')}
          className="mt-2 min-h-12 px-2 text-sm font-semibold underline"
          style={{ color: 'var(--color-primary)' }}
        >
          {a.notiz ? 'Notiz bearbeiten' : 'Notiz hinzufügen'}
        </button>
      )}

      {/* Notiz-Feld (beim Erledigen optional, sonst Bearbeiten) */}
      {modus !== 'anzeige' && (
        <div className="mt-3 flex flex-col gap-2">
          <label className="text-sm font-semibold" style={{ color: 'var(--color-text)' }}>
            Notiz{modus === 'erledigen' ? ' (optional)' : ''}
          </label>
          <textarea
            value={text}
            onChange={e => { setText(e.target.value); setFehler(null) }}
            rows={3}
            maxLength={NOTIZ_MAX_ZEICHEN}
            autoFocus
            placeholder="z. B. Kundin zurückgerufen, Termin verschoben – Name"
            className="w-full p-3 rounded-lg text-sm"
            style={{ border: '1.5px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' }}
          />
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs" style={{ color: fehler ? '#DC2626' : 'var(--color-text-muted)' }}>
              {fehler ?? (modus === 'bearbeiten' && a.notiz ? 'Leeres Feld löscht die Notiz.' : `${text.trim().length}/${NOTIZ_MAX_ZEICHEN}`)}
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => { setModus('anzeige'); setFehler(null) }}
                disabled={pending}
                className="h-12 px-4 rounded-lg text-sm font-semibold disabled:opacity-50"
                style={{ border: '1.5px solid var(--color-border)', color: 'var(--color-text)' }}
              >
                Abbrechen
              </button>
              <button
                onClick={speichern}
                disabled={pending}
                className="h-12 px-4 rounded-lg text-sm font-semibold disabled:opacity-50"
                style={{ background: modus === 'erledigen' ? '#EA580C' : 'var(--color-primary)', color: '#fff' }}
              >
                {pending ? 'Speichern…' : modus === 'erledigen' ? 'Als erledigt speichern' : 'Notiz speichern'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function AnfragenListe({ offen, erledigt }: Props) {
  const [tab, setTab] = useState<'offen' | 'archiv'>('offen')

  const liste = tab === 'offen' ? offen : erledigt

  return (
    <div className="flex flex-col gap-4">
      {/* Tabs */}
      <div className="flex gap-2 border-b" style={{ borderColor: 'var(--color-border)' }}>
        {([
          ['offen', `Offen (${offen.length})`],
          ['archiv', `Archiv (${erledigt.length})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className="px-4 py-2 text-sm font-semibold -mb-px"
            style={{
              color: tab === key ? 'var(--color-primary)' : 'var(--color-text-muted)',
              borderBottom: tab === key ? '2px solid var(--color-primary)' : '2px solid transparent',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {liste.length === 0 ? (
        <div
          className="flex items-center justify-center py-24 rounded-2xl"
          style={{ background: 'var(--color-surface)', border: '1.5px solid var(--color-border)' }}
        >
          <p style={{ color: 'var(--color-text-muted)' }}>
            {tab === 'offen' ? 'Keine offenen Anfragen.' : 'Noch keine erledigten Anfragen im Archiv.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {liste.map(a => (
            <AnfrageKarte key={a.id} a={a} erledigt={tab === 'archiv'} />
          ))}
        </div>
      )}
    </div>
  )
}
