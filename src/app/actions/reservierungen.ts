'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { berechneGeburtstagsBetrag, berechneAnzahlung, berechneGruppenBetrag, gruppenPreisProKind, istGanzeLogeWirksam } from '@/lib/utils/preise'
import { pruefePersonalBelegung, maxGruppenDerLoge, logeIstTeilbar } from '@/lib/utils/belegung'
import { istPreisteuerterTag } from '@/lib/utils/feiertage'
import { logeIstVerfuegbarFuerSlot, zeitslotZeitraum, istGeschlossen, istWochenende, GRUPPEN_ZEIT_ANZEIGE, slotExistiertAmTag } from '@/lib/utils/zeitslots'
import { istGueltigeTelefonnummer } from '@/lib/utils/telefon'
import { WUPPERTAL_STANDORT_ID } from '@/lib/config'
import { erstelleAnzahlungsSession } from '@/lib/stripe/client'
import type { ReservierungTyp } from '@/types/reservierung'

// Nur Geburtstage können „ganze Loge“ buchen (Gruppen/Intern haben eigene Regeln)
function istGeburtstagsTyp(typ: ReservierungTyp): boolean {
  return typ === 'GEBURTSTAG' || typ === 'BABYWELT_GEBURTSTAG'
}

export type ReservierungFormState = {
  fehler?: string
} | undefined

