-- Hinweis pro Loge (z.B. BBQ Zelt steht draußen) — siehe docs/module/online-buchung.md, Abschnitt 11.
-- Manuell im Supabase Dashboard → SQL Editor ausführen. Idempotent (mehrfach ausführbar).
--
-- hinweis       ganzer Text: Widget (unter der gewählten Karte, Übersicht), Bestätigungs-E-Mails,
--               Lena (api/lena/verfuegbarkeit, Feld „hinweis“ nur bei Logen mit Hinweis)
-- hinweis_kurz  kurzes Etikett auf der Karte im Widget (eine Zeile)
-- Beide nullable: Logen ohne Hinweis bleiben unverändert. Der aktuelle Code auf main liest die
-- Spalten nicht (feste Spaltenlisten) → Migration kann vor dem Deploy laufen.

alter table logen add column if not exists hinweis text;
alter table logen add column if not exists hinweis_kurz text;

-- Etikett muss auf eine Kartenzeile passen
alter table logen drop constraint if exists logen_hinweis_kurz_laenge;
alter table logen add constraint logen_hinweis_kurz_laenge check (hinweis_kurz is null or char_length(hinweis_kurz) <= 40);

update logen
   set hinweis = 'Das BBQ Zelt steht draußen im Außenbereich. Es ist mit Gasheizstrahlern beheizt – in der kalten Jahreszeit kann es trotzdem kühl sein. Bitte zieht euch und die Kinder warm an.',
       hinweis_kurz = 'Draußen · beheiztes Zelt'
 where id = 'e3cf9f14-0d40-4271-b334-da8cdf822512'
   and name = 'BBQ Zelt';

-- Kontrolle: genau eine Zeile (BBQ Zelt) mit Hinweis
select name, hinweis_kurz, left(hinweis, 60) as hinweis_anfang from logen where hinweis is not null;
