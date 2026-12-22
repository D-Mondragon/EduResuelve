-- =====================================================================
-- EduResuelve — 01_schema.sql
-- Esquema privado "app": tablas, restricciones e índices.
-- Las tablas NO se exponen por la API: todo acceso pasa por las
-- funciones RPC de 02_functions.sql, que validan sesión y permisos.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
revoke all on schema app from public;

-- ---------------------------------------------------------------------
-- Usuarios (autenticación propia por DNI + contraseña)
-- ---------------------------------------------------------------------
create sequence if not exists app.user_code_seq;

create table if not exists app.users (
  id                   uuid primary key default gen_random_uuid(),
  code                 text not null unique
                       default ('USR-' || lpad(nextval('app.user_code_seq')::text, 4, '0')),
  dni                  text not null unique check (dni ~ '^[0-9]{8}$'),
  nombres              text not null check (length(trim(nombres)) between 1 and 80),
  apellidos            text not null check (length(trim(apellidos)) between 1 and 80),
  email                text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role                 text not null check (role in ('Estudiante', 'Docente', 'Orientador', 'Administrador')),
  status               text not null default 'Activo' check (status in ('Activo', 'Inactivo')),
  password_hash        text not null,
  must_change_password boolean not null default true,
  failed_attempts      integer not null default 0,
  locked_until         timestamptz,
  last_login_at        timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

create table if not exists app.sessions (
  token_hash   text primary key,
  user_id      uuid not null references app.users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  last_seen_at timestamptz not null default now()
);
create index if not exists sessions_user_idx on app.sessions (user_id);

-- ---------------------------------------------------------------------
-- Incidencias
-- ---------------------------------------------------------------------
create table if not exists app.incident_counters (
  year integer primary key,
  last integer not null default 0
);

create table if not exists app.incidents (
  code                 text primary key check (code ~ '^ER-[0-9]{4}-[0-9]{4,}$'),
  title                text not null check (length(trim(title)) between 1 and 160),
  description          text not null check (length(trim(description)) between 1 and 2000),
  category             text not null check (category in ('Convivencia', 'Académica', 'Infraestructura', 'Orientación', 'Administrativa')),
  priority             text not null check (priority in ('Baja', 'Media', 'Alta', 'Crítica')),
  status               text not null default 'Nuevo'
                       check (status in ('Nuevo', 'En revisión', 'Asignado', 'En atención', 'Resuelto', 'Cerrado', 'Descartado')),
  incident_date        date not null,
  location             text not null check (length(trim(location)) between 1 and 160),
  involved_people      text not null default '' check (length(involved_people) <= 200),
  observations         text not null default '' check (length(observations) <= 1000),
  reported_by          uuid not null references app.users (id),
  responsible_id       uuid references app.users (id),
  pending_reassignment boolean not null default false,
  registered_at        timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists incidents_reported_idx on app.incidents (reported_by);
create index if not exists incidents_responsible_idx on app.incidents (responsible_id);

-- Historial inmutable (RN-003 / RN-009)
create table if not exists app.follow_ups (
  id              bigserial primary key,
  incident_code   text not null references app.incidents (code),
  kind            text not null check (kind in ('Registro', 'Cambio de estado', 'Asignación', 'Reasignación', 'Edición', 'Observación', 'Evidencia')),
  previous_status text,
  new_status      text,
  observation     text not null default '',
  reason          text,
  responsible_id  uuid references app.users (id),
  user_id         uuid not null references app.users (id),
  created_at      timestamptz not null default now()
);
create index if not exists follow_ups_incident_idx on app.follow_ups (incident_code, created_at);

create table if not exists app.resolutions (
  id              bigserial primary key,
  incident_code   text not null references app.incidents (code),
  summary         text not null,
  actions_taken   text not null,
  result          text not null,
  observations    text not null default '',
  resolution_date date not null,
  registered_by   uuid not null references app.users (id),
  registered_at   timestamptz not null default now(),
  superseded      boolean not null default false
);

create table if not exists app.closures (
  id            bigserial primary key,
  incident_code text not null references app.incidents (code),
  observations  text not null default '',
  closed_by     uuid not null references app.users (id),
  closed_at     timestamptz not null default now(),
  superseded    boolean not null default false
);

-- ---------------------------------------------------------------------
-- Evidencias (el archivo se guarda en Cloudflare R2; ver el final de este archivo)
-- ---------------------------------------------------------------------
create table if not exists app.evidences (
  id                  bigserial primary key,
  incident_code       text not null references app.incidents (code),
  file_name           text not null check (length(file_name) between 1 and 200),
  mime_type           text not null check (mime_type in (
                        'application/pdf', 'image/jpeg', 'image/png',
                        'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
  size_bytes          integer not null default 0,
  original_size_bytes integer not null default 0,
  compressed          boolean not null default false,
  evidence_type       text not null check (evidence_type in ('Documento', 'Imagen', 'Captura de pantalla', 'Informe', 'Otro')),
  description         text not null check (length(trim(description)) between 1 and 500),
  status              text not null default 'Pendiente' check (status in ('Pendiente', 'Activa', 'Anulada')),
  void_reason         text,
  voided_by           uuid references app.users (id),
  voided_at           timestamptz,
  uploaded_by         uuid not null references app.users (id),
  uploaded_at         timestamptz not null default now()
);
create index if not exists evidences_incident_idx on app.evidences (incident_code);


-- ---------------------------------------------------------------------
-- Notificaciones (campanita)
-- ---------------------------------------------------------------------
create table if not exists app.notifications (
  id            bigserial primary key,
  user_id       uuid not null references app.users (id) on delete cascade,
  incident_code text references app.incidents (code),
  title         text not null,
  body          text not null default '',
  read_at       timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists notifications_user_idx on app.notifications (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- Auditoría
-- ---------------------------------------------------------------------
create table if not exists app.audit_logs (
  id          bigserial primary key,
  created_at  timestamptz not null default now(),
  user_id     uuid references app.users (id),
  user_label  text not null,
  dni         text,
  action      text not null,
  module      text not null,
  entity_id   text not null default '',
  description text not null default ''
);
create index if not exists audit_created_idx on app.audit_logs (created_at desc);

-- La auditoría y el historial no se modifican ni se borran (RN-009)
create or replace function app.forbid_mutation() returns trigger
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  raise exception 'El registro % es inmutable (RN-009).', tg_table_name
    using errcode = 'PT403';
end;
$$;

drop trigger if exists audit_logs_immutable on app.audit_logs;
create trigger audit_logs_immutable before update or delete on app.audit_logs
  for each row execute function app.forbid_mutation();

drop trigger if exists follow_ups_immutable on app.follow_ups;
create trigger follow_ups_immutable before update or delete on app.follow_ups
  for each row execute function app.forbid_mutation();

-- ---------------------------------------------------------------------
-- Actas de resolución (RN-011)
-- Copia fija de todo lo documentado al resolver (Provisional) y al cerrar
-- (Definitiva). El contenido y su huella SHA-256 no se pueden modificar;
-- solo se permite marcar un acta como "Reemplazada" (reapertura o nueva versión).
-- ---------------------------------------------------------------------
create table if not exists app.actas (
  number            text primary key check (number ~ '^ACT-[0-9]{4}-[0-9]{4,}-[0-9]{2}$'),
  incident_code     text not null references app.incidents (code),
  seq               integer not null check (seq > 0),
  kind              text not null check (kind in ('Provisional', 'Definitiva')),
  status            text not null default 'Vigente' check (status in ('Vigente', 'Reemplazada')),
  content           jsonb not null,
  content_hash      text not null,
  verification_code text not null unique,
  issued_by         uuid not null references app.users (id),
  issued_at         timestamptz not null default now(),
  replaced_at       timestamptz,
  replaced_reason   text,
  unique (incident_code, seq)
);
create index if not exists actas_incident_idx on app.actas (incident_code, seq);

create or replace function app.actas_guard() returns trigger
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if tg_op = 'DELETE'
     or old.status <> 'Vigente' or new.status <> 'Reemplazada'
     or (new.number, new.incident_code, new.seq, new.kind, new.content, new.content_hash,
         new.verification_code, new.issued_by, new.issued_at)
        is distinct from
        (old.number, old.incident_code, old.seq, old.kind, old.content, old.content_hash,
         old.verification_code, old.issued_by, old.issued_at) then
    raise exception 'El acta % es inmutable (RN-011). Solo puede marcarse como reemplazada.', old.number
      using errcode = 'PT403';
  end if;
  return new;
end;
$$;

drop trigger if exists actas_immutable on app.actas;
create trigger actas_immutable before update or delete on app.actas
  for each row execute function app.actas_guard();

-- ---------------------------------------------------------------------
-- Encuesta de satisfacción (RN-012)
-- La responde quien registró la incidencia tras su cierre; una por cierre.
-- Las respuestas no se modifican ni se borran.
-- ---------------------------------------------------------------------
create table if not exists app.surveys (
  id            bigserial primary key,
  incident_code text not null references app.incidents (code),
  closure_id    bigint not null unique references app.closures (id),
  user_id       uuid not null references app.users (id),
  rating        smallint not null check (rating between 1 and 5),
  resolved      text not null check (resolved in ('Sí', 'Parcialmente', 'No')),
  speed_rating  smallint not null check (speed_rating between 1 and 5),
  comment       text not null default '' check (length(comment) <= 500),
  created_at    timestamptz not null default now()
);
create index if not exists surveys_incident_idx on app.surveys (incident_code);

drop trigger if exists surveys_immutable on app.surveys;
create trigger surveys_immutable before update or delete on app.surveys
  for each row execute function app.forbid_mutation();

-- ---------------------------------------------------------------------
-- Tiempos de respuesta (RNF-001: responder en menos de 3 s)
-- Medidos en el navegador: lo que realmente espera la persona.
-- Anónimos (solo rol y tipo de dispositivo); se conservan 90 días.
-- ---------------------------------------------------------------------
create table if not exists app.perf_samples (
  id          bigserial primary key,
  fn          text not null check (fn ~ '^[a-z_]{2,40}$'),
  duration_ms integer not null check (duration_ms between 0 and 600000),
  ok          boolean not null,
  role        text not null,
  device      text not null check (device in ('Escritorio', 'Móvil')),
  created_at  timestamptz not null default now()
);
create index if not exists perf_samples_created_idx on app.perf_samples (created_at);

-- ---------------------------------------------------------------------
-- Registro formal y convivencia escolar
-- D.S. 021-2026-MINEDU (anexo, 8.2 "Registro formal del incidente"; 9.1 reunión con la familia),
-- R.M. 383-2025-MINEDU (protocolos de violencia, SíseVe) y Ley 29719 (Libro de Registro de Incidencias).
-- Todos los campos son opcionales: las incidencias anteriores siguen siendo válidas.
-- ---------------------------------------------------------------------
alter table app.incidents add column if not exists regime text not null default 'Ninguno';
alter table app.incidents add column if not exists incident_time time;
alter table app.incidents add column if not exists immediate_actions text not null default '';
alter table app.incidents add column if not exists formal_registered_by uuid references app.users (id);
alter table app.incidents add column if not exists formal_registered_at timestamptz;
alter table app.incidents add column if not exists severity text;
alter table app.incidents add column if not exists director_notified_at timestamptz;
alter table app.incidents add column if not exists director_ack_by uuid references app.users (id);
alter table app.incidents add column if not exists director_ack_at timestamptz;
alter table app.incidents add column if not exists violence_type text;
alter table app.incidents add column if not exists violence_modality text;
alter table app.incidents add column if not exists siseve_code text;
alter table app.incidents add column if not exists book_folio text;

alter table app.incidents drop constraint if exists incidents_regime_check;
alter table app.incidents add constraint incidents_regime_check
  check (regime in ('Ninguno', 'Disciplina', 'Violencia', 'Disciplina y violencia'));
alter table app.incidents drop constraint if exists incidents_immediate_actions_check;
alter table app.incidents add constraint incidents_immediate_actions_check check (length(immediate_actions) <= 1000);
alter table app.incidents drop constraint if exists incidents_severity_check;
alter table app.incidents add constraint incidents_severity_check
  check (severity is null or severity in ('Leve', 'Grave', 'Muy grave'));
alter table app.incidents drop constraint if exists incidents_violence_type_check;
alter table app.incidents add constraint incidents_violence_type_check
  check (violence_type is null or violence_type in ('Física', 'Psicológica', 'Sexual'));
alter table app.incidents drop constraint if exists incidents_violence_modality_check;
alter table app.incidents add constraint incidents_violence_modality_check
  check (violence_modality is null or violence_modality in ('Entre estudiantes', 'Del personal de la IE hacia estudiantes'));
alter table app.incidents drop constraint if exists incidents_siseve_code_check;
alter table app.incidents add constraint incidents_siseve_code_check
  check (siseve_code is null or length(siseve_code) between 1 and 40);
alter table app.incidents drop constraint if exists incidents_book_folio_check;
alter table app.incidents add constraint incidents_book_folio_check
  check (book_folio is null or length(book_folio) between 1 and 40);

-- Nuevos tipos de movimiento en el historial
alter table app.follow_ups drop constraint if exists follow_ups_kind_check;
alter table app.follow_ups add constraint follow_ups_kind_check
  check (kind in ('Registro', 'Cambio de estado', 'Asignación', 'Reasignación', 'Edición', 'Observación', 'Evidencia',
                  'Registro formal', 'Convivencia'));

-- Estudiantes y testigos (lenguaje neutral: nunca "agresor" ni "víctima")
create table if not exists app.case_participants (
  id               bigserial primary key,
  incident_code    text not null references app.incidents (code),
  role             text not null check (role in ('Estudiante afectado', 'Estudiante involucrado', 'Testigo')),
  full_name        text not null check (length(trim(full_name)) between 3 and 120),
  dni              text check (dni is null or dni ~ '^[0-9]{8}$'),
  grade_section    text not null default '' check (length(grade_section) <= 40),
  -- Versión de los hechos (8.2): se consigna antes de decidir cualquier medida
  statement        text not null default '' check (length(statement) <= 2000),
  statement_status text not null default 'Pendiente' check (statement_status in ('Pendiente', 'Registrada', 'Se abstuvo')),
  statement_by     text check (statement_by is null or statement_by in ('Estudiante', 'Padre, madre o apoderado')),
  statement_at     timestamptz,
  created_by       uuid not null references app.users (id),
  created_at       timestamptz not null default now()
);
create index if not exists case_participants_incident_idx on app.case_participants (incident_code);

-- Medidas: las leves las decide el docente u Orientación; las graves y muy graves, Dirección (D.S. 021-2026, IX)
create table if not exists app.case_measures (
  id             bigserial primary key,
  incident_code  text not null references app.incidents (code),
  participant_id bigint not null references app.case_participants (id) on delete cascade,
  kind           text not null check (kind in ('Formativa', 'Correctiva', 'Disciplinaria')),
  description    text not null check (length(trim(description)) between 1 and 1000),
  is_separation  boolean not null default false,
  decided_by     uuid not null references app.users (id),
  decided_at     timestamptz not null default now()
);
create index if not exists case_measures_incident_idx on app.case_measures (incident_code);

-- Reunión con la familia: acuerdos y compromisos verificables (9.1; R.M. 383-2025)
create table if not exists app.case_meetings (
  id               bigserial primary key,
  incident_code    text not null references app.incidents (code),
  meeting_date     date not null,
  attendees        text not null check (length(trim(attendees)) between 1 and 300),
  agreements       text not null check (length(trim(agreements)) between 1 and 2000),
  signature_status text not null default 'Pendiente de firma'
                   check (signature_status in ('Firmada', 'Se negó a firmar', 'Pendiente de firma')),
  notes            text not null default '' check (length(notes) <= 1000),
  created_by       uuid not null references app.users (id),
  created_at       timestamptz not null default now()
);
create index if not exists case_meetings_incident_idx on app.case_meetings (incident_code);

-- Derivaciones a otras instituciones (R.M. 383-2025)
create table if not exists app.case_referrals (
  id            bigserial primary key,
  incident_code text not null references app.incidents (code),
  entity        text not null check (entity in ('DEMUNA', 'UPE', 'PNP', 'Fiscalía', 'UGEL', 'Centro de salud', 'Otra')),
  office_number text not null check (length(trim(office_number)) between 1 and 60),
  referral_date date not null,
  notes         text not null default '' check (length(notes) <= 500),
  created_by    uuid not null references app.users (id),
  created_at    timestamptz not null default now()
);
create index if not exists case_referrals_incident_idx on app.case_referrals (incident_code);

alter table app.case_participants enable row level security;
alter table app.case_measures enable row level security;
alter table app.case_meetings enable row level security;
alter table app.case_referrals enable row level security;

-- Defensa en profundidad: RLS activo y sin políticas en todas las tablas.
alter table app.users enable row level security;
alter table app.sessions enable row level security;
alter table app.incident_counters enable row level security;
alter table app.incidents enable row level security;
alter table app.follow_ups enable row level security;
alter table app.resolutions enable row level security;
alter table app.closures enable row level security;
alter table app.evidences enable row level security;
alter table app.notifications enable row level security;
alter table app.audit_logs enable row level security;
alter table app.actas enable row level security;
alter table app.surveys enable row level security;
alter table app.perf_samples enable row level security;

-- Índices para las claves foráneas (asesor de rendimiento de Supabase): agilizan las búsquedas
-- por incidencia o por usuario y la verificación de integridad referencial.
create index if not exists actas_issued_by_fk_idx on app.actas (issued_by);
create index if not exists audit_logs_user_id_fk_idx on app.audit_logs (user_id);
create index if not exists case_measures_decided_by_fk_idx on app.case_measures (decided_by);
create index if not exists case_measures_participant_id_fk_idx on app.case_measures (participant_id);
create index if not exists case_meetings_created_by_fk_idx on app.case_meetings (created_by);
create index if not exists case_participants_created_by_fk_idx on app.case_participants (created_by);
create index if not exists case_referrals_created_by_fk_idx on app.case_referrals (created_by);
create index if not exists closures_closed_by_fk_idx on app.closures (closed_by);
create index if not exists closures_incident_code_fk_idx on app.closures (incident_code);
create index if not exists evidences_uploaded_by_fk_idx on app.evidences (uploaded_by);
create index if not exists evidences_voided_by_fk_idx on app.evidences (voided_by);
create index if not exists follow_ups_responsible_id_fk_idx on app.follow_ups (responsible_id);
create index if not exists follow_ups_user_id_fk_idx on app.follow_ups (user_id);
create index if not exists incidents_director_ack_by_fk_idx on app.incidents (director_ack_by);
create index if not exists incidents_formal_registered_by_fk_idx on app.incidents (formal_registered_by);
create index if not exists notifications_incident_code_fk_idx on app.notifications (incident_code);
create index if not exists resolutions_incident_code_fk_idx on app.resolutions (incident_code);
create index if not exists resolutions_registered_by_fk_idx on app.resolutions (registered_by);
create index if not exists surveys_user_id_fk_idx on app.surveys (user_id);

-- =====================================================================
-- Multi-colegio (SaaS) y licencias
-- Cada colegio (institución) ve solo sus datos. Las tablas raíz llevan
-- institution_id; las demás lo heredan a través de la incidencia.
-- Instalaciones existentes: sus datos pasan al colegio con prefijo "ER",
-- así los códigos (ER-2026-0001) y las actas emitidas siguen siendo válidos.
-- =====================================================================
create table if not exists app.institutions (
  id             uuid primary key default gen_random_uuid(),
  prefix         text not null unique check (prefix ~ '^[A-Z]{2,6}$'),
  name           text not null check (length(trim(name)) between 3 and 160),
  sector         text not null default 'Privada' check (sector in ('Pública', 'Privada')),
  codigo_modular text check (codigo_modular is null or codigo_modular ~ '^[0-9]{7}$'),
  ruc            text check (ruc is null or ruc ~ '^[0-9]{11}$'),
  ugel           text not null default '' check (length(ugel) <= 120),
  region         text not null default '' check (length(region) <= 60),
  address        text not null default '' check (length(address) <= 200),
  director_name  text not null default '' check (length(director_name) <= 120),
  -- Escudo institucional (data URL PNG/JPEG). Nunca la mascota: va en documentos oficiales.
  logo           text check (logo is null or (logo ~ '^data:image/(png|jpeg);base64,' and length(logo) <= 150000)),
  status         text not null default 'Activa' check (status in ('Activa', 'Suspendida')),
  status_reason  text not null default '' check (length(status_reason) <= 300),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Historial de periodos de licencia. La vigente es la de fecha de fin más reciente.
create table if not exists app.licenses (
  id             bigserial primary key,
  institution_id uuid not null references app.institutions (id) on delete cascade,
  plan           text not null check (plan in ('Piloto', 'Básico', 'Institucional', 'Red')),
  max_users      integer check (max_users is null or max_users > 0),
  starts_on      date not null,
  ends_on        date not null,
  amount         numeric(10, 2) not null default 0 check (amount >= 0),
  payment_ref    text not null default '' check (length(payment_ref) <= 120),
  notes          text not null default '' check (length(notes) <= 500),
  created_by     uuid references app.users (id),
  created_at     timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index if not exists licenses_institution_idx on app.licenses (institution_id, ends_on desc);
create index if not exists licenses_created_by_fk_idx on app.licenses (created_by);

alter table app.institutions enable row level security;
alter table app.licenses enable row level security;

-- Columnas de colegio en las tablas raíz
alter table app.users add column if not exists institution_id uuid references app.institutions (id);
alter table app.incidents add column if not exists institution_id uuid references app.institutions (id);
alter table app.audit_logs add column if not exists institution_id uuid references app.institutions (id);
alter table app.perf_samples add column if not exists institution_id uuid references app.institutions (id);
alter table app.incident_counters add column if not exists institution_id uuid references app.institutions (id) on delete cascade;

-- Rol de la plataforma (dueño del servicio): no pertenece a ningún colegio
alter table app.users drop constraint if exists users_role_check;
alter table app.users add constraint users_role_check
  check (role in ('Estudiante', 'Docente', 'Orientador', 'Administrador', 'Plataforma'));

-- Datos existentes → colegio "ER" (solo si hay datos sin colegio)
do $$
declare
  v_er constant uuid := '00000000-0000-4000-b000-000000000001';
begin
  if exists (select 1 from app.users where institution_id is null and role <> 'Plataforma')
     or exists (select 1 from app.incidents where institution_id is null)
     or exists (select 1 from app.incident_counters where institution_id is null) then
    insert into app.institutions (id, prefix, name)
    values (v_er, 'ER', 'Institución Educativa')
    on conflict (id) do nothing;
    insert into app.licenses (institution_id, plan, starts_on, ends_on, notes)
    select v_er, 'Piloto', current_date, (date_trunc('year', current_date) + interval '2 years - 1 day')::date,
           'Licencia inicial creada al migrar a multi-colegio.'
    where not exists (select 1 from app.licenses where institution_id = v_er);

    update app.users set institution_id = v_er where institution_id is null and role <> 'Plataforma';
    update app.incidents set institution_id = v_er where institution_id is null;
    update app.incident_counters set institution_id = v_er where institution_id is null;
    -- La auditoría es inmutable (RN-009). Única excepción, controlada: completar la columna
    -- nueva institution_id de los registros anteriores; su contenido no cambia.
    alter table app.audit_logs disable trigger audit_logs_immutable;
    update app.audit_logs a set institution_id = v_er
    where a.institution_id is null
      and (a.user_id is null or exists (select 1 from app.users u where u.id = a.user_id and u.institution_id = v_er));
    alter table app.audit_logs enable trigger audit_logs_immutable;
    insert into app.audit_logs (user_label, action, module, entity_id, description, institution_id)
    values ('Sistema', 'Migración a multi-colegio', 'Plataforma', 'ER',
            'Los datos existentes se asignaron al colegio ER. Se completó el colegio en la auditoría anterior, sin modificar su contenido.',
            v_er);
    update app.perf_samples set institution_id = v_er where institution_id is null;
  end if;
end;
$$;

alter table app.incidents alter column institution_id set not null;
alter table app.users drop constraint if exists users_institution_check;
alter table app.users add constraint users_institution_check
  check ((role = 'Plataforma') = (institution_id is null));

-- El DNI es único dentro de cada colegio (una persona puede trabajar en dos colegios)
alter table app.users drop constraint if exists users_dni_key;
create unique index if not exists users_institution_dni_key on app.users (institution_id, dni)
  where institution_id is not null;
create unique index if not exists users_platform_dni_key on app.users (dni) where institution_id is null;

-- Correlativo de incidencias por colegio y año
do $$
begin
  if exists (select 1 from pg_constraint
             where conrelid = 'app.incident_counters'::regclass and contype = 'p'
               and array_length(conkey, 1) = 1) then
    alter table app.incident_counters drop constraint incident_counters_pkey;
  end if;
  if not exists (select 1 from pg_constraint
                 where conrelid = 'app.incident_counters'::regclass and contype = 'p') then
    alter table app.incident_counters alter column institution_id set not null;
    alter table app.incident_counters add primary key (institution_id, year);
  end if;
end;
$$;

-- Códigos con el prefijo del colegio: <PREFIJO>-AAAA-NNNN y ACT-[<PREFIJO>-]AAAA-NNNN-SS
alter table app.incidents drop constraint if exists incidents_code_check;
alter table app.incidents add constraint incidents_code_check check (code ~ '^[A-Z]{2,6}-[0-9]{4}-[0-9]{4,}$');
alter table app.actas drop constraint if exists actas_number_check;
alter table app.actas add constraint actas_number_check
  check (number ~ '^ACT-([A-Z]{2,6}-)?[0-9]{4}-[0-9]{4,}-[0-9]{2}$');

create index if not exists users_institution_idx on app.users (institution_id);
create index if not exists incidents_institution_idx on app.incidents (institution_id, updated_at desc);
create index if not exists audit_logs_institution_idx on app.audit_logs (institution_id, created_at desc);
create index if not exists perf_samples_institution_idx on app.perf_samples (institution_id, created_at);

-- Defensa en profundidad: la incidencia es del colegio de quien la reporta, y su
-- responsable debe ser del mismo colegio (aunque una función olvide validarlo).
create or replace function app.incident_institution_guard() returns trigger
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_reporter uuid;
begin
  select institution_id into v_reporter from app.users where id = new.reported_by;
  if tg_op = 'INSERT' and new.institution_id is null then
    new.institution_id := v_reporter;
  end if;
  if new.institution_id is distinct from v_reporter then
    raise exception 'La incidencia debe pertenecer al colegio de quien la reporta.' using errcode = 'PT403';
  end if;
  if new.responsible_id is not null and not exists (
       select 1 from app.users where id = new.responsible_id and institution_id = new.institution_id) then
    raise exception 'El responsable debe pertenecer al mismo colegio.' using errcode = 'PT403';
  end if;
  return new;
end;
$$;

drop trigger if exists incidents_institution_guard on app.incidents;
create trigger incidents_institution_guard before insert or update of institution_id, reported_by, responsible_id
  on app.incidents for each row execute function app.incident_institution_guard();

-- La auditoría toma el colegio de quien realiza la acción
create or replace function app.audit_institution_fill() returns trigger
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if new.institution_id is null and new.user_id is not null then
    select institution_id into new.institution_id from app.users where id = new.user_id;
  end if;
  return new;
end;
$$;

drop trigger if exists audit_logs_institution_fill on app.audit_logs;
create trigger audit_logs_institution_fill before insert on app.audit_logs
  for each row execute function app.audit_institution_fill();

-- =====================================================================
-- Usuarios: correo opcional para estudiantes, grado y sección, y
-- carga masiva desde CSV con historial (para no repetir cargas)
-- =====================================================================
alter table app.users alter column email drop not null;
alter table app.users drop constraint if exists users_email_required_check;
alter table app.users add constraint users_email_required_check
  check (email is not null or role = 'Estudiante');

alter table app.users add column if not exists grade_section text;
alter table app.users drop constraint if exists users_grade_section_check;
alter table app.users add constraint users_grade_section_check
  check (grade_section is null or (role = 'Estudiante' and length(trim(grade_section)) between 1 and 20));

create table if not exists app.user_imports (
  id             uuid primary key default gen_random_uuid(),
  institution_id uuid not null references app.institutions (id) on delete cascade,
  file_name      text not null default '' check (length(file_name) <= 200),
  -- Huella SHA-256 del archivo: avisa si se vuelve a subir el mismo
  file_hash      text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  total_rows     integer not null default 0,
  created_count  integer not null default 0,
  updated_count  integer not null default 0,
  skipped_count  integer not null default 0,
  error_count    integer not null default 0,
  created_by     uuid not null references app.users (id),
  created_at     timestamptz not null default now(),
  finished_at    timestamptz
);
create index if not exists user_imports_institution_idx on app.user_imports (institution_id, created_at desc);
create index if not exists user_imports_hash_idx on app.user_imports (institution_id, file_hash);
alter table app.user_imports enable row level security;

-- =====================================================================
-- Evidencias en Cloudflare R2 (bucket privado). La base de datos guarda solo los datos
-- del archivo, su ruta en el bucket y su huella SHA-256; el archivo lo guarda y entrega el Worker
-- (frontend/worker) después de que estas funciones autorizan la sesión.
-- =====================================================================
alter table app.evidences add column if not exists storage_key text;
alter table app.evidences add column if not exists sha256 text;
alter table app.evidences drop constraint if exists evidences_sha256_check;
alter table app.evidences add constraint evidences_sha256_check check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$');
create unique index if not exists evidences_storage_key_idx on app.evidences (storage_key);

-- El almacenamiento en partes base64 dentro de la base de datos queda retirado
drop table if exists app.evidence_chunks;

-- Claves de los servicios internos (el Worker de evidencias). Solo se guarda la huella SHA-256:
-- la clave real vive como secreto del Worker (wrangler secret put STORAGE_SECRET).
create table if not exists app.service_secrets (
  name        text primary key check (name in ('storage')),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now()
);
alter table app.service_secrets enable row level security;
