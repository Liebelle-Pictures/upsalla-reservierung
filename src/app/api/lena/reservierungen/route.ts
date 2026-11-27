import { NextRequest, NextResponse } from 'next/server'
import { pruefeLenaAuth } from '@/lib/lena/auth'
import { istExklusiveBelegung, flexibleLogeHatPlatz, maxGruppenDerLoge, logeIstTeilbar } from '@/lib/utils/belegung'
import { LENA_GRUPPEN_MAX_KINDER_PRO_TAG, gruppenKinderAmTag, gruppenTageslimitUeberschritten, hinweisTageslimit } from '@/lib/lena/gruppen'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { sendeSMS } from '@/lib/twilio/client'
import { berechneGesamtbetrag, berechneAnzahlung, berechneGruppenBetrag, gruppenPreisProKind } from '@/lib/utils/preise'
import { istPreisteuerterTag } from '@/lib/utils/feiertage'
import { logeIstVerfuegbarFuerSlot, zeitslotZeitraum, istGeschlossen, istWochenende, GRUPPEN_ZEIT_ANZEIGE, slotExistiertAmTag, hinweisSlotGibtEsNicht } from '@/lib/utils/zeitslots'
import { istGueltigeTelefonnummer } from '@/lib/utils/telefon'
import { extrahiereAnruferNummer, zuLokalesFormat } from '@/lib/lena/callerPhone'
import { WUPPERTAL_STANDORT_ID } from '@/lib/config'
import { erstelleAnzahlungsSession } from '@/lib/stripe/client'

export const dynamic = 'force-dynamic'