export async function reservierungErstellen(
  _state: ReservierungFormState,
  formData: FormData,
): Promise<ReservierungFormState> {
  // Authentifizierung prüfen
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { fehler: 'Nicht angemeldet.' }

  // Formulardaten lesen
  const datum = formData.get('datum') as string
  const logeId = formData.get('loge_id') as string
  const zeitslot = Number(formData.get('zeitslot'))
  const typ = formData.get('typ') as ReservierungTyp
  const kinderAnzahl = Number(formData.get('kinder_anzahl'))
  const erwachseneAnzahl = Number(formData.get('erwachsene_anzahl'))
  const vorname = (formData.get('vorname') as string).trim()
  const nachname = (formData.get('nachname') as string).trim()
  const telefon = (formData.get('telefon') as string).trim()
  const email = (formData.get('email') as string | null)?.trim() || null
  const kindGeburtstag = (formData.get('kind_geburtstag') as string | null) || null
  const dsgvo = formData.get('dsgvo') === 'on'
  const notizen = (formData.get('notizen') as string | null)?.trim() || null
  const ganzeLogeGewuenscht = formData.get('ganze_loge') === 'on'
  // Fällt NIE auf "KI LENA" zurück — dieses Formular wird immer von eingeloggtem
  // Personal ausgefüllt, nie von Lena. Fallback ist der Account des Personals.
  const angenommenVon = (formData.get('angenommen_von') as string | null)?.trim() || user.email || 'Personal'

  // Validierung
  if (!datum || !logeId || !zeitslot || !typ || !vorname || !nachname || !telefon) {
    return { fehler: 'Bitte alle Pflichtfelder ausfüllen.' }
  }
  if (!istGueltigeTelefonnummer(telefon)) {
    return { fehler: 'Telefonnummer ungültig — bitte nur Ziffern (ggf. mit +) eingeben.' }
  }
  if (!dsgvo) {
    return { fehler: 'DSGVO-Einwilligung ist erforderlich.' }
  }
  if (kinderAnzahl < 1) {
    return { fehler: 'Mindestens 1 Kind erforderlich.' }
  }
  if (istGeschlossen(new Date(datum + 'T00:00:00'))) {
    return { fehler: 'Der Park ist an diesem Tag geschlossen — keine Reservierung möglich.' }
  }
  if (typ === 'GRUPPE' && istWochenende(new Date(datum + 'T00:00:00'))) {
    return { fehler: 'Gruppenbuchungen sind nur Montag bis Freitag möglich, nicht am Wochenende.' }
  }
  // Gibt es den Zeitslot an diesem Tag? (Wochentag: nur Slot 1)
  if (!slotExistiertAmTag(new Date(datum + 'T00:00:00'), zeitslot, await istPreisteuerterTag(new Date(datum + 'T00:00:00')))) {
    return { fehler: 'Diesen Zeitslot gibt es an diesem Tag nicht (an Wochentagen nur 15:00–19:00 Uhr).' }
  }

  // Loge-Info laden: Verfügbarkeitsregel + reale Kapazität
  const { data: logeInfo } = await supabaseAdmin
    .from('logen')
    .select('verfuegbarkeit_regel, max_kinder, kapazitaet_flexibel, max_gruppen, teilbar')
    .eq('id', logeId)
    .single()

  if (!logeIstVerfuegbarFuerSlot(logeInfo?.verfuegbarkeit_regel ?? null, new Date(datum + 'T00:00:00'), zeitslot)) {
    return { fehler: 'Diese Loge ist an diesem Tag/Zeitslot nicht verfügbar.' }
  }

  // „Ganze Loge (exklusiv)“: nur Geburtstage mit 1–9 Kindern in fester, teilbarer Loge, sonst ignoriert
  const teilbar = logeInfo ? logeIstTeilbar(logeInfo) : true
  const ganzeLoge = istGeburtstagsTyp(typ) && istGanzeLogeWirksam(ganzeLogeGewuenscht, kinderAnzahl, logeInfo?.kapazitaet_flexibel === true || !teilbar)

  // Doppelbelegung/Kapazität prüfen — nicht für interne Sperrungen; Gruppen (Kita/Schule) nur in
  // flexiblen Logen (max_gruppen: BBQ Zelt eine Gruppe, Loge Gruppen beliebig viele). Kein Tageslimit.
  const logeKapazitaetRelevant = typ !== 'INTERN' && (typ !== 'GRUPPE' || logeInfo?.kapazitaet_flexibel === true)

  if (logeKapazitaetRelevant) {
    const { data: aktiveBelegungen } = await supabaseAdmin
      .from('reservierungen')
      .select('kinder_anzahl, ganze_loge, status')
      .eq('loge_id', logeId)
      .eq('datum', datum)
      .eq('zeitslot', zeitslot)
      .neq('status', 'STORNIERT')

    const fehler = pruefePersonalBelegung(aktiveBelegungen ?? [], {
      kinderAnzahl, ganzeLoge, flexibel: logeInfo?.kapazitaet_flexibel === true, maxKinder: logeInfo?.max_kinder ?? 16,
      maxGruppen: logeInfo ? maxGruppenDerLoge(logeInfo) : 1, teilbar,
    })
    if (fehler) return { fehler }
  }

  // Preisberechnung (inkl. NRW Feiertage und Schulferien) — Gruppen haben eigene
  // Staffelpreise und keine Anzahlung (kein Online-Zahlvorgang für GRUPPE)
  const weekend = await istPreisteuerterTag(new Date(datum + 'T00:00:00'))
  const gesamtbetrag = typ === 'GRUPPE'
    ? berechneGruppenBetrag(kinderAnzahl, erwachseneAnzahl)
    : berechneGeburtstagsBetrag(kinderAnzahl, weekend, erwachseneAnzahl, ganzeLoge)
  const anzahlungBetrag = typ === 'GRUPPE' ? 0 : berechneAnzahlung(gesamtbetrag)
  const paketPreisProKind = typ === 'GRUPPE' ? gruppenPreisProKind(kinderAnzahl) : (weekend ? 27.0 : 23.0)

  // Kunde per Telefon suchen oder neu anlegen
  const { data: vorhandenerKunde } = await supabaseAdmin
    .from('kunden')
    .select('id')
    .eq('telefon', telefon)
    .maybeSingle()

  let kundeId: string

  if (vorhandenerKunde) {
    // Bestandskunde aktualisieren
    await supabaseAdmin
      .from('kunden')
      .update({ vorname, nachname, email, kind_geburtstag: kindGeburtstag, dsgvo_einwilligung: dsgvo })
      .eq('id', vorhandenerKunde.id)
    kundeId = vorhandenerKunde.id
  } else {
    // Neukunde anlegen
    const { data: neuerKunde, error: kundeError } = await supabaseAdmin
      .from('kunden')
      .insert({
        vorname,
        nachname,
        telefon,
        email,
        kind_geburtstag: kindGeburtstag,
        standort_id: WUPPERTAL_STANDORT_ID,
        dsgvo_einwilligung: dsgvo,
        newsletter_opt_in: false,
      })
      .select('id')
      .single()

    if (kundeError || !neuerKunde) {
      return { fehler: `Kunde konnte nicht gespeichert werden: ${kundeError?.message}` }
    }
    kundeId = neuerKunde.id
  }

  const neuerStatus = typ === 'INTERN' ? 'INTERN_GESPERRT' : typ === 'GRUPPE' ? 'GRUPPENANGEBOT' : 'BESTAETIGT_AUSSTEHEND'
  const reservierungsDaten = {
    standort_id: WUPPERTAL_STANDORT_ID,
    loge_id: logeId,
    kunde_id: kundeId,
    typ,
    status: neuerStatus,
    datum,
    zeitslot,
    kinder_anzahl: kinderAnzahl,
    erwachsene_anzahl: erwachseneAnzahl,
    paket_preis_pro_kind: paketPreisProKind,
    gesamtbetrag,
    anzahlung_betrag: anzahlungBetrag,
    notizen,
    angenommen_von: angenommenVon,
    stripe_payment_link: null,
    stripe_payment_intent_id: null,
    aktualisiert_am: new Date().toISOString(),
    ganze_loge: ganzeLoge,
    // Beim Wiederverwenden einer stornierten Reservierung (update unten) blieben fehlende Felder
    // alt: ein alter Bestätigungsstempel würde die Zahlungsbestätigung der neuen Buchung unterdrücken.
    bestaetigung_gesendet_am: null,
    online_hold_bis: null,
    idempotenz_schluessel: null,
  }

  // Prüfen ob stornierte Reservierung für diesen Slot existiert → wiederverwenden
  const { data: storniertVorhanden } = await supabaseAdmin
    .from('reservierungen')
    .select('id')
    .eq('loge_id', logeId)
    .eq('datum', datum)
    .eq('zeitslot', zeitslot)
    .eq('status', 'STORNIERT')
    .maybeSingle()

  let reservierung: { id: string } | null = null
  let resError = null

  if (storniertVorhanden) {
    // erstellt_von explizit überschreiben: sonst bleibt beim Wiederverwenden einer stornierten
    // Lena-Buchung null stehen und die Personal-Buchung zählt in der Lena-Statistik mit.
    const { data, error } = await supabaseAdmin
      .from('reservierungen')
      .update({ ...reservierungsDaten, erstellt_von: user.id })
      .eq('id', storniertVorhanden.id)
      .select('id')
      .single()
    reservierung = data
    resError = error
  } else {
    const { data, error } = await supabaseAdmin
      .from('reservierungen')
      .insert({ ...reservierungsDaten, erstellt_von: user.id })
      .select('id')
      .single()
    reservierung = data
    resError = error
  }

  if (resError || !reservierung) {
    return { fehler: `Fehler beim Speichern: ${resError?.message ?? 'Unbekannter Fehler'}` }
  }

  // Stripe Anzahlungs-Link generieren (nur für Geburtstag-Typen)
  let stripeUrl: string | null = null
  if (typ === 'GEBURTSTAG' || typ === 'BABYWELT_GEBURTSTAG') {
    try {
      const loge = await supabaseAdmin
        .from('logen')
        .select('name')
        .eq('id', logeId)
        .single()

      const beschreibung = `Anzahlung Geburtstag – ${loge.data?.name ?? 'Loge'}, ${new Date(datum + 'T00:00:00').toLocaleDateString('de-DE')}`

      const session = await erstelleAnzahlungsSession({
        betragCent: Math.round(anzahlungBetrag * 100),
        reservierungId: reservierung.id,
        beschreibung,
        kundenEmail: email ?? undefined,
      })
      stripeUrl = session.url

      console.log('[Stripe] URL generiert:', stripeUrl)

      const { error: updateError } = await supabaseAdmin
        .from('reservierungen')
        .update({ stripe_payment_link: stripeUrl, stripe_session_id: session.id })
        .eq('id', reservierung.id)

      if (updateError) {
        console.error('[Stripe] Update fehlgeschlagen:', updateError.message)
      }
    } catch (err) {
      console.error('[Stripe] Fehler beim Erstellen des Zahlungslinks:', err)
      // Stripe-Fehler blockieren nicht — Reservierung ist bereits gespeichert
    }
  }

  const datumAnzeige = new Date(datum + 'T00:00:00').toLocaleDateString('de-DE', {
    weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
  })
  const { start: slotStart, ende: slotEnde } = zeitslotZeitraum(zeitslot, weekend)
  // Bindestrich statt Halbgeviertstrich (–) — Letzterer gehört nicht zum GSM-7-Alphabet und
  // zwingt die gesamte SMS auf UCS-2-Encoding (67 statt 153 Zeichen pro Segment), wodurch sich
  // die Segmentanzahl und damit die Twilio-Kosten etwa verdoppeln. zeitAnzeige wird NUR in
  // SMS-Texten verwendet — zeitslotText (E-Mail) ist von der Segmentkosten-Problematik nicht
  // betroffen und bleibt bewusst mit „—" formatiert.
  const zeitAnzeige = `${slotStart}-${slotEnde}`
  const zeitslotText = `Slot ${zeitslot} — ${slotStart}–${slotEnde} Uhr`

  // Bestätigungs-SMS an Kunde senden — mit Zahlungslink (als Kurzlink, spart SMS-Segmente),
  // falls einer generiert wurde
  try {
    const { sendeSMS } = await import('@/lib/twilio/client')
    let smsLink: string | null = stripeUrl
    if (stripeUrl) {
      try {
        const { erstelleKurzlink } = await import('@/lib/utils/kurzlink')
        smsLink = await erstelleKurzlink(stripeUrl, reservierung.id)
      } catch (e) {
        console.error('[Kurzlink] Fehler beim Erstellen, verwende langen Link:', e)
      }
    }
    const smsText = typ === 'GRUPPE'
      ? `Hallo ${vorname}, Ihre Gruppenbuchung bei Upsalla Kinderpark Wuppertal am ${datumAnzeige} (${GRUPPEN_ZEIT_ANZEIGE}) für ${kinderAnzahl} Kinder ist vorgemerkt. Bei Fragen: 0202 2623339`
      : smsLink
      ? `Hallo ${vorname}, Ihre Reservierung bei Upsalla Kinderpark Wuppertal am ${datumAnzeige} (${zeitAnzeige}) für ${kinderAnzahl} Kinder ist vorgemerkt. Anzahlung: ${anzahlungBetrag.toFixed(2)} €. Bitte hier bezahlen um den Termin zu sichern: ${smsLink}`
      : `Hallo ${vorname}, Ihre Reservierung bei Upsalla Kinderpark Wuppertal am ${datumAnzeige} (${zeitAnzeige}) für ${kinderAnzahl} Kinder ist bestätigt. Anzahlung: ${anzahlungBetrag.toFixed(2)} €. Bei Fragen: 0202 2623339`
    await sendeSMS(telefon, smsText)
  } catch (err) {
    console.error('[Twilio] SMS-Fehler:', err)
  }

  // Bestätigungs-E-Mail an Kunde senden (nur wenn E-Mail vorhanden)
  if (email) {
    try {
      const { sendeEmail } = await import('@/lib/resend/client')
      const { buchungsbestaetigungHtml } = await import('@/lib/resend/templates')

      // Aktuellen Stripe-Link lesen (wurde ggf. gerade gesetzt)
      const { data: aktuelleRes } = await supabaseAdmin
        .from('reservierungen')
        .select('stripe_payment_link, logen(name, hinweis)')
        .eq('id', reservierung.id)
        .single()

      const logeData = aktuelleRes?.logen
      const logeObj = (Array.isArray(logeData) ? logeData[0] : logeData) as unknown as { name: string; hinweis: string | null } | null
      const logeName = logeObj?.name ?? 'Loge'

      const { erzeugeReservierungICS } = await import('@/lib/utils/ics')

      await sendeEmail({
        an: email,
        betreff: `Buchungsbestätigung – ${datumAnzeige} · Upsalla Kinderpark Wuppertal`,
        html: buchungsbestaetigungHtml({
          vorname,
          nachname,
          datum: datumAnzeige,
          zeitslot: zeitslotText,
          logeName,
          logeHinweis: logeObj?.hinweis ?? null,
          kinderAnzahl,
          erwachseneAnzahl,
          gesamtbetrag,
          anzahlungBetrag,
          stripePaymentLink: aktuelleRes?.stripe_payment_link ?? null,
        }),
        kalenderAnhang: {
          dateiname: 'termin.ics',
          inhalt: erzeugeReservierungICS({
            reservierungId: reservierung.id, datum, startZeit: slotStart, endZeit: slotEnde, logeName, vorname,
          }),
          methode: 'REQUEST',
        },
      })
    } catch (err) {
      console.error('[Resend] E-Mail-Fehler:', err)
    }
  }

  revalidatePath('/')
  redirect(`/reservierungen/${reservierung.id}`)
}

