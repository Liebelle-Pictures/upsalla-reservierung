// Belegungsregel der Logen (ohne DB, auch im Browser nutzbar) — siehe docs/module/online-buchung.md, 10.
// Eine Gruppe belegt eine (feste) Loge exklusiv, wenn sie 10+ Kinder hat ODER „ganze Loge“ gebucht hat.
// Nicht teilbare Logen (logen.teilbar = false, Migration 017 — Babywelt) nehmen immer nur EINE Gruppe auf.
// Gilt überall, wo Belegung berechnet wird: reserviere_online, verfuegbarkeit.ts (LENA + ONLINE),
// Lena reservieren/ändern, Personal-Formular, Kalender.
import { GANZE_LOGE_MIN_KINDER } from './preise'

// Ab dieser Kinderzahl belegt eine Gruppe die Loge exklusiv
export const EXKLUSIV_AB_KINDER = GANZE_LOGE_MIN_KINDER

export function istExklusiveBelegung(r: { kinder_anzahl: number; ganze_loge?: boolean | null }): boolean {
  return r.kinder_anzahl >= EXKLUSIV_AB_KINDER || r.ganze_loge === true
}

// Nicht teilbare Loge (Migration 017)? Spalte nicht geladen (undefined/null) → teilbar wie bisher.
export function logeIstTeilbar(loge: { teilbar?: boolean | null }): boolean {
  return loge.teilbar !== false
}

// Belegungsprüfung des Personal-Formulars (reservierungErstellen), als reine Funktion testbar
// (scripts/test-ganze-loge.ts). belegungen = aktive Reservierungen im Slot (ohne STORNIERT).
// Gibt den Fehlertext zurück oder null, wenn die neue Gruppe passt.
export function pruefePersonalBelegung(
  belegungen: Array<{ kinder_anzahl: number; ganze_loge?: boolean | null; status?: string | null }>,
  // maxGruppen nur für flexible Logen (logen.max_gruppen; fehlt → 1 wie bisher)
  // teilbar = false (Babywelt): nur eine Gruppe pro Slot; fehlt → teilbar wie bisher
  neu: { kinderAnzahl: number; ganzeLoge: boolean; flexibel: boolean; maxKinder: number; maxGruppen?: number | null; teilbar?: boolean },
): string | null {
  const bereitsKinder = belegungen.reduce((s, r) => s + r.kinder_anzahl, 0)
  if (neu.flexibel) {
    // BBQ Zelt: eine Gruppe pro Slot; Loge Gruppen: beliebig viele (max_gruppen null)
    return flexibleLogeHatPlatz(belegungen, neu.maxGruppen === undefined ? 1 : neu.maxGruppen) ? null : 'Dieser Slot ist bereits belegt.'
  }
  if (neu.teilbar === false) {
    if (belegungen.length >= 1) return 'Diese Loge wird nicht geteilt: In diesem Slot feiert schon eine Gruppe.'
    return neu.kinderAnzahl > neu.maxKinder ? `Diese Loge fasst maximal ${neu.maxKinder} Kinder.` : null
  }
  if (belegungen.length >= 2) return 'Dieser Slot ist bereits mit zwei Gruppen belegt.'
  if (neu.ganzeLoge && belegungen.length >= 1) return 'Ganze Loge nicht möglich: In diesem Slot feiert schon eine andere Gruppe.'
  if (belegungen.length === 1) {
    if (istExklusiveBelegung(belegungen[0])) {
      return belegungen[0].ganze_loge
        ? 'Diese Loge ist für diesen Slot exklusiv belegt (ganze Loge gebucht).'
        : 'Diese Loge ist für diesen Slot exklusiv belegt (10+ Kinder).'
    }
    if (neu.kinderAnzahl >= EXKLUSIV_AB_KINDER) {
      return `In dieser Loge gibt es bereits eine Gruppe mit ${belegungen[0].kinder_anzahl} Kindern. Exklusive Buchung nicht möglich.`
    }
    if (bereitsKinder + neu.kinderAnzahl > neu.maxKinder) {
      return `In dieser Loge sind bereits ${bereitsKinder} Kinder gebucht. Maximal ${neu.maxKinder - bereitsKinder} weitere möglich.`
    }
  }
  if (belegungen.length === 0 && neu.kinderAnzahl > neu.maxKinder) return `Diese Loge fasst maximal ${neu.maxKinder} Kinder.`
  return null
}

// ─── Flexible Logen (BBQ Zelt, Gruppen) — Migration 016 ───────────────────────────
// logen.max_gruppen: 1 = eine Gruppe pro Slot (wie bisher), n = höchstens n, null = beliebig viele.
// Nicht geladen (undefined) → 1, also wie vor Migration 016.
export function maxGruppenDerLoge(loge: { max_gruppen?: number | null }): number | null {
  return loge.max_gruppen === undefined ? 1 : loge.max_gruppen
}

// Passt eine weitere Gruppe in die flexible Loge? Eine interne Sperrung im Slot blockiert immer.
export function flexibleLogeHatPlatz(
  belegungen: Array<{ status?: string | null }>,
  maxGruppen: number | null,
): boolean {
  if (belegungen.some(r => r.status === 'INTERN_GESPERRT')) return false
  return maxGruppen === null || belegungen.length < maxGruppen
}
