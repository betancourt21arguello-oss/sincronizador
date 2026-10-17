-- Corregir equipo_empowerlink corrompido por el scraper unificado
-- Problema: suppervisot_id es NULL en todas las filas (el trigger hace NEW.supervisor::uuid
-- que falla con nombres de texto). Y supervisor tiene texto concatenado de todos los supervisores.
-- Solución: usar la FK correcta equipo_empowerlink.id = recruits.id para obtener recruiter_id.

-- 1) Corregir suppervisot_id basado en recruits (id = recruit_id, recruiter_id = supervisor uuid)
UPDATE public.equipo_empowerlink e
SET suppervisot_id = r.recruiter_id
FROM public.recruits r
WHERE e.id = r.id
  AND e.suppervisot_id IS DISTINCT FROM r.recruiter_id;

-- 2) Corregir supervisor basado en recruits + recruiters (nombre del supervisor)
UPDATE public.equipo_empowerlink e
SET supervisor = rec.full_name
FROM public.recruits r
JOIN public.recruiters rec ON rec.id = r.recruiter_id
WHERE e.id = r.id
  AND e.supervisor IS DISTINCT FROM rec.full_name;

-- 3) Verificar resultado
SELECT count(*) AS total,
       count(suppervisot_id) AS con_sup_id,
       count(*) FILTER (WHERE suppervisot_id IS NULL) AS sin_sup_id
FROM public.equipo_empowerlink;

-- 4) Muestra de filas corregidas
SELECT nombre, supervisor, suppervisot_id, estado
FROM public.equipo_empowerlink
ORDER BY nombre
LIMIT 20;
