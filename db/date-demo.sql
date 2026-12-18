-- Date pentru testarea aplicației: două conturi, locațiile și resursele din catalog.
-- Se rulează cu psql, după schema.sql și migrări, cu o parolă aleasă de voi
-- (minimum 8 caractere, cu litere și cifre):
--
--   psql -U postgres -d rrm_db -v parola=PAROLA_ALEASA -f db/date-demo.sql
--
-- Parola nu se scrie în acest fișier. Doar pentru teste, nu pentru un server real.
-- Poate fi rulat din nou: nu dublează datele și nu schimbă conturile existente.

\set ON_ERROR_STOP on
\encoding UTF8

\if :{?parola}
\else
  \warn 'Lipsește parola. Adăugați la comandă: -v parola=PAROLA_ALEASA'
  DO $$ BEGIN RAISE EXCEPTION 'Datele demo nu au fost adăugate.'; END $$;
\endif

SELECT length(:'parola') >= 8 AND :'parola' ~ '[[:alpha:]]' AND :'parola' ~ '[0-9]' AS parola_ok \gset
\if :parola_ok
\else
  \warn 'Parola trebuie să aibă minimum 8 caractere, cu litere și cifre.'
  DO $$ BEGIN RAISE EXCEPTION 'Datele demo nu au fost adăugate.'; END $$;
\endif

BEGIN;

INSERT INTO public.users (full_name, email, password_hash, role, department) VALUES
  ('Administrator Demo', 'admin.demo@usv.ro',
   public.crypt(:'parola', public.gen_salt('bf', 10)), 'ADMINISTRATOR', 'Laboratoare'),
  ('Student Demo', 'student.demo@student.usv.ro',
   public.crypt(:'parola', public.gen_salt('bf', 10)), 'RESEARCHER', 'Calculatoare')
ON CONFLICT (email) DO NOTHING;

INSERT INTO public.locations (building, room, floor) VALUES
  ('Corp C', 'C102', 1),
  ('Corp C', 'C105', 1),
  ('Corp D', 'D001', 0)
ON CONFLICT (building, room) DO NOTHING;

INSERT INTO public.resources
  (resource_id, name, description, type, location_id, responsible_admin_id,
   requires_approval, max_consecutive_hours, max_advance_days,
   min_cancel_notice_hours, attributes)
SELECT d.id::uuid, d.name, d.description, d.type, l.location_id, u.user_id,
       d.approval, d.max_hours, d.max_days, d.cancel_hours, d.attributes::jsonb
FROM (VALUES
  ('d0000000-0000-4000-8000-000000000001', 'Robot KUKA KR 6',
   'Braț robotic industrial pentru experimente de manipulare', 'ROBOT',
   'Corp C', 'C102', true, 4, 30, 1, '{"axes": 6, "model": "KR 6 R900", "payloadKg": 6}'),
  ('d0000000-0000-4000-8000-000000000002', 'Robot humanoid NAO v6',
   'Robot programabil pentru interacțiune om-robot și viziune', 'ROBOT',
   'Corp C', 'C102', true, 3, 14, 1, '{"senzori": ["camera", "microfon"]}'),
  ('d0000000-0000-4000-8000-000000000003', 'Osciloscop Keysight',
   'Osciloscop digital 4 canale', 'MEASURING_DEVICE',
   'Corp C', 'C105', true, 8, 30, 2, '{"specifications": "4 canale, 500 MHz"}'),
  ('d0000000-0000-4000-8000-000000000004', 'Laborator Robotică',
   'Sală de laborator pentru echipe', 'LAB_ROOM',
   'Corp C', 'C105', false, 6, 14, 1,
   '{"capacity": 20, "equipment": "Proiector, mese de lucru, prize extinse"}'),
  ('d0000000-0000-4000-8000-000000000005', 'Cluster GPU USV',
   'Cluster de calcul pentru antrenarea modelelor', 'COMPUTE_CLUSTER',
   'Corp D', 'D001', true, 24, 60, 4,
   '{"cpuCores": 128, "gpuCount": 8, "gpuModel": "NVIDIA A100"}')
) AS d (id, name, description, type, building, room, approval,
        max_hours, max_days, cancel_hours, attributes)
JOIN public.locations l ON l.building = d.building AND l.room = d.room
JOIN public.users u ON u.email = 'admin.demo@usv.ro'
ON CONFLICT (resource_id) DO NOTHING;

-- Programul resurselor: luni–vineri, 08:00–20:00.
INSERT INTO public.availability_windows (resource_id, day_of_week, open_time, close_time)
SELECT r.resource_id, z.day, '08:00', '20:00'
FROM public.resources r
CROSS JOIN (VALUES ('MONDAY'), ('TUESDAY'), ('WEDNESDAY'), ('THURSDAY'), ('FRIDAY')) AS z (day)
WHERE r.resource_id::text LIKE 'd0000000-0000-4000-8000-%'
ON CONFLICT (resource_id, day_of_week) DO NOTHING;

COMMIT;

\echo 'Datele demo sunt gata. Conturi: admin.demo@usv.ro și student.demo@student.usv.ro'