function normalisiertDatum(raw: string): string | null {
  if (!raw) return null
  let result: string | null = null
  const isoMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (isoMatch) result = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`
  if (!result) {
    const deMatch = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/)
    if (deMatch) result = `${deMatch[3]}-${deMatch[2].padStart(2, '0')}-${deMatch[1].padStart(2, '0')}`
  }
  if (!result) {
    const monate: Record<string, string> = { januar:'01',februar:'02',märz:'03',april:'04',mai:'05',juni:'06',juli:'07',august:'08',september:'09',oktober:'10',november:'11',dezember:'12' }
    const nameMatch = raw.toLowerCase().match(/(\d{1,2})\.?\s+(\w+)\s+(\d{4})/)
    if (nameMatch && monate[nameMatch[2]]) result = `${nameMatch[3]}-${monate[nameMatch[2]]}-${nameMatch[1].padStart(2, '0')}`
  }
  if (!result) return null
  const jahr = parseInt(result.slice(0, 4))
  if (jahr < 2026) result = '2026' + result.slice(4)
  return result
}

// POST /api/lena/reservierungen — Reservierung durch Lena erstellen
export async function POST(request: NextRequest) {
  const auth = pruefeLenaAuth(request)
  if (auth) return auth

  let body: Record<string, unknown>
  let raw: Record<string, unknown>
  try {
    raw = await request.json()
    // Retell sendet Argumente in body.args
    body = (raw.args ?? raw) as Record<string, unknown>
  } catch {
    return NextResponse.json({ fehler: 'Ungültiges JSON' }, { status: 400 })
  }
  const { datum, loge_id: loge_id_raw, loge_name, zeitslot, typ, kinder_anzahl, erwachsene_anzahl, vorname, nachname, email, notizen } = body as {
    datum: string
    loge_id?: string
    loge_name?: string
    zeitslot: number
    typ: string
    kinder_anzahl: number
    erwachsene_anzahl?: number
    vorname: string
    nachname: string
    email?: string
    notizen?: string
  }
  let telefon = (body as { telefon?: string }).telefon
  const erwachsene = Number(erwachsene_anzahl ?? 0)

  if (!datum || !zeitslot || !typ || !kinder_anzahl || !vorname || !nachname) {
    return NextResponse.json({ hinweis: `Noch fehlende Angaben: ${[!datum && 'datum', !zeitslot && 'zeitslot', !typ && 'typ', !kinder_anzahl && 'kinder_anzahl', !vorname && 'vorname', !nachname && 'nachname'].filter(Boolean).join(', ')}. Bitte beim Kunden erfragen.` })
  }

  // Fallback: Das LLM übergibt beim Telefonfeld manchmal einen Platzhalter (z.B. "+49") statt
  // {{caller_phone}} korrekt zu verwenden, obwohl die echte Nummer verfügbar ist — reale
  // Testanrufe haben das wiederholt gezeigt. Server-seitiger Fallback auf die tatsächliche
  // Anrufer-Nummer aus dem Call-Objekt macht das unabhängig vom LLM-Verhalten zuverlässig.
  if (!telefon || !istGueltigeTelefonnummer(telefon)) {
    const anruferNummer = extrahiereAnruferNummer(raw)
    if (anruferNummer) {
      telefon = zuLokalesFormat(anruferNummer)
    }
  }

  if (!telefon) {
    return NextResponse.json({ hinweis: 'Noch fehlende Angaben: telefon. Bitte beim Kunden erfragen.' })
  }

  if (!istGueltigeTelefonnummer(telefon)) {
    return NextResponse.json({ hinweis: 'Die übergebene Telefonnummer ist ungültig (keine erkennbare Ziffernfolge). Bitte den Kunden nochmal explizit nach der Telefonnummer fragen, Ziffer für Ziffer bestätigen lassen, und dann erneut versuchen.' })
  }

  const datumKorrigiert = normalisiertDatum(datum)
  if (!datumKorrigiert) {
    return NextResponse.json({ hinweis: 'Datum konnte nicht verarbeitet werden. Bitte nochmal mit dem Kunden bestätigen.' })
  }
  if (istGeschlossen(new Date(datumKorrigiert + 'T00:00:00'))) {
    return NextResponse.json({ hinweis: 'Der Park ist an diesem Tag geschlossen. Bitte ein anderes Datum vorschlagen.' })
  }
  if (typ === 'GRUPPE' && istWochenende(new Date(datumKorrigiert + 'T00:00:00'))) {
    return NextResponse.json({ hinweis: 'Gruppenbuchungen sind nur Montag bis Freitag möglich, nicht am Wochenende. Bitte ein anderes Datum vorschlagen.' })
  }
  // Gibt es den Zeitslot an diesem Tag? An Wochentagen nur Slot 1 — ein zeitslot=2 würde im
  // Kalender nicht angezeigt und an der Belegung von Slot 1 vorbei gebucht (Vorfall 24.11.2026).
  {
    const datumObj = new Date(datumKorrigiert + 'T00:00:00')
    const teuer = await istPreisteuerterTag(datumObj)
    if (!slotExistiertAmTag(datumObj, Number(zeitslot), teuer)) {
      console.warn(`[create_reservation] zeitslot=${zeitslot} gibt es am ${datumKorrigiert} nicht — abgelehnt`)
      return NextResponse.json({ hinweis: hinweisSlotGibtEsNicht(datumObj, teuer) })
    }
  }

  // loge_id aus loge_name auflösen falls nötig
  let loge_id = loge_id_raw
  if (!loge_id && loge_name) {
    const { data: loge } = await supabaseAdmin
      .from('logen')
      .select('id')
      .eq('standort_id', WUPPERTAL_STANDORT_ID)
      .ilike('name', `%${loge_name}%`)
      .maybeSingle()
    if (!loge) {
      return NextResponse.json({ hinweis: `Loge "${loge_name}" nicht gefunden. Bitte eine der verfügbaren Logen auswählen.` })
    }
    loge_id = loge.id
  }

  if (!loge_id) {
    return NextResponse.json({ hinweis: 'Loge nicht angegeben. Bitte Loge vom Kunden erfragen.' })
  }

  // Duplikat-Schutz: gleiche Loge/Datum von Lena in den letzten 15 Minuten angelegt?
  // Verhindert, dass wiederholte create_reservation-Aufrufe (z.B. weil Lena unsicher war, ob
  // der erste Versuch geklappt hat, oder weil sie eine falsch verstandene Angabe wie Kinderzahl
  // oder Loge korrigiert statt die vorherige Reservierung zu ändern) mehrere separate
  // Reservierungen + Stripe-Links + SMS erzeugen. Bewusst OHNE kinder_anzahl im Abgleich —
  // gerade eine Korrektur der Kinderzahl zwischen zwei Versuchen ist der häufigste Fall.
  // Ausnahme Logen mit mehreren Gruppen pro Slot (max_gruppen ≠ 1, z.B. Loge „Gruppen“): dort
  // ist eine zweite Lena-Buchung derselben Loge/desselben Tages meist eine ANDERE Kita/Schule →
  // nur als Duplikat werten, wenn dieselbe Telefonnummer bucht (Migration 016).
  const { data: dupLoge } = await supabaseAdmin.from('logen').select('kapazitaet_flexibel, max_gruppen').eq('id', loge_id).maybeSingle()
  const mehrereGruppen = !!dupLoge?.kapazitaet_flexibel && maxGruppenDerLoge(dupLoge) !== 1
  const fuenfzehnMinutenVorher = new Date(Date.now() - 15 * 60 * 1000).toISOString()
  let dupAbfrage = supabaseAdmin
    .from('reservierungen')
    .select(mehrereGruppen ? 'id, kunden!inner(telefon)' : 'id')
    .eq('loge_id', loge_id)
    .eq('datum', datumKorrigiert)
    // Nur eigene Lena-Buchungen — eine fremde Online-Buchung ist kein Duplikat dieses Anrufs
    .is('erstellt_von', null)
    .eq('angenommen_von', 'KI LENA')
    .neq('status', 'STORNIERT')
    .gte('erstellt_am', fuenfzehnMinutenVorher)
  if (mehrereGruppen) dupAbfrage = dupAbfrage.eq('kunden.telefon', telefon)
  const { data: kuerzlichErstelltRoh } = await dupAbfrage
    .order('erstellt_am', { ascending: false })
    .limit(1)
    .maybeSingle()
  const kuerzlichErstellt = kuerzlichErstelltRoh as { id: string } | null

  if (kuerzlichErstellt) {
    return NextResponse.json({ hinweis: `Es wurde vor Kurzem bereits eine sehr ähnliche Reservierung für dieses Datum und diese Loge angelegt (ID: ${kuerzlichErstellt.id}). NICHT erneut mit create_reservation anlegen. Falls ein Detail wie Name oder Telefonnummer korrigiert werden muss, nutze change_reservation mit dieser ID. Falls es sich um eine andere, neue Familie handelt, das dem Kunden mitteilen und das Team informieren lassen.` })
  }

  // Loge-Info laden: Verfügbarkeitsregel + reale Kapazität
  const { data: logeInfo } = await supabaseAdmin
    .from('logen')
    .select('verfuegbarkeit_regel, max_kinder, kapazitaet_flexibel, max_gruppen, teilbar')
    .eq('id', loge_id)
    .single()

  if (!logeIstVerfuegbarFuerSlot(logeInfo?.verfuegbarkeit_regel ?? null, new Date(datumKorrigiert + 'T00:00:00'), zeitslot)) {
    return NextResponse.json({ hinweis: 'Diese Loge ist an diesem Tag/Zeitslot nicht verfügbar. Bitte einen anderen Termin oder eine andere Loge wählen.' })
  }

  // Gruppen bis 150 Kinder darf Lena selbstständig bestätigen — darüber braucht es eine
  // manuelle Prüfung durch das Upsalla-Team (Vorgabe von Upsalla, 2026-09-08)
  if (typ === 'GRUPPE' && kinder_anzahl > 150) {
    return NextResponse.json({ hinweis: `Gruppen über 150 Kinder kann ich nicht selbstständig bestätigen (angefragt: ${kinder_anzahl} Kinder). Bitte den Kunden bitten, das Team direkt zu kontaktieren — Name, Telefonnummer und gewünschter Termin sollten trotzdem notiert werden, damit das Team sich meldet.` })
  }

  // Tageslimit für Gruppen, die Lena selbst bestätigt (Personal: kein Limit) — Migration 016
  if (typ === 'GRUPPE' && LENA_GRUPPEN_MAX_KINDER_PRO_TAG !== null) {
    const bereits = await gruppenKinderAmTag(WUPPERTAL_STANDORT_ID, datumKorrigiert)
    if (gruppenTageslimitUeberschritten(bereits, kinder_anzahl)) {
      return NextResponse.json({ hinweis: hinweisTageslimit(bereits, kinder_anzahl, LENA_GRUPPEN_MAX_KINDER_PRO_TAG) })
    }
  }

  // Doppelbelegung/Kapazität prüfen — gilt nicht für interne Sperrungen; Gruppen (Kita/Schule)
  // nur in flexiblen Logen (max_gruppen: BBQ Zelt eine Gruppe, Loge Gruppen beliebig viele)
  const logeKapazitaetRelevant = typ !== 'INTERN' && (typ !== 'GRUPPE' || logeInfo?.kapazitaet_flexibel === true)

  if (logeKapazitaetRelevant) {
    const { data: aktiveBelegungen } = await supabaseAdmin
      .from('reservierungen')
      .select('kinder_anzahl, ganze_loge, status')
      .eq('loge_id', loge_id)
      .eq('datum', datumKorrigiert)
      .eq('zeitslot', zeitslot)
      .neq('status', 'STORNIERT')

    const belegungen = aktiveBelegungen ?? []
    const bereitsKinder = belegungen.reduce((s, r) => s + r.kinder_anzahl, 0)

    if (logeInfo?.kapazitaet_flexibel) {
      // z.B. BBQ Zelt: keine feste Kinder-Obergrenze, Gruppen pro Slot nach logen.max_gruppen
      if (!flexibleLogeHatPlatz(belegungen, maxGruppenDerLoge(logeInfo))) {
        return NextResponse.json({ hinweis: 'Dieser Slot ist bereits belegt. Bitte einen anderen Termin oder eine andere Loge wählen.' })
      }
    } else if (logeInfo && !logeIstTeilbar(logeInfo)) {
      // Nicht teilbare Loge (Babywelt, Migration 017): nur eine Gruppe pro Slot
      if (belegungen.length >= 1) {
        return NextResponse.json({ hinweis: 'Diese Loge ist für diesen Slot bereits belegt (Babywelt-Logen werden nicht geteilt). Bitte einen anderen Termin oder eine andere Loge wählen.' })
      }
      if (kinder_anzahl > (logeInfo.max_kinder ?? 16)) {
        return NextResponse.json({ hinweis: `Diese Loge fasst maximal ${logeInfo.max_kinder ?? 16} Kinder. Bitte eine andere Loge vorschlagen oder die Gruppe aufteilen.` })
      }
    } else {
      const maxKinder = logeInfo?.max_kinder ?? 16
      if (belegungen.length >= 2) {
        return NextResponse.json({ hinweis: 'Dieser Slot ist bereits mit zwei Gruppen belegt. Bitte einen anderen Termin oder eine andere Loge wählen.' })
      }
      if (belegungen.length === 1) {
        const ersteGruppe = belegungen[0]
        // 10+ Kinder oder „ganze Loge“ (Migration 014) → exklusiv; Text bleibt wie bisher
        if (istExklusiveBelegung(ersteGruppe)) {
          return NextResponse.json({ hinweis: 'Diese Loge ist für diesen Slot exklusiv belegt (10+ Kinder). Bitte einen anderen Termin oder eine andere Loge wählen.' })
        }
        if (kinder_anzahl >= 10) {
          return NextResponse.json({ hinweis: `In dieser Loge/diesem Slot gibt es bereits eine Gruppe mit ${ersteGruppe.kinder_anzahl} Kindern. Eine exklusive Buchung (10+ Kinder) ist nicht mehr möglich.` })
        }
        if (bereitsKinder + kinder_anzahl > maxKinder) {
          return NextResponse.json({ hinweis: `In dieser Loge sind bereits ${bereitsKinder} Kinder gebucht. Maximal ${maxKinder - bereitsKinder} weitere Kinder möglich.` })
        }
      }
      if (belegungen.length === 0 && kinder_anzahl > maxKinder) {
        return NextResponse.json({ hinweis: `Diese Loge fasst maximal ${maxKinder} Kinder. Bitte eine andere Loge vorschlagen oder die Gruppe aufteilen.` })
      }
    }
  }

  const weekend = await istPreisteuerterTag(new Date(datumKorrigiert + 'T00:00:00'))
  const gesamtbetrag = typ === 'GRUPPE'
    ? berechneGruppenBetrag(kinder_anzahl, erwachsene)
    : berechneGesamtbetrag(kinder_anzahl, weekend, erwachsene)
  const anzahlungBetrag = typ === 'GRUPPE' ? 0 : berechneAnzahlung(gesamtbetrag)
  const paketPreisProKind = typ === 'GRUPPE' ? gruppenPreisProKind(kinder_anzahl) : (weekend ? 27.0 : 23.0)

  // Kunde suchen oder anlegen
  const { data: vorhandenerKunde } = await supabaseAdmin
    .from('kunden')
    .select('id')
    .eq('telefon', telefon)
    .maybeSingle()

  let kundeId: string

  if (vorhandenerKunde) {
    await supabaseAdmin.from('kunden').update({ vorname, nachname, email: email ?? null }).eq('id', vorhandenerKunde.id)
    kundeId = vorhandenerKunde.id
  } else {
    const { data: neuerKunde, error } = await supabaseAdmin
      .from('kunden')
      .insert({ standort_id: WUPPERTAL_STANDORT_ID, vorname, nachname, telefon, email: email ?? null, dsgvo_einwilligung: true, newsletter_opt_in: false })
      .select('id')
      .single()
    if (error || !neuerKunde) {
      return NextResponse.json({ fehler: 'Kunde konnte nicht gespeichert werden' }, { status: 500 })
    }
    kundeId = neuerKunde.id
  }

  // Stornierte Reservierung wiederverwenden oder neu anlegen
  const { data: storniert } = await supabaseAdmin
    .from('reservierungen')
    .select('id')
    .eq('loge_id', loge_id)
    .eq('datum', datumKorrigiert)
    .eq('zeitslot', zeitslot)
    .eq('status', 'STORNIERT')
    .maybeSingle()

  const reservierungsDaten = {
    standort_id: WUPPERTAL_STANDORT_ID,
    loge_id,
    kunde_id: kundeId,
    typ,
    status: 'BESTAETIGT_AUSSTEHEND',
    datum: datumKorrigiert,
    zeitslot,
    kinder_anzahl,
    erwachsene_anzahl: erwachsene,
    paket_preis_pro_kind: paketPreisProKind,
    gesamtbetrag,
    anzahlung_betrag: anzahlungBetrag,
    notizen: notizen ?? null,
    angenommen_von: 'KI LENA',
    stripe_payment_link: null,
    stripe_payment_intent_id: null,
    aktualisiert_am: new Date().toISOString(),
    // WICHTIG: explizit null setzen, nicht weglassen. Beim Wiederverwenden einer stornierten
    // Reservierung (.update() unten) würde ein fehlendes Feld den ALTEN Wert unverändert lassen
    // — steckte dort z.B. noch eine Personal-User-ID aus einem früheren Import/einer früheren
    // Buchung, wurde die neue Lena-Buchung fälschlich nicht als Lena-Buchung gezählt (erstellt_von
    // IS NULL ist das Kriterium in getLenaStatistik() und in der Anruf-Statistik-Heuristik).
    // Gefunden bei der Analyse der Wochenbericht-Abschlussquote vom 21.09.2026.
    erstellt_von: null,
    // Gleiches Problem bei Feldern aus Online-Buchung/Bestätigung (Migrationen 011/013/014): ein
    // wiederverwendeter Datensatz mit altem bestaetigung_gesendet_am würde die Zahlungsbestätigung
    // der NEUEN Buchung unterdrücken, ein altes ganze_loge die Loge sperren. Daher zurücksetzen.
    ganze_loge: false,
    bestaetigung_gesendet_am: null,
    online_hold_bis: null,
    idempotenz_schluessel: null,
  }

  let reservierungId: string

  if (storniert) {
    await supabaseAdmin.from('reservierungen').update(reservierungsDaten).eq('id', storniert.id)
    reservierungId = storniert.id
  } else {
    const { data: neu, error } = await supabaseAdmin
      .from('reservierungen')
      .insert(reservierungsDaten)
      .select('id')
      .single()
    if (error || !neu) {
      if (error?.code === '23505') {
        return NextResponse.json({ fehler: 'Dieser Slot ist bereits belegt' }, { status: 409 })
      }
      return NextResponse.json({ fehler: 'Reservierung konnte nicht gespeichert werden' }, { status: 500 })
    }
    reservierungId = neu.id
  }

  // Stripe Checkout Session erstellen
  const datumAnzeige = new Date(datumKorrigiert + 'T00:00:00').toLocaleDateString('de-DE', {
    weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
  })
  const { start: lenaSlotStart, ende: lenaSlotEnde } = zeitslotZeitraum(zeitslot, weekend)
  // Bindestrich statt Halbgeviertstrich (–) — zwingt sonst die SMS auf UCS-2-Encoding (67 statt
  // 153 Zeichen/Segment), wodurch sich die Twilio-Kosten etwa verdoppeln. zeitAnzeige wird auch
  // in der Stripe-Beschreibung verwendet, dort ist der Zeichensatz irrelevant — kein Nachteil.
  const zeitAnzeige = `${lenaSlotStart}-${lenaSlotEnde}`

  let zahlungsLink: string | null = null
  if (typ === 'GEBURTSTAG' || typ === 'BABYWELT_GEBURTSTAG') {
    try {
      const session = await erstelleAnzahlungsSession({
        betragCent: Math.round(anzahlungBetrag * 100),
        reservierungId,
        beschreibung: `Anzahlung Geburtstag Upsalla – ${datumAnzeige} (${zeitAnzeige})`,
        kundenEmail: email as string | undefined,
      })
      zahlungsLink = session.url
      // zahlungslink_erstellt_am startet die Uhr für die automatische Zahlungserinnerung
      // (24h) und Stornierung (48h) — siehe /api/cron/lena-zahlungserinnerung. Nur bei
      // Lena-Buchungen relevant (angenommen_von wird weiter unten auf 'KI LENA' gesetzt).
      await supabaseAdmin
        .from('reservierungen')
        .update({
          stripe_payment_link: zahlungsLink,
          stripe_session_id: session.id,
          zahlungslink_erstellt_am: new Date().toISOString(),
        })
        .eq('id', reservierungId)
    } catch (e) {
      console.error('[Stripe] Fehler beim Erstellen der Session:', e)
    }
  }

  // SMS mit Zahlungslink senden — als Kurzlink, spart SMS-Segmente/Kosten
  let smsLink: string | null = zahlungsLink
  if (zahlungsLink) {
    try {
      const { erstelleKurzlink } = await import('@/lib/utils/kurzlink')
      smsLink = await erstelleKurzlink(zahlungsLink, reservierungId)
    } catch (e) {
      console.error('[Kurzlink] Fehler beim Erstellen, verwende langen Link:', e)
    }
  }

  const smsText = typ === 'GRUPPE'
    ? `Hallo ${vorname}! Eure Gruppenbuchung im Upsalla Kinderpark am ${datumAnzeige} (${GRUPPEN_ZEIT_ANZEIGE}) für ${kinder_anzahl} Kinder ist vorgemerkt. Wir melden uns bei Rückfragen. Bei Fragen: 0202 2623339`
    : smsLink
    // "binnen 24 Std." statt nur "bitte bezahlen" — der Link ist technisch exakt 24h gültig
    // (Stripe-Maximum für mode=payment), die Zahlungserinnerung/Stornierung nach weiteren 24h
    // baut genau auf dieser Frist auf (siehe /api/cron/lena-zahlungserinnerung).
    ? `Hallo ${vorname}! Euer Geburtstag im Upsalla Kinderpark am ${datumAnzeige} (${zeitAnzeige}) für ${kinder_anzahl} Kinder ist vorgemerkt. Bitte Anzahlung von ${anzahlungBetrag.toFixed(2)} Euro binnen 24 Std. zahlen, sonst verfällt die Reservierung: ${smsLink}`
    : `Hallo ${vorname}! Euer Geburtstag im Upsalla Kinderpark am ${datumAnzeige} (${zeitAnzeige}) für ${kinder_anzahl} Kinder ist vorgemerkt. Anzahlung: ${anzahlungBetrag.toFixed(2)} Euro. Wir melden uns in Kürze mit dem Zahlungslink.`

  await sendeSMS(telefon, smsText)

  return NextResponse.json({
    erfolg: true,
    reservierung_id: reservierungId,
    datum: datumKorrigiert,
    gesamtbetrag,
    anzahlung: anzahlungBetrag,
    zahlungslink: zahlungsLink ?? 'wird nachgesendet',
  })
}

// GET /api/lena/reservierungen?telefon=... — Reservierungen nach Telefonnummer suchen
export async function GET(request: NextRequest) {
  const auth = pruefeLenaAuth(request)
  if (auth) return auth

  const telefon = request.nextUrl.searchParams.get('telefon')
  if (!telefon) {
    return NextResponse.json({ hinweis: 'Bitte zuerst die Telefonnummer des Kunden erfragen, dann erneut aufrufen.' })
  }

  const { data: kunde } = await supabaseAdmin
    .from('kunden')
    .select('id, vorname, nachname')
    .eq('telefon', telefon)
    .maybeSingle()

  if (!kunde) {
    return NextResponse.json({ reservierungen: [] })
  }

  const { data: reservierungen } = await supabaseAdmin
    .from('reservierungen')
    .select('id, datum, zeitslot, status, typ, kinder_anzahl, logen(name)')
    .eq('kunde_id', kunde.id)
    .neq('status', 'STORNIERT')
    .gte('datum', new Date().toISOString().slice(0, 10))
    .order('datum', { ascending: true })

  const reservierungenFormatiert = await Promise.all((reservierungen ?? []).map(async (r: Record<string, unknown>) => {
    const weekend = await istPreisteuerterTag(new Date((r.datum as string) + 'T00:00:00'))
    const { start, ende } = zeitslotZeitraum(r.zeitslot as number, weekend)
    return {
      id: r.id,
      datum: r.datum,
      zeitslot: `${start}–${ende} Uhr`,
      status: r.status,
      typ: r.typ,
      kinder_anzahl: r.kinder_anzahl,
      loge: (r.logen as { name: string } | null)?.name,
    }
  }))

  return NextResponse.json({
    kunde: { vorname: kunde.vorname, nachname: kunde.nachname },
    reservierungen: reservierungenFormatiert,
  })
}
