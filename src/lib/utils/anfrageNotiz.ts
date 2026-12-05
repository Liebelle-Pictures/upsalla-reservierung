// Notiz zu einer Lena-Anfrage (Migration 018, Seite /anfragen) — reine Funktionen, auch im Browser nutzbar.
// Kein Autor: alle nutzen einen gemeinsamen Login; wer genannt werden will, schreibt den Namen in den Text.

export const NOTIZ_MAX_ZEICHEN = 2000

export type NotizPruefung = { ok: true; notiz: string | null } | { ok: false; fehler: string }

// Leer bzw. nur Leerzeichen → null (keine Notiz / Notiz löschen). Länger als 2000 Zeichen → Fehler.
export function pruefeNotiz(eingabe: unknown): NotizPruefung {
  if (eingabe === null || eingabe === undefined) return { ok: true, notiz: null }
  if (typeof eingabe !== 'string') return { ok: false, fehler: 'Ungültige Notiz.' }
  const text = eingabe.trim()
  if (text === '') return { ok: true, notiz: null }
  if (text.length > NOTIZ_MAX_ZEICHEN) {
    return { ok: false, fehler: `Die Notiz ist zu lang (maximal ${NOTIZ_MAX_ZEICHEN} Zeichen).` }
  }
  return { ok: true, notiz: text }
}

// „05.12.2026, 14:30“ (Zeitzone Europe/Berlin, unabhängig vom Server)
export function formatiereNotizZeit(iso: string): string {
  return new Date(iso).toLocaleString('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}
