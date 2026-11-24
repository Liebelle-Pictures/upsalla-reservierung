-- Mehrere Gruppen pro Slot in der Loge „Gruppen“ — siehe docs/module/online-buchung.md, Abschnitt 12.
-- Manuell im Supabase Dashboard → SQL Editor ausführen. Idempotent (mehrfach ausführbar).
--
-- max_gruppen gilt NUR für Logen mit kapazitaet_flexibel = true (BBQ Zelt, Gruppen):
--   1     = eine Gruppe pro Slot (wie bisher)
--   n     = höchstens n Gruppen pro Slot
--   null  = beliebig viele Gruppen pro Slot
-- Feste Themenlogen behalten ihre Tisch-Regel (2 Tische, ab 10 Kindern exklusiv); dort wird die
-- Spalte nicht ausgewertet.
-- Der aktuelle Code auf main liest die Spalte nicht → Migration kann vor dem Deploy laufen.
-- reserviere_online (Online-Widget) bleibt unverändert: flexible Logen online weiterhin 1 Gruppe;
-- die Loge Gruppen ist ohnehin nicht online buchbar.

alter table logen add column if not exists max_gruppen integer default 1;

alter table logen drop constraint if exists logen_max_gruppen_positiv;
alter table logen add constraint logen_max_gruppen_positiv check (max_gruppen is null or max_gruppen >= 1);

-- Loge „Gruppen“: beliebig viele Gruppen pro Slot
update logen
   set max_gruppen = null
 where id = '809a5d75-ae6e-4a99-a433-197324c6d601'
   and name = 'Gruppen';

-- Kontrolle: Gruppen = null (unbegrenzt), BBQ Zelt = 1
select name, kapazitaet_flexibel, max_gruppen from logen where kapazitaet_flexibel order by name;
