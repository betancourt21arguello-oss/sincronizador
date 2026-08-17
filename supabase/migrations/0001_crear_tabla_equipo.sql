-- Migración: Crear tabla equipo_empowerlink
-- Tabla para almacenar la información del equipo de EmpowerLink
-- sincronizada desde el dashboard del partner.

create table if not exists public.equipo_empowerlink (
  nombre          text primary key,
  horas_aprobadas text,
  no_aprobadas    text,
  supervisor      text,
  flag            text,
  updated_at      timestamptz not null default now()
);

-- Índice opcional para búsquedas por supervisor
create index if not exists idx_equipo_empowerlink_supervisor
  on public.equipo_empowerlink (supervisor);

-- Comentarios de ayuda
comment on table public.equipo_empowerlink is
  'Equipo sincronizado desde el dashboard de EmpowerLink (scraper automatizado).';
comment on column public.equipo_empowerlink.nombre is
  'Nombre del miembro del equipo (clave primaria).';
comment on column public.equipo_empowerlink.flag is
  'Texto de lo que le falta al miembro. Vacío si está al día.';