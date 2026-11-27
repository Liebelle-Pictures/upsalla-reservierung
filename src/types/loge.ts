export interface Loge {
  id: string
  name: string
  standort_id: string
  max_kinder: number       // 20
  tische_anzahl: number    // 2
  ist_babywelt: boolean
  aktiv: boolean
  kapazitaet_flexibel: boolean
  verfuegbarkeit_regel: string | null   // z.B. 'KEIN_WE_NACHMITTAG' — null = normale Verfügbarkeit
  // Nur flexible Logen (Migration 016): 1 = eine Gruppe pro Slot, null = beliebig viele
  max_gruppen?: number | null
  // Migration 017: false = nur eine Gruppe pro Slot (Babywelt); fehlt → teilbar
  teilbar?: boolean | null
  // Hinweis der Loge (Migration 015), z.B. BBQ Zelt draußen
  hinweis?: string | null
  hinweis_kurz?: string | null
}

export interface Zeitslot {
  nummer: 1 | 2
  start: string  // 'HH:MM'
  ende: string   // 'HH:MM'
  wochentage: ('MO' | 'DI' | 'MI' | 'DO' | 'FR' | 'SA' | 'SO' | 'FEIERTAG' | 'FERIEN')[]
}

export interface SlotVerfuegbarkeit {
  loge_id: string
  datum: string
  zeitslot: 1 | 2
  verfuegbar: boolean
  reservierung_id?: string
}