export type BearbeitenState = { fehler?: string } | undefined

export async function reservierungAktualisieren(
  _state: BearbeitenState,
  formData: FormData,
): Promise<BearbeitenState> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { fehler: 'Nicht angemeldet.' }

  const id = formData.get('id') as string
  const datum = formData.get('datum') as string
  const typ = formData.get('typ') as ReservierungTyp
  const kinderAnzahl = Number(formData.get('kinder_anzahl'))
  const erwachseneAnzahl = Number(formData.get('erwachsene_anzahl'))
  const notizen = (formData.get('notizen') as string)?.trim() || null
  const vorname = (formData.get('vorname') as string).trim()
  const nachname = (formData.get('nachname') as string).trim()
  const telefon = (formData.get('telefon') as string).trim()
  const email = (formData.get('email') as string)?.trim() || null
  const kundeId = formData.get('kunde_id') as string
  // Fällt NIE auf "KI LENA" zurück — dieses Formular wird immer von eingeloggtem Personal ausgefüllt
  const angenommenVon = (formData.get('angenommen_von') as string | null)?.trim() || user.email || 'Personal'

  if (kinderAnzahl < 1) return { fehler: 'Mindestens 1 Kind erforderlich.' }
  if (!telefon) return { fehler: 'Telefonnummer ist erforderlich.' }

  // „Ganze Loge (exklusiv)“: nur Geburtstage mit 1–9 Kindern in fester Loge. Neu angehakt →
  // im Slot darf keine andere Gruppe sein (Loge/Datum/Slot ändert dieses Formular nicht).
  const { data: bisher } = await supabaseAdmin
    .from('reservierungen')
    .select('loge_id, datum, zeitslot, ganze_loge, logen(kapazitaet_flexibel, teilbar)')
    .eq('id', id)
    .single()
  if (!bisher) return { fehler: 'Reservierung nicht gefunden.' }
  type LogeKurz = { kapazitaet_flexibel: boolean; teilbar?: boolean | null }
  const logeRaw = bisher.logen as LogeKurz | LogeKurz[] | null
  const logeBisher = Array.isArray(logeRaw) ? logeRaw[0] : logeRaw
  // BBQ Zelt / Babywelt (nicht teilbar): Loge gehört der Gruppe ohnehin allein → kein „ganze Loge“
  const ohneTischteilung = logeBisher?.kapazitaet_flexibel === true || (!!logeBisher && !logeIstTeilbar(logeBisher))
  const ganzeLoge = istGeburtstagsTyp(typ) && istGanzeLogeWirksam(formData.get('ganze_loge') === 'on', kinderAnzahl, ohneTischteilung)
  if (ganzeLoge && !bisher.ganze_loge) {
    const { count } = await supabaseAdmin
      .from('reservierungen')
      .select('id', { count: 'exact', head: true })
      .eq('loge_id', bisher.loge_id)
      .eq('datum', bisher.datum)
      .eq('zeitslot', bisher.zeitslot)
      .neq('status', 'STORNIERT')
      .neq('id', id)
    if ((count ?? 0) > 0) return { fehler: 'Ganze Loge nicht möglich: In diesem Slot feiert schon eine andere Gruppe.' }
  }
  if (!istGueltigeTelefonnummer(telefon)) {
    return { fehler: 'Telefonnummer ungültig — bitte nur Ziffern (ggf. mit +) eingeben.' }
  }

  const weekend = await istPreisteuerterTag(new Date(datum + 'T00:00:00'))
  const gesamtbetrag = typ === 'GRUPPE'
    ? berechneGruppenBetrag(kinderAnzahl, erwachseneAnzahl)
    : berechneGeburtstagsBetrag(kinderAnzahl, weekend, erwachseneAnzahl, ganzeLoge)
  const anzahlungBetrag = typ === 'GRUPPE' ? 0 : berechneAnzahlung(gesamtbetrag)
  const paketPreisProKind = typ === 'GRUPPE' ? gruppenPreisProKind(kinderAnzahl) : (weekend ? 27.0 : 23.0)

  // Falls die Nummer geändert wurde: prüfen, ob sie bereits einem ANDEREN Kunden gehört
  const { data: kollision } = await supabaseAdmin
    .from('kunden')
    .select('id')
    .eq('telefon', telefon)
    .neq('id', kundeId)
    .maybeSingle()

  if (kollision) {
    return { fehler: `Diese Telefonnummer gehört bereits einem anderen Kunden. Bitte prüfen und ggf. die Kundendatensätze zusammenführen.` }
  }

  // Kundendaten aktualisieren
  const { error: kundeError } = await supabaseAdmin
    .from('kunden')
    .update({ vorname, nachname, telefon, email })
    .eq('id', kundeId)

  if (kundeError) return { fehler: `Fehler beim Speichern der Kundendaten: ${kundeError.message}` }

  // Reservierung aktualisieren
  const { error } = await supabaseAdmin
    .from('reservierungen')
    .update({
      typ,
      kinder_anzahl: kinderAnzahl,
      erwachsene_anzahl: erwachseneAnzahl,
      paket_preis_pro_kind: paketPreisProKind,
      gesamtbetrag,
      anzahlung_betrag: anzahlungBetrag,
      notizen,
      angenommen_von: angenommenVon,
      ganze_loge: ganzeLoge,
      aktualisiert_am: new Date().toISOString(),
    })
    .eq('id', id)

  if (error) return { fehler: `Fehler: ${error.message}` }

  revalidatePath('/')
  revalidatePath(`/reservierungen/${id}`)
  redirect(`/reservierungen/${id}`)
}

