// Welche Reservierungen kann das Kalender-Raster NICHT anzeigen? (Vorfall 24.11.2026: eine
// Lena-Buchung mit zeitslot=2 an einem Wochentag fehlte im Kalender, die Loge wirkte frei.)
// Das Raster zeigt nur die Zeitslots des Tages und die aktiven Logen — alles andere wird
// stattdessen oben im Kalender als Warnung aufgelistet. Reine Funktion.

export type VersteckGrund = 'zeitslot' | 'loge'

export function nichtAngezeigteReservierungen<T extends { loge_id: string; zeitslot: number }>(
  reservierungen: T[],
  logenIds: string[],
  slotNummern: number[],
): Array<{ reservierung: T; grund: VersteckGrund }> {
  const logen = new Set(logenIds)
  const slots = new Set(slotNummern)
  return reservierungen.flatMap((r): Array<{ reservierung: T; grund: VersteckGrund }> => {
    if (!slots.has(r.zeitslot)) return [{ reservierung: r, grund: 'zeitslot' }]
    if (!logen.has(r.loge_id)) return [{ reservierung: r, grund: 'loge' }]
    return []
  })
}
