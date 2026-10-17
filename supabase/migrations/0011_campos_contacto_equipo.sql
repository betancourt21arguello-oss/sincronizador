-- =============================================================================
-- Migration 0011 — Datos de contacto y estado de onboarding del equipo
-- =============================================================================
-- QUE AGREGA
--
-- Seis campos que el scraper no podia guardar porque no estan en el DOM:
-- llegan en la RPC `partner_buzones_de_mi_gente`, que es la via autorizada
-- que el propio panel de partner ya usa para listar a su gente.
--
--   correo_institucional  correo corporativo (@empowerlinkbpo.net). NULL =
--                         el buzon todavia no se ha creado para esa persona.
--   participante_id       UUID real de la persona en el portal. Antes solo teniamos
--                         el NOMBRE, y el nombre no es clave: hay 2 personas con
--                         el mismo nombre (p.ej. dos cuentas de "Kevin Eduardo
--                         Ledezma Ortega"). Este UUID es la clave primaria real
--                         y con el se resuelven los duplicados de forma exacta.
--   head_mount            Estado de la entrega: 'entregado' / 'por_enviar'.
--                         OJO: es DISTINTO de la columna existente
--                         `tiene_headmount` (booleano, que escribe a mano el
--                         usuario). Esta es la que dice el portal.
--   que_falta             Texto legible de que le falta a la persona.
--   buzon_creado          Ya tiene buzon corporativo asignado.
--   clave_lista           Ya se le genero la clave de acceso.
--
-- NOTA SOBRE EL ALCANCE
-- La tabla interna `participante` de EmpowerLink tiene ademas `telefono` y el
-- correo de registro, pero NO se agregan aqui: el panel de partner no los
-- expone (solo el de gerencia, que es otro ambito). Este scraper se mantiene
-- dentro de los datos que la cuenta de partner ya puede ver.
--
-- IDEMPOTENTE: se puede correr mas de una vez sin efecto.
-- =============================================================================

ALTER TABLE public.equipo_empowerlink
  ADD COLUMN IF NOT EXISTS correo_institucional TEXT,
  ADD COLUMN IF NOT EXISTS participante_id     TEXT,
  ADD COLUMN IF NOT EXISTS head_mount          TEXT,
  ADD COLUMN IF NOT EXISTS que_falta           TEXT,
  ADD COLUMN IF NOT EXISTS buzon_creado        BOOLEAN,
  ADD COLUMN IF NOT EXISTS clave_lista         BOOLEAN;

COMMENT ON COLUMN public.equipo_empowerlink.correo_institucional IS
  'Correo corporativo (@empowerlinkbpo.net) que dice el portal. NULL = buzon aun no creado.';
COMMENT ON COLUMN public.equipo_empowerlink.participante_id IS
  'UUID real de la persona en el portal (clave primaria verdadera). Desambigua nombres repetidos.';
COMMENT ON COLUMN public.equipo_empowerlink.head_mount IS
  'Estado de la entrega segun el portal: entregado | por_enviar. Distinto de tiene_headmount (booleano manual).';
COMMENT ON COLUMN public.equipo_empowerlink.que_falta IS
  'Texto de que le falta a la persona, tal cual lo reporta el portal.';
COMMENT ON COLUMN public.equipo_empowerlink.buzon_creado IS
  'true cuando el portal ya le creo el buzon corporativo.';
COMMENT ON COLUMN public.equipo_empowerlink.clave_lista IS
  'true cuando el portal ya le genero la clave de acceso.';

-- Indice para localizar rapido a una persona por su id real del portal.
-- No es unico a proposito: sirve para buscar y para verificar duplicados.
CREATE INDEX IF NOT EXISTS idx_equipo_participante_id
  ON public.equipo_empowerlink (participante_id);

-- Comprobaciones sugeridas tras aplicar:
--   SELECT COUNT(*) FILTER (WHERE correo_institucional IS NOT NULL),
--          COUNT(*) FILTER (WHERE participante_id IS NOT NULL)
--     FROM public.equipo_empowerlink;
