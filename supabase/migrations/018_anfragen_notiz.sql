-- Notiz pro Lena-Anfrage (Seite /anfragen). Manuell im Supabase Dashboard → SQL Editor ausführen.
-- Idempotent. Nur neue, optionale Spalten → Lena (/api/lena/anfrage) und alle bestehenden
-- Inserts laufen unverändert weiter. Geschrieben wird nur über Server Actions (supabaseAdmin
-- nach Login-Prüfung), RLS bleibt wie in Migration 008.
-- Kein Autor: alle nutzen einen gemeinsamen Login — wer genannt werden will, schreibt den Namen in den Text.

begin;

alter table kunden_anfragen add column if not exists notiz text;
alter table kunden_anfragen add column if not exists notiz_am timestamptz;

commit;

notify pgrst, 'reload schema';

-- Kontrolle: zwei neue Spalten (notiz text, notiz_am timestamp with time zone)
select column_name, data_type from information_schema.columns
 where table_name = 'kunden_anfragen' and column_name like 'notiz%' order by column_name;