export async function verifizierteZahlung(reservierungId: string, sessionId: string): Promise<void> {
  try {
    const { stripe } = await import('@/lib/stripe/client')
    const session = await stripe.checkout.sessions.retrieve(sessionId)
    if (session.payment_status === 'paid' && session.metadata?.reservierung_id === reservierungId) {
      await supabaseAdmin
        .from('reservierungen')
        .update({
          status: 'BESTAETIGT_BEZAHLT',
          stripe_payment_intent_id: session.payment_intent as string ?? null,
        })
        .eq('id', reservierungId)

      // E-Mail aus Stripe Checkout in Kundendatenbank übernehmen
      const stripeEmail = session.customer_details?.email
      if (stripeEmail) {
        const { data: res } = await supabaseAdmin
          .from('reservierungen')
          .select('kunde_id')
          .eq('id', reservierungId)
          .single()

        if (res?.kunde_id) {
          await supabaseAdmin
            .from('kunden')
            .update({ email: stripeEmail })
            .eq('id', res.kunde_id)
        }
      }

      revalidatePath(`/reservierungen/${reservierungId}`)
      revalidatePath('/')
    }
  } catch (err) {
    console.error('[Stripe] Zahlungsverifizierung fehlgeschlagen:', err)
  }
}

export async function reservierungStornieren(
  id: string,
  mitAttest = false,
): Promise<{ rueckerstattungBetrag: number }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Nicht angemeldet.')

  // Alle nötigen Daten vorab laden
  const { data: res } = await supabaseAdmin
    .from('reservierungen')
    .select('datum, zeitslot, anzahlung_betrag, stripe_payment_intent_id, kunden(vorname, telefon, email), logen(name)')
    .eq('id', id)
    .single()

  if (!res) throw new Error('Reservierung nicht gefunden.')

  // 7-Tage-Regel prüfen
  const terminDatum = new Date(res.datum + 'T00:00:00')
  const heute = new Date(); heute.setHours(0, 0, 0, 0)
  const tageVorher = Math.ceil((terminDatum.getTime() - heute.getTime()) / (1000 * 60 * 60 * 24))
  const kostenlosStorno = tageVorher >= 7 || mitAttest

  // Stripe-Rückerstattung auslösen wenn berechtigt
  let rueckerstattungBetrag = 0
  if (kostenlosStorno && res.stripe_payment_intent_id && (res.anzahlung_betrag ?? 0) > 0) {
    try {
      const { erstelleRueckerstattung } = await import('@/lib/stripe/client')
      await erstelleRueckerstattung(res.stripe_payment_intent_id)
      rueckerstattungBetrag = res.anzahlung_betrag ?? 0
    } catch (err) {
      console.error('[Stripe] Rückerstattung fehlgeschlagen:', err)
    }
  }

  await supabaseAdmin
    .from('reservierungen')
    .update({ status: 'STORNIERT' })
    .eq('id', id)

  const kunde = (Array.isArray(res.kunden) ? res.kunden[0] : res.kunden) as { vorname: string; telefon: string | null; email: string | null } | null
  const logeRaw = res.logen
  const loge = (Array.isArray(logeRaw) ? logeRaw[0] : logeRaw) as unknown as { name: string } | null

  const datumAnzeige = terminDatum.toLocaleDateString('de-DE', {
    weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric',
  })
  const weekendStorno = await istPreisteuerterTag(terminDatum)
  const { start: stornoSlotStart, ende: stornoSlotEnde } = zeitslotZeitraum(res.zeitslot, weekendStorno)
  // Bindestrich statt Halbgeviertstrich — siehe Kommentar bei der ersten zeitAnzeige-Definition
  // oben (reservierungErstellen). zeitslotText bleibt für die E-Mail unverändert.
  const zeitAnzeige = `${stornoSlotStart}-${stornoSlotEnde}`
  const zeitslotText = `Slot ${res.zeitslot} — ${stornoSlotStart}–${stornoSlotEnde} Uhr`

  // Storno-SMS
  if (kunde?.telefon) {
    try {
      const { sendeSMS } = await import('@/lib/twilio/client')
      const smsText = rueckerstattungBetrag > 0
        ? `Hallo ${kunde.vorname}, Ihre Reservierung am ${datumAnzeige} (${zeitAnzeige} Uhr) wurde storniert. Die Anzahlung von ${rueckerstattungBetrag.toFixed(2)} € wird innerhalb von 5-10 Werktagen erstattet.`
        : `Hallo ${kunde.vorname}, Ihre Reservierung am ${datumAnzeige} (${zeitAnzeige} Uhr) wurde storniert. Bei Fragen: 0202 2623339`
      await sendeSMS(kunde.telefon, smsText)
    } catch (err) {
      console.error('[Twilio] Storno-SMS-Fehler:', err)
    }
  }

  // Storno-E-Mail
  if (kunde?.email) {
    try {
      const { sendeEmail } = await import('@/lib/resend/client')
      const { stornobestaetigungHtml } = await import('@/lib/resend/templates')
      const { erzeugeReservierungICS } = await import('@/lib/utils/ics')

      await sendeEmail({
        an: kunde.email,
        betreff: `Stornierungsbestätigung – ${datumAnzeige} · Upsalla Kinderpark Wuppertal`,
        html: stornobestaetigungHtml({
          vorname: kunde.vorname,
          datum: datumAnzeige,
          zeitslot: zeitslotText,
          logeName: loge?.name ?? 'Loge',
          rueckerstattungBetrag: rueckerstattungBetrag > 0 ? rueckerstattungBetrag : undefined,
          warBezahlt: Boolean(res.stripe_payment_intent_id),
        }),
        kalenderAnhang: {
          dateiname: 'termin-storniert.ics',
          inhalt: erzeugeReservierungICS({
            reservierungId: id, datum: res.datum, startZeit: stornoSlotStart, endZeit: stornoSlotEnde, logeName: loge?.name ?? 'Loge', vorname: kunde.vorname,
          }, true),
          methode: 'CANCEL',
        },
      })
    } catch (err) {
      console.error('[Resend] Storno-E-Mail-Fehler:', err)
    }
  }

  revalidatePath('/')
  revalidatePath(`/reservierungen/${id}`)
  return { rueckerstattungBetrag }
}

// Barzahlung vor Ort bestätigen — kein Stripe, kein SMS
export async function barzahlungBestaetigen(id: string): Promise<void> {
  const { data: r } = await supabaseAdmin
    .from('reservierungen')
    .select('notizen')
    .eq('id', id)
    .single()

  const neueNotiz = r?.notizen
    ? `${r.notizen} | Barzahlung vor Ort`
    : 'Barzahlung vor Ort'

  await supabaseAdmin
    .from('reservierungen')
    .update({ status: 'BESTAETIGT_BEZAHLT', notizen: neueNotiz })
    .eq('id', id)

  revalidatePath('/')
  revalidatePath(`/reservierungen/${id}`)
}
