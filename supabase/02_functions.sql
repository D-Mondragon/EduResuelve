-- =====================================================================
-- EduResuelve — 02_functions.sql
-- Lógica de negocio (RN-001 … RN-010), autenticación y permisos.
-- Funciones internas en el esquema "app" (no expuesto).
-- Funciones públicas (RPC) en "public": son lo único que ve la API.
--
-- Códigos de error:
--   PT401 → sesión inválida o expirada (HTTP 401)
--   PT403 → acción no permitida para el rol (HTTP 403)
--   PT404 → registro no encontrado (HTTP 404)
--   P0001 → validación de negocio (HTTP 400)
-- =====================================================================

-- ---------------------------------------------------------------------
-- Utilidades internas
-- ---------------------------------------------------------------------
create or replace function app.hash_token(p_token text) returns text
language sql immutable set search_path = app, extensions, pg_temp as $$
  select encode(extensions.digest(p_token, 'sha256'), 'hex');
$$;

create or replace function app.full_name(u app.users) returns text
language sql immutable set search_path = app, extensions, pg_temp as $$
  select u.nombres || ' ' || u.apellidos;
$$;

create or replace function app.fail(p_message text) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  raise exception '%', p_message using errcode = 'P0001';
end;
$$;

create or replace function app.forbidden(p_message text default 'No tienes permiso para realizar esta acción.')
returns void language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  raise exception '%', p_message using errcode = 'PT403';
end;
$$;

create or replace function app.not_found(p_message text default 'Registro no encontrado.')
returns void language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  raise exception '%', p_message using errcode = 'PT404';
end;
$$;

create or replace function app.validate_password(p_password text) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if p_password is null or length(p_password) < 8
     or p_password !~ '[A-Za-z]' or p_password !~ '[0-9]' then
    perform app.fail('La contraseña debe tener al menos 8 caracteres e incluir letras y números.');
  end if;
end;
$$;

create or replace function app.log(
  p_user app.users, p_action text, p_module text, p_entity text, p_description text
) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  insert into app.audit_logs (user_id, user_label, dni, action, module, entity_id, description)
  values (
    p_user.id,
    coalesce(app.full_name(p_user), 'Sistema'),
    p_user.dni,
    p_action, p_module, coalesce(p_entity, ''), coalesce(p_description, '')
  );
end;
$$;

create or replace function app.notify(
  p_user_id uuid, p_incident text, p_title text, p_body text, p_except uuid default null
) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if p_user_id is null or p_user_id is not distinct from p_except then
    return;
  end if;
  insert into app.notifications (user_id, incident_code, title, body)
  values (p_user_id, p_incident, p_title, p_body);
end;
$$;

-- Notifica a todos los gestores activos (Orientador / Administrador)
create or replace function app.notify_managers(
  p_incident text, p_title text, p_body text, p_except uuid default null
) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  r record;
begin
  for r in
    select id from app.users
    where status = 'Activo' and role in ('Orientador', 'Administrador')
      and institution_id = (select institution_id from app.incidents where code = p_incident)
  loop
    perform app.notify(r.id, p_incident, p_title, p_body, p_except);
  end loop;
end;
$$;

-- Minutos sin actividad tras los que la sesión se cierra (computadoras compartidas).
-- El navegador cierra a los 30 min; el servidor da 5 min de margen por si el aviso no llegó.
create or replace function app.session_idle_minutes() returns integer
language sql immutable set search_path = pg_catalog as $$ select 35 $$;

-- Nombre visible del rol de una persona en el caso. El valor guardado sigue siendo
-- 'Estudiante involucrado', pero se muestra "Estudiante señalado" (presunción de inocencia).
create or replace function app.participant_role_label(p_role text) returns text
language sql immutable set search_path = pg_catalog as $$
  select case p_role when 'Estudiante involucrado' then 'Estudiante señalado' else p_role end
$$;

-- Valida el token y devuelve el usuario de la sesión (RN-010).
-- p_touch = false para llamadas automáticas (campana, mediciones): no cuentan como actividad.
drop function if exists app.session_user(text);
create or replace function app.session_user(p_token text, p_touch boolean default true) returns app.users
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users;
  v_session app.sessions;
begin
  if p_token is null or length(p_token) < 32 then
    raise exception 'Tu sesión no es válida. Inicia sesión nuevamente.' using errcode = 'PT401';
  end if;

  select * into v_session from app.sessions
  where token_hash = app.hash_token(p_token) and expires_at > now();
  if not found then
    raise exception 'Tu sesión expiró. Inicia sesión nuevamente.' using errcode = 'PT401';
  end if;

  if v_session.last_seen_at < now() - make_interval(mins => app.session_idle_minutes()) then
    raise exception 'Tu sesión se cerró por inactividad. Inicia sesión nuevamente.' using errcode = 'PT401';
  end if;

  select * into v_user from app.users where id = v_session.user_id;
  if v_user.status <> 'Activo' then
    delete from app.sessions where user_id = v_user.id;
    raise exception 'Tu cuenta está inactiva. Contacta al administrador.' using errcode = 'PT401';
  end if;

  -- Colegio suspendido por la plataforma: sin acceso (los datos se conservan)
  if exists (select 1 from app.institutions where id = v_user.institution_id and status = 'Suspendida') then
    delete from app.sessions where user_id = v_user.id;
    raise exception 'El acceso de tu colegio está suspendido. Comunícate con EduResuelve.' using errcode = 'PT401';
  end if;

  if p_touch then
    update app.sessions set last_seen_at = now() where token_hash = v_session.token_hash;
  end if;
  return v_user;
end;
$$;

create or replace function app.is_manager(u app.users) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select u.role in ('Orientador', 'Administrador');
$$;

create or replace function app.can_view(u app.users, i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select case
    when u.institution_id is null or i.institution_id is distinct from u.institution_id then false
    when u.role in ('Orientador', 'Administrador') then true
    when u.role = 'Docente' then i.reported_by = u.id or i.responsible_id = u.id
    else i.reported_by = u.id
  end;
$$;

-- Acciones permitidas para el usuario sobre la incidencia (matriz de permisos)
create or replace function app.allowed_actions(u app.users, i app.incidents) returns text[]
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  v text[] := '{}';
  v_manager boolean := app.is_manager(u);
  v_admin boolean := u.role = 'Administrador';
  v_is_responsible boolean := i.responsible_id = u.id;
begin
  if not app.can_view(u, i) then
    return v;
  end if;
  -- Licencia vencida (tras la gracia): solo consulta, sin acciones de registro
  if not coalesce((app.license_status(u.institution_id) ->> 'writable')::boolean, false) then
    return v;
  end if;

  if i.status in ('Nuevo', 'En revisión') and (v_manager or i.reported_by = u.id) then
    v := v || 'edit'::text;
  end if;
  if i.status = 'Nuevo' and v_manager then
    v := v || 'review'::text;
  end if;
  if i.status = 'En revisión' and v_manager then
    v := v || array['assign', 'discard'];
  end if;
  if i.status = 'Asignado' and (v_is_responsible or v_admin) then
    v := v || 'start'::text;
  end if;
  if i.status = 'En atención' and (v_is_responsible or v_admin) then
    v := v || 'resolve'::text;
  end if;
  if i.status in ('Asignado', 'En atención') and i.pending_reassignment and v_manager then
    v := v || 'reassign'::text;
  end if;
  if i.status = 'Resuelto' and v_manager then
    v := v || 'close'::text;
  end if;
  if i.status = 'Cerrado' and v_admin then
    v := v || 'reopen'::text;
  end if;
  if i.status not in ('Cerrado', 'Descartado') then
    v := v || array['observe', 'evidence'];
  end if;
  if app.survey_state(u, i) = 'Pendiente' then
    v := v || 'survey'::text;
  end if;
  -- Registro formal y convivencia (D.S. 021-2026-MINEDU): solo personal, con la incidencia abierta
  if app.can_manage_case(u, i) then
    v := v || 'formal'::text;
    if i.formal_registered_at is not null then
      v := v || 'case'::text;
    end if;
  end if;
  if v_admin and app.director_pending(i) then
    v := v || 'acknowledge'::text;
  end if;
  return v;
end;
$$;

create or replace function app.user_json(u app.users) returns jsonb
language sql immutable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'id', u.id,
    'code', u.code,
    'dni', u.dni,
    'nombres', u.nombres,
    'apellidos', u.apellidos,
    'fullName', u.nombres || ' ' || u.apellidos,
    'email', u.email,
    'role', u.role,
    'gradeSection', u.grade_section,
    'status', u.status,
    'mustChangePassword', u.must_change_password,
    'lastLoginAt', u.last_login_at,
    'createdAt', u.created_at
  );
$$;

create or replace function app.user_ref(p_id uuid) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select case when u.id is null then null else jsonb_build_object(
    'id', u.id, 'fullName', u.nombres || ' ' || u.apellidos,
    'role', u.role, 'email', u.email, 'status', u.status
  ) end
  from (select 1) d left join app.users u on u.id = p_id;
$$;

create or replace function app.incident_summary_json(i app.incidents) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'code', i.code,
    'title', i.title,
    'category', i.category,
    'priority', i.priority,
    'status', i.status,
    'incidentDate', i.incident_date,
    'location', i.location,
    'registeredAt', i.registered_at,
    'updatedAt', i.updated_at,
    'pendingReassignment', i.pending_reassignment,
    'reporter', app.user_ref(i.reported_by),
    'responsible', app.user_ref(i.responsible_id)
  );
$$;

create or replace function app.get_incident_for(u app.users, p_code text) returns app.incidents
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v app.incidents;
begin
  select * into v from app.incidents where code = upper(trim(p_code)) for update;
  if not found or not app.can_view(u, v) then
    perform app.not_found('No encontramos la incidencia solicitada o no tienes acceso a ella.');
  end if;
  return v;
end;
$$;

create or replace function app.require_action(u app.users, i app.incidents, p_action text, p_message text)
returns void language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if not (p_action = any (app.allowed_actions(u, i))) then
    perform app.forbidden(p_message);
  end if;
end;
$$;

create or replace function app.add_follow_up(
  p_code text, p_kind text, p_prev text, p_new text, p_observation text,
  p_reason text, p_responsible uuid, p_user uuid
) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  insert into app.follow_ups (incident_code, kind, previous_status, new_status, observation, reason, responsible_id, user_id)
  values (p_code, p_kind, p_prev, p_new, coalesce(p_observation, ''), nullif(trim(coalesce(p_reason, '')), ''), p_responsible, p_user);
end;
$$;

create or replace function app.text_field(p_data jsonb, p_key text) returns text
language sql immutable set search_path = app, extensions, pg_temp as $$
  select trim(coalesce(p_data ->> p_key, ''));
$$;

-- =====================================================================
-- Multi-colegio y licencias: utilidades internas
-- =====================================================================

-- Datos públicos del colegio (cabecera de la app)
create or replace function app.institution_json(s app.institutions) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select case when s.id is null then null else jsonb_build_object(
    'id', s.id, 'prefix', s.prefix, 'name', s.name, 'sector', s.sector) end;
$$;

-- Datos completos (Ajustes y Plataforma)
create or replace function app.institution_full_json(s app.institutions) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select app.institution_json(s) || jsonb_build_object(
    'codigoModular', s.codigo_modular, 'ruc', s.ruc, 'ugel', s.ugel, 'region', s.region,
    'address', s.address, 'directorName', s.director_name, 'logo', s.logo,
    'status', s.status, 'statusReason', s.status_reason, 'createdAt', s.created_at, 'updatedAt', s.updated_at);
$$;

-- Encabezado del colegio que se copia dentro del acta al emitirla (el acta es inmutable:
-- si el colegio cambia de nombre o de escudo, las actas anteriores conservan el original).
create or replace function app.acta_institution_json(p_institution uuid) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'name', s.name, 'codigoModular', s.codigo_modular, 'ugel', s.ugel, 'region', s.region,
    'address', s.address, 'directorName', s.director_name, 'logo', s.logo)
  from app.institutions s where s.id = p_institution;
$$;

-- Estado de la licencia del colegio:
--   Activa · Por vencer (≤ 30 días) · Gracia (15 días tras el vencimiento: todo sigue funcionando)
--   Solo lectura (vencida tras la gracia, o sin licencia) · Suspendida (no puede iniciar sesión)
-- Los datos nunca se borran por falta de pago: son registros legales del colegio.
create or replace function app.license_status(p_institution uuid) returns jsonb
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  v_inst app.institutions;
  v_lic app.licenses;
  v_today date := (now() at time zone 'America/Lima')::date;
  v_grace date;
  v_state text;
begin
  if p_institution is null then
    return null;
  end if;
  select * into v_inst from app.institutions where id = p_institution;
  select * into v_lic from app.licenses where institution_id = p_institution order by ends_on desc, id desc limit 1;
  if v_lic.id is not null then
    v_grace := v_lic.ends_on + 15;
  end if;
  v_state := case
    when v_inst.status = 'Suspendida' then 'Suspendida'
    when v_lic.id is null then 'Solo lectura'
    when v_today <= v_lic.ends_on then case when v_lic.ends_on - v_today <= 30 then 'Por vencer' else 'Activa' end
    when v_today <= v_grace then 'Gracia'
    else 'Solo lectura'
  end;
  return jsonb_build_object(
    'state', v_state,
    'writable', v_state not in ('Solo lectura', 'Suspendida'),
    'plan', v_lic.plan,
    'maxUsers', v_lic.max_users,
    'startsOn', v_lic.starts_on,
    'endsOn', v_lic.ends_on,
    'graceUntil', v_grace,
    'daysLeft', case when v_lic.id is null then null else v_lic.ends_on - v_today end);
end;
$$;

-- Las acciones que registran o modifican información exigen una licencia vigente (o en gracia).
-- La cuenta de la plataforma nunca registra información dentro de un colegio.
create or replace function app.require_writable(u app.users) returns void
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  v jsonb;
begin
  if u.institution_id is null then
    perform app.forbidden('La cuenta de la plataforma no registra información de los colegios.');
  end if;
  v := app.license_status(u.institution_id);
  if not (v ->> 'writable')::boolean then
    perform app.forbidden(case
      when v ->> 'endsOn' is null then
        'Tu colegio no tiene una licencia vigente. Puedes consultar la información, pero no registrar cambios. Comunícate con EduResuelve.'
      else format('La licencia de tu colegio venció el %s. Puedes consultar la información y descargar las actas, pero no registrar cambios. Comunícate con EduResuelve para renovarla.',
                  to_char((v ->> 'endsOn')::date, 'DD/MM/YYYY'))
    end);
  end if;
end;
$$;

-- Límite de usuarios activos del plan (null = sin límite)
create or replace function app.check_user_limit(p_institution uuid) returns void
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  v_max integer := (app.license_status(p_institution) ->> 'maxUsers')::integer;
begin
  if v_max is not null
     and (select count(*) from app.users where institution_id = p_institution and status = 'Activo') >= v_max then
    perform app.fail(format(
      'Tu plan permite hasta %s usuarios activos. Desactiva cuentas que ya no se usan o comunícate con EduResuelve para ampliar el plan.',
      v_max));
  end if;
end;
$$;

-- Usuario de la sesión con su colegio y el estado de la licencia (login, me, cambio de contraseña)
create or replace function app.session_json(u app.users) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select app.user_json(u) || jsonb_build_object(
    'institution', (select app.institution_json(s) from app.institutions s where s.id = u.institution_id),
    'license', app.license_status(u.institution_id));
$$;

create or replace function app.validate_institution_data(p_data jsonb, p_platform boolean) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_logo text := app.text_field(p_data, 'logo');
begin
  if length(app.text_field(p_data, 'name')) not between 3 and 160 then
    perform app.fail('Ingresa el nombre del colegio (entre 3 y 160 caracteres).');
  end if;
  if p_platform and app.text_field(p_data, 'sector') not in ('Pública', 'Privada') then
    perform app.fail('Indica si el colegio es público o privado.');
  end if;
  if app.text_field(p_data, 'codigoModular') !~ '^([0-9]{7})?$' then
    perform app.fail('El código modular tiene 7 dígitos.');
  end if;
  if app.text_field(p_data, 'ruc') !~ '^([0-9]{11})?$' then
    perform app.fail('El RUC tiene 11 dígitos.');
  end if;
  if length(app.text_field(p_data, 'ugel')) > 120 or length(app.text_field(p_data, 'region')) > 60
     or length(app.text_field(p_data, 'address')) > 200 or length(app.text_field(p_data, 'directorName')) > 120 then
    perform app.fail('Uno de los datos del colegio es demasiado largo.');
  end if;
  if v_logo <> '' and (v_logo !~ '^data:image/(png|jpeg);base64,' or length(v_logo) > 150000) then
    perform app.fail('El escudo debe ser una imagen PNG o JPG de hasta 100 KB.');
  end if;
end;
$$;

create or replace function app.validate_license_data(p_data jsonb) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_start date := app.parse_date(p_data ->> 'startsOn');
  v_end date := app.parse_date(p_data ->> 'endsOn');
begin
  if app.text_field(p_data, 'plan') not in ('Piloto', 'Básico', 'Institucional', 'Red') then
    perform app.fail('Selecciona un plan válido.');
  end if;
  if v_start is null or v_end is null or v_end < v_start then
    perform app.fail('Indica las fechas de inicio y fin de la licencia (el fin no puede ser anterior al inicio).');
  end if;
  if app.text_field(p_data, 'maxUsers') !~ '^([1-9][0-9]{0,5})?$' then
    perform app.fail('El límite de usuarios debe ser un número positivo (o vacío para no tener límite).');
  end if;
  if app.text_field(p_data, 'amount') !~ '^([0-9]{1,8}(\.[0-9]{1,2})?)?$' then
    perform app.fail('El monto debe ser un número con hasta 2 decimales.');
  end if;
  if length(app.text_field(p_data, 'paymentRef')) > 120 or length(app.text_field(p_data, 'notes')) > 500 then
    perform app.fail('La referencia de pago o las notas son demasiado largas.');
  end if;
end;
$$;

create or replace function app.insert_license(p_institution uuid, p_data jsonb, p_user uuid) returns app.licenses
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v app.licenses;
begin
  perform app.validate_license_data(p_data);
  insert into app.licenses (institution_id, plan, max_users, starts_on, ends_on, amount, payment_ref, notes, created_by)
  values (p_institution, app.text_field(p_data, 'plan'),
          nullif(app.text_field(p_data, 'maxUsers'), '')::integer,
          (p_data ->> 'startsOn')::date, (p_data ->> 'endsOn')::date,
          coalesce(nullif(app.text_field(p_data, 'amount'), '')::numeric, 0),
          app.text_field(p_data, 'paymentRef'), app.text_field(p_data, 'notes'), p_user)
  returning * into v;
  return v;
end;
$$;

create or replace function app.license_json(l app.licenses) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'id', l.id, 'plan', l.plan, 'maxUsers', l.max_users, 'startsOn', l.starts_on, 'endsOn', l.ends_on,
    'amount', l.amount, 'paymentRef', l.payment_ref, 'notes', l.notes, 'createdAt', l.created_at);
$$;

create or replace function app.require_platform(u app.users) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if u.role <> 'Plataforma' then
    perform app.forbidden('Solo el equipo de EduResuelve puede administrar los colegios y sus licencias.');
  end if;
end;
$$;

-- Crea una cuenta de la plataforma (dueño del servicio). Solo desde el SQL Editor; no es una RPC.
create or replace function app.create_platform_user(
  p_dni text, p_nombres text, p_apellidos text, p_email text, p_password text
) returns uuid
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_id uuid;
begin
  perform app.validate_password(p_password);
  insert into app.users (dni, nombres, apellidos, email, role, password_hash, must_change_password, institution_id)
  values (p_dni, p_nombres, p_apellidos, lower(p_email), 'Plataforma',
          extensions.crypt(p_password, extensions.gen_salt('bf')), true, null)
  returning id into v_id;
  return v_id;
end;
$$;

-- =====================================================================
-- RPC: Autenticación
-- =====================================================================
-- El código del colegio (prefijo) solo es necesario si el DNI está registrado en más de un colegio.
drop function if exists public.login(text, text);
create or replace function public.login(p_dni text, p_password text, p_institution text default null) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users;
  v_token text;
  v_dni text := trim(coalesce(p_dni, ''));
  v_inst text := upper(trim(coalesce(p_institution, '')));
begin
  if v_dni !~ '^[0-9]{8}$' or coalesce(p_password, '') = '' then
    perform app.fail('Ingresa un DNI de 8 dígitos y tu contraseña.');
  end if;
  if v_inst <> '' and v_inst !~ '^[A-Z]{2,6}$' then
    perform app.fail('El código del colegio tiene de 2 a 6 letras.');
  end if;

  if v_inst = '' and (select count(*) from app.users where dni = v_dni) > 1 then
    return jsonb_build_object('error', 'Tu DNI está registrado en más de un colegio. Ingresa el código de tu colegio.',
                              'needsInstitution', true);
  end if;

  select u.* into v_user from app.users u
  where u.dni = v_dni
    and (v_inst = '' or u.institution_id = (select s.id from app.institutions s where s.prefix = v_inst))
  for update;

  if not found then
    insert into app.audit_logs (user_label, dni, action, module, entity_id, description)
    values ('Desconocido', v_dni, 'Intento fallido de inicio de sesión', 'Autenticación', v_dni,
            'DNI no registrado.');
    return jsonb_build_object('error', 'DNI o contraseña incorrectos.');
  end if;

  if v_user.locked_until is not null and v_user.locked_until > now() then
    perform app.log(v_user, 'Intento fallido de inicio de sesión', 'Autenticación', v_user.code,
                    'Intento durante bloqueo temporal.');
    return jsonb_build_object('error', format(
      'Cuenta bloqueada temporalmente por intentos fallidos. Intenta nuevamente en %s minuto(s).',
      greatest(1, ceil(extract(epoch from (v_user.locked_until - now())) / 60)::int)));
  end if;

  if v_user.password_hash <> extensions.crypt(p_password, v_user.password_hash) then
    update app.users
    set failed_attempts = failed_attempts + 1,
        locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' else null end
    where id = v_user.id
    returning * into v_user;

    perform app.log(v_user, 'Intento fallido de inicio de sesión', 'Autenticación', v_user.code,
                    format('Contraseña incorrecta (intento %s de 5).', v_user.failed_attempts));
    if v_user.failed_attempts >= 5 then
      return jsonb_build_object('error', 'Superaste el número de intentos. Tu cuenta quedó bloqueada por 15 minutos.');
    end if;
    return jsonb_build_object('error', 'DNI o contraseña incorrectos.');
  end if;

  if v_user.status <> 'Activo' then
    perform app.log(v_user, 'Intento fallido de inicio de sesión', 'Autenticación', v_user.code,
                    'Cuenta inactiva.');
    return jsonb_build_object('error', 'Tu cuenta está inactiva. Contacta al administrador.');
  end if;

  if exists (select 1 from app.institutions where id = v_user.institution_id and status = 'Suspendida') then
    perform app.log(v_user, 'Intento fallido de inicio de sesión', 'Autenticación', v_user.code,
                    'Colegio suspendido.');
    return jsonb_build_object('error', 'El acceso de tu colegio está suspendido. Comunícate con EduResuelve.');
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into app.sessions (token_hash, user_id, expires_at)
  values (app.hash_token(v_token), v_user.id, now() + interval '7 days');

  update app.users
  set failed_attempts = 0, locked_until = null, last_login_at = now()
  where id = v_user.id
  returning * into v_user;

  delete from app.sessions
  where expires_at < now() or last_seen_at < now() - make_interval(mins => app.session_idle_minutes());

  perform app.log(v_user, 'Inicio de sesión', 'Autenticación', v_user.code, 'Inicio de sesión exitoso.');
  return jsonb_build_object('token', v_token, 'user', app.session_json(v_user));
end;
$$;

create or replace function public.logout(p_token text) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users;
begin
  select u.* into v_user from app.sessions s join app.users u on u.id = s.user_id
  where s.token_hash = app.hash_token(coalesce(p_token, ''));
  if found then
    delete from app.sessions where token_hash = app.hash_token(p_token);
    perform app.log(v_user, 'Cierre de sesión', 'Autenticación', v_user.code, 'Cierre de sesión.');
  end if;
end;
$$;

create or replace function public.me(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
begin
  return app.session_json(app.session_user(p_token));
end;
$$;

create or replace function public.change_password(p_token text, p_current text, p_new text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  if v_user.password_hash <> extensions.crypt(coalesce(p_current, ''), v_user.password_hash) then
    perform app.fail('La contraseña actual no es correcta.');
  end if;
  perform app.validate_password(p_new);
  if p_new = p_current then
    perform app.fail('La nueva contraseña debe ser diferente a la actual.');
  end if;

  update app.users
  set password_hash = extensions.crypt(p_new, extensions.gen_salt('bf')),
      must_change_password = false, updated_at = now()
  where id = v_user.id
  returning * into v_user;

  -- Cierra las demás sesiones del usuario
  delete from app.sessions where user_id = v_user.id and token_hash <> app.hash_token(p_token);
  perform app.log(v_user, 'Cambio de contraseña', 'Autenticación', v_user.code, 'El usuario cambió su contraseña.');
  return app.session_json(v_user);
end;
$$;

-- =====================================================================
-- RPC: Incidencias
-- =====================================================================
create or replace function public.list_incidents(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  return coalesce((
    select jsonb_agg(app.incident_summary_json(i) || jsonb_build_object('allowedActions', app.allowed_actions(v_user, i))
                     || case when app.is_staff(v_user) then app.case_flags_json(i) else '{}'::jsonb end
                     order by i.updated_at desc)
    from app.incidents i
    where i.institution_id = v_user.institution_id and app.can_view(v_user, i)
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_incident(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
begin
  return app.incident_summary_json(v_inc) || jsonb_build_object(
    'description', v_inc.description,
    'involvedPeople', v_inc.involved_people,
    'observations', v_inc.observations,
    'allowedActions', app.allowed_actions(v_user, v_inc),
    'followUps', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', f.id, 'kind', f.kind,
        'previousStatus', f.previous_status, 'newStatus', f.new_status,
        'observation', f.observation, 'reason', f.reason,
        'responsible', app.user_ref(f.responsible_id),
        'user', app.user_ref(f.user_id),
        'createdAt', f.created_at
      ) order by f.created_at, f.id)
      from app.follow_ups f where f.incident_code = v_inc.code
    ), '[]'::jsonb),
    'evidences', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'fileName', e.file_name, 'mimeType', e.mime_type,
        'sizeBytes', e.size_bytes, 'originalSizeBytes', e.original_size_bytes,
        'compressed', e.compressed, 'evidenceType', e.evidence_type,
        'description', e.description, 'status', e.status,
        'voidReason', e.void_reason, 'voidedAt', e.voided_at,
        'voidedBy', app.user_ref(e.voided_by),
        'uploadedBy', app.user_ref(e.uploaded_by), 'uploadedAt', e.uploaded_at,
        'sha256', e.sha256,
        'canVoid', e.status = 'Activa' and (
          app.is_manager(v_user)
          or (e.uploaded_by = v_user.id and v_inc.status not in ('Cerrado', 'Descartado')))
      ) order by e.uploaded_at desc)
      from app.evidences e where e.incident_code = v_inc.code and e.status <> 'Pendiente'
    ), '[]'::jsonb),
    'resolution', (
      select jsonb_build_object(
        'summary', r.summary, 'actionsTaken', r.actions_taken, 'result', r.result,
        'observations', r.observations, 'resolutionDate', r.resolution_date,
        'registeredBy', app.user_ref(r.registered_by), 'registeredAt', r.registered_at)
      from app.resolutions r
      where r.incident_code = v_inc.code and not r.superseded
      order by r.id desc limit 1
    ),
    'closure', (
      select jsonb_build_object(
        'observations', c.observations, 'closedBy', app.user_ref(c.closed_by), 'closedAt', c.closed_at)
      from app.closures c
      where c.incident_code = v_inc.code and not c.superseded
      order by c.id desc limit 1
    ),
    'actas', coalesce((
      select jsonb_agg(app.acta_meta_json(a) order by a.seq desc)
      from app.actas a where a.incident_code = v_inc.code
    ), '[]'::jsonb),
    'survey', app.survey_json(v_user, v_inc),
    'case', case when app.is_staff(v_user) then app.case_json(v_user, v_inc) else null end
  );
end;
$$;

create or replace function app.validate_incident_data(p_data jsonb) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_date date;
begin
  if app.text_field(p_data, 'title') = '' then
    perform app.fail('Ingresa el título de la incidencia.');
  end if;
  if length(app.text_field(p_data, 'title')) > 160 then
    perform app.fail('El título admite como máximo 160 caracteres.');
  end if;
  if app.text_field(p_data, 'description') = '' then
    perform app.fail('Describe lo ocurrido.');
  end if;
  if length(app.text_field(p_data, 'description')) > 2000 then
    perform app.fail('La descripción admite como máximo 2000 caracteres.');
  end if;
  if app.text_field(p_data, 'category') not in ('Convivencia', 'Académica', 'Infraestructura', 'Orientación', 'Administrativa') then
    perform app.fail('Selecciona una categoría válida.');
  end if;
  if app.text_field(p_data, 'priority') not in ('Baja', 'Media', 'Alta', 'Crítica') then
    perform app.fail('Selecciona una prioridad válida.');
  end if;
  if app.text_field(p_data, 'location') = '' then
    perform app.fail('Indica el lugar del incidente.');
  end if;
  if length(app.text_field(p_data, 'location')) > 160 then
    perform app.fail('El lugar admite como máximo 160 caracteres.');
  end if;
  if length(app.text_field(p_data, 'involvedPeople')) > 200 then
    perform app.fail('Personas involucradas admite como máximo 200 caracteres.');
  end if;
  begin
    v_date := (p_data ->> 'incidentDate')::date;
  exception when others then
    v_date := null;
  end;
  if v_date is null then
    perform app.fail('Selecciona la fecha del incidente.');
  end if;
  if v_date > (now() at time zone 'America/Lima')::date then
    perform app.fail('La fecha del incidente no puede ser futura.');
  end if;
end;
$$;

-- RN-001: toda incidencia inicia como Nuevo. El código lo genera la BD.
create or replace function public.create_incident(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_year integer := extract(year from now() at time zone 'America/Lima')::int;
  v_number integer;
  v_code text;
begin
  perform app.require_writable(v_user);
  perform app.validate_incident_data(p_data);

  insert into app.incident_counters (institution_id, year, last) values (v_user.institution_id, v_year, 1)
  on conflict (institution_id, year) do update set last = app.incident_counters.last + 1
  returning last into v_number;
  v_code := format('%s-%s-%s', (select prefix from app.institutions where id = v_user.institution_id),
                   v_year, lpad(v_number::text, 4, '0'));

  insert into app.incidents (code, title, description, category, priority, status, incident_date,
                             location, involved_people, reported_by, institution_id)
  values (v_code, app.text_field(p_data, 'title'), app.text_field(p_data, 'description'),
          app.text_field(p_data, 'category'), app.text_field(p_data, 'priority'), 'Nuevo',
          (p_data ->> 'incidentDate')::date, app.text_field(p_data, 'location'),
          app.text_field(p_data, 'involvedPeople'), v_user.id, v_user.institution_id);

  perform app.add_follow_up(v_code, 'Registro', null, 'Nuevo', 'Incidencia registrada.', null, null, v_user.id);
  perform app.log(v_user, 'Registro de incidencia', 'Incidencias', v_code,
                  format('Registró la incidencia "%s".', app.text_field(p_data, 'title')));
  if jsonb_typeof(p_data -> 'formal') = 'object' then
    perform app.apply_formal(v_user, (select i from app.incidents i where i.code = v_code), p_data -> 'formal');
  end if;
  perform app.notify_managers(v_code, 'Nueva incidencia registrada',
                              format('%s: %s', v_code, app.text_field(p_data, 'title')), v_user.id);
  return jsonb_build_object('code', v_code);
end;
$$;

-- D3: edición solo en Nuevo / En revisión, por quien registró o gestores.
create or replace function public.update_incident(p_token text, p_code text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_changes text[] := '{}';
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'edit',
    'Solo quien registró la incidencia o un gestor puede editarla, y únicamente en estado Nuevo o En revisión.');
  perform app.validate_incident_data(p_data);

  if v_inc.title <> app.text_field(p_data, 'title') then v_changes := v_changes || 'título'::text; end if;
  if v_inc.description <> app.text_field(p_data, 'description') then v_changes := v_changes || 'descripción'::text; end if;
  if v_inc.category <> app.text_field(p_data, 'category') then v_changes := v_changes || 'categoría'::text; end if;
  if v_inc.priority <> app.text_field(p_data, 'priority') then v_changes := v_changes || 'prioridad'::text; end if;
  if v_inc.incident_date <> (p_data ->> 'incidentDate')::date then v_changes := v_changes || 'fecha'::text; end if;
  if v_inc.location <> app.text_field(p_data, 'location') then v_changes := v_changes || 'lugar'::text; end if;
  if v_inc.involved_people <> app.text_field(p_data, 'involvedPeople') then v_changes := v_changes || 'personas involucradas'::text; end if;

  if cardinality(v_changes) = 0 then
    perform app.fail('No hay cambios para guardar.');
  end if;

  update app.incidents set
    title = app.text_field(p_data, 'title'),
    description = app.text_field(p_data, 'description'),
    category = app.text_field(p_data, 'category'),
    priority = app.text_field(p_data, 'priority'),
    incident_date = (p_data ->> 'incidentDate')::date,
    location = app.text_field(p_data, 'location'),
    involved_people = app.text_field(p_data, 'involvedPeople'),
    updated_at = now()
  where code = v_inc.code;

  perform app.add_follow_up(v_inc.code, 'Edición', v_inc.status, v_inc.status,
    'Campos modificados: ' || array_to_string(v_changes, ', ') || '.', null, null, v_user.id);
  perform app.log(v_user, 'Edición de incidencia', 'Incidencias', v_inc.code,
    'Campos modificados: ' || array_to_string(v_changes, ', ') || '.');
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- Transiciones: review, assign, start, discard, reopen (RN-002/003/004/007/008/010)
create or replace function public.transition_incident(
  p_token text, p_code text, p_action text,
  p_observation text default '', p_reason text default '', p_responsible uuid default null
) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_next text;
  v_obs text := trim(coalesce(p_observation, ''));
  v_reason text := trim(coalesce(p_reason, ''));
  v_resp app.users;
  v_audit_action text := 'Cambio de estado';
begin
  perform app.require_writable(v_user);
  v_next := case p_action
    when 'review' then 'En revisión'
    when 'assign' then 'Asignado'
    when 'start' then 'En atención'
    when 'discard' then 'Descartado'
    when 'reopen' then 'En revisión'
    else null end;
  if v_next is null then
    perform app.fail('Acción no reconocida.');
  end if;

  perform app.require_action(v_user, v_inc, p_action, format(
    'No puedes pasar la incidencia de "%s" a "%s" con tu rol (%s).', v_inc.status, v_next, v_user.role));

  if p_action = 'discard' and v_reason = '' then
    perform app.fail('Debe indicar el motivo del descarte.');
  end if;
  if p_action = 'reopen' and v_reason = '' then
    perform app.fail('Debe indicar el motivo de la reapertura.');
  end if;
  if p_action in ('review', 'assign', 'start') and v_obs = '' then
    perform app.fail('Ingresa una observación para el seguimiento.');
  end if;

  if p_action = 'assign' and v_inc.formal_registered_at is null then
    perform app.fail('Antes de asignar, completa el registro formal del incidente (D.S. 021-2026-MINEDU, 8.2).');
  end if;

  if p_action = 'assign' then
    select * into v_resp from app.users where id = p_responsible and institution_id = v_inc.institution_id;
    if not found or v_resp.status <> 'Activo' or v_resp.role not in ('Docente', 'Orientador', 'Administrador') then
      perform app.fail('Selecciona un responsable válido: usuario activo con rol Docente, Orientador o Administrador.');
    end if;
    update app.incidents
    set status = v_next, responsible_id = v_resp.id, pending_reassignment = false, updated_at = now()
    where code = v_inc.code;
    v_audit_action := 'Asignación';
  elsif p_action = 'reopen' then
    update app.resolutions set superseded = true where incident_code = v_inc.code;
    update app.closures set superseded = true where incident_code = v_inc.code;
    update app.incidents set status = v_next, updated_at = now() where code = v_inc.code;
    perform app.replace_actas(v_inc.code, 'Incidencia reabierta. Motivo: ' || v_reason);
    v_audit_action := 'Reapertura';
  else
    update app.incidents set status = v_next, updated_at = now() where code = v_inc.code;
    if p_action = 'discard' then
      v_audit_action := 'Descarte';
    end if;
  end if;

  perform app.add_follow_up(v_inc.code, case when p_action = 'assign' then 'Asignación' else 'Cambio de estado' end,
    v_inc.status, v_next, v_obs, v_reason, v_resp.id, v_user.id);
  perform app.log(v_user, v_audit_action, 'Seguimiento', v_inc.code,
    format('%s → %s%s', v_inc.status, v_next,
      case when v_resp.id is not null then '. Responsable: ' || app.full_name(v_resp) else '' end ||
      case when v_reason <> '' then '. Motivo: ' || v_reason else '' end));

  perform app.notify(v_inc.reported_by, v_inc.code, format('Tu incidencia pasó a "%s"', v_next),
                     format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  if p_action = 'assign' then
    perform app.notify(v_resp.id, v_inc.code, 'Se te asignó una incidencia',
                       format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  end if;
  return jsonb_build_object('code', v_inc.code, 'status', v_next);
end;
$$;

-- C4 / D1 opción (a): reasignación solo de incidencias pendientes por desactivación
create or replace function public.reassign_incident(
  p_token text, p_code text, p_responsible uuid, p_reason text
) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_resp app.users;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'reassign',
    'Solo un Orientador o Administrador puede reasignar incidencias pendientes de reasignación.');
  if trim(coalesce(p_reason, '')) = '' then
    perform app.fail('Debe indicar el motivo de la reasignación.');
  end if;
  select * into v_resp from app.users where id = p_responsible and institution_id = v_inc.institution_id;
  if not found or v_resp.status <> 'Activo' or v_resp.role not in ('Docente', 'Orientador', 'Administrador') then
    perform app.fail('Selecciona un responsable válido: usuario activo con rol Docente, Orientador o Administrador.');
  end if;

  update app.incidents
  set responsible_id = v_resp.id, pending_reassignment = false, updated_at = now()
  where code = v_inc.code;

  perform app.add_follow_up(v_inc.code, 'Reasignación', v_inc.status, v_inc.status,
    'Nuevo responsable: ' || app.full_name(v_resp), p_reason, v_resp.id, v_user.id);
  perform app.log(v_user, 'Reasignación', 'Seguimiento', v_inc.code,
    format('Reasignada a %s. Motivo: %s', app.full_name(v_resp), trim(p_reason)));
  perform app.notify(v_resp.id, v_inc.code, 'Se te reasignó una incidencia',
                     format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  return jsonb_build_object('code', v_inc.code);
end;
$$;

create or replace function public.add_observation(p_token text, p_code text, p_observation text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'observe',
    'No se pueden agregar observaciones a incidencias cerradas o descartadas.');
  if trim(coalesce(p_observation, '')) = '' then
    perform app.fail('Escribe la observación.');
  end if;
  if length(p_observation) > 1000 then
    perform app.fail('La observación admite como máximo 1000 caracteres.');
  end if;
  update app.incidents set updated_at = now() where code = v_inc.code;
  perform app.add_follow_up(v_inc.code, 'Observación', v_inc.status, v_inc.status, trim(p_observation), null, null, v_user.id);
  perform app.log(v_user, 'Seguimiento', 'Seguimiento', v_inc.code, 'Agregó una observación.');
  if v_inc.responsible_id is not null then
    perform app.notify(v_inc.responsible_id, v_inc.code, 'Nueva observación en una incidencia asignada',
                       format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  end if;
  perform app.notify(v_inc.reported_by, v_inc.code, 'Nueva observación en tu incidencia',
                     format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- RN-005: resolver requiere resumen, acciones, resultado y fecha válida
create or replace function public.resolve_incident(p_token text, p_code text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_date date;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'resolve',
    'Solo el responsable asignado o un Administrador puede resolver la incidencia, y debe estar En atención.');
  if app.text_field(p_data, 'summary') = '' then
    perform app.fail('Ingresa un resumen de la resolución.');
  end if;
  if app.text_field(p_data, 'actionsTaken') = '' then
    perform app.fail('Describe las acciones realizadas.');
  end if;
  if app.text_field(p_data, 'result') = '' then
    perform app.fail('Describe el resultado de la atención.');
  end if;
  begin
    v_date := (p_data ->> 'resolutionDate')::date;
  exception when others then
    v_date := null;
  end;
  if v_date is null then
    perform app.fail('Selecciona la fecha de resolución.');
  end if;
  if v_date < v_inc.incident_date then
    perform app.fail('La fecha de resolución no puede ser anterior a la fecha del incidente.');
  end if;
  if v_date > (now() at time zone 'America/Lima')::date then
    perform app.fail('La fecha de resolución no puede ser futura.');
  end if;

  insert into app.resolutions (incident_code, summary, actions_taken, result, observations, resolution_date, registered_by)
  values (v_inc.code, app.text_field(p_data, 'summary'), app.text_field(p_data, 'actionsTaken'),
          app.text_field(p_data, 'result'), app.text_field(p_data, 'observations'), v_date, v_user.id);
  update app.incidents set status = 'Resuelto', updated_at = now() where code = v_inc.code;

  perform app.add_follow_up(v_inc.code, 'Cambio de estado', v_inc.status, 'Resuelto',
    'Resolución registrada: ' || app.text_field(p_data, 'summary'), null, null, v_user.id);
  perform app.log(v_user, 'Resolución', 'Resolución', v_inc.code, 'En atención → Resuelto.');
  perform app.emit_acta(v_inc.code, 'Provisional', v_user.id);
  perform app.notify(v_inc.reported_by, v_inc.code, 'Tu incidencia fue resuelta',
                     format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  perform app.notify_managers(v_inc.code, 'Incidencia lista para cierre',
                              format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  return jsonb_build_object('code', v_inc.code, 'status', 'Resuelto');
end;
$$;

-- RN-006: cerrar requiere resolución registrada, confirmación y rol autorizado
create or replace function public.close_incident(
  p_token text, p_code text, p_observations text, p_confirm boolean
) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'close',
    'Solo un Orientador o Administrador puede cerrar incidencias, y deben estar en estado Resuelto.');
  if not exists (select 1 from app.resolutions where incident_code = v_inc.code and not superseded) then
    perform app.fail('La incidencia no tiene una resolución registrada.');
  end if;
  if not coalesce(p_confirm, false) then
    perform app.fail('Confirma que la información es suficiente para cerrar.');
  end if;

  insert into app.closures (incident_code, observations, closed_by)
  values (v_inc.code, trim(coalesce(p_observations, '')), v_user.id);
  update app.incidents set status = 'Cerrado', updated_at = now() where code = v_inc.code;

  perform app.add_follow_up(v_inc.code, 'Cambio de estado', v_inc.status, 'Cerrado',
    coalesce(nullif(trim(coalesce(p_observations, '')), ''), 'Incidencia cerrada tras confirmar la resolución.'),
    null, null, v_user.id);
  perform app.log(v_user, 'Cierre', 'Cierre', v_inc.code, 'Resuelto → Cerrado.');
  perform app.emit_acta(v_inc.code, 'Definitiva', v_user.id, 'Reemplazada por el acta definitiva tras el cierre.');
  perform app.notify(v_inc.reported_by, v_inc.code,
    case when v_inc.reported_by in (v_user.id, v_inc.responsible_id)
         then 'Tu incidencia fue cerrada: el acta de resolución está disponible'
         else 'Tu incidencia fue cerrada: revisa el acta y cuéntanos cómo fue la atención' end,
    format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  return jsonb_build_object('code', v_inc.code, 'status', 'Cerrado');
end;
$$;

create or replace function public.list_assignable_users(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  if not app.is_manager(v_user) then
    perform app.forbidden();
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', u.id, 'fullName', app.full_name(u), 'role', u.role, 'email', u.email)
                     order by u.role, u.apellidos)
    from app.users u
    where u.status = 'Activo' and u.role in ('Docente', 'Orientador', 'Administrador')
      and u.institution_id = v_user.institution_id
  ), '[]'::jsonb);
end;
$$;

-- =====================================================================
-- RPC: Evidencias
-- =====================================================================
-- El archivo se guarda en Cloudflare R2 (bucket privado).
--   1. evidence_begin: el navegador registra los datos del archivo y su huella SHA-256.
--   2. El navegador envía el archivo al Worker (PUT /api/evidencias/:id). El Worker pide permiso
--      con evidence_upload_target, revisa la firma del archivo y lo guarda en R2, que rechaza
--      el archivo si su contenido no coincide con la huella.
--   3. El Worker confirma con evidence_store_finish (o lo descarta con evidence_store_discard),
--      protegidas con la clave del servicio: el navegador no puede marcar un archivo como subido.
--   4. Para descargar, el Worker pide permiso con evidence_download_target.
drop function if exists public.evidence_chunk(text, bigint, integer, text);
drop function if exists public.evidence_finish(text, bigint);
drop function if exists public.evidence_chunk_get(text, bigint, integer);

create or replace function public.evidence_begin(p_token text, p_code text, p_meta jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_id bigint;
  v_mime text := app.text_field(p_meta, 'mimeType');
  v_size bigint;
  v_sha text := lower(app.text_field(p_meta, 'sha256'));
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'evidence',
    'No se pueden agregar evidencias a incidencias cerradas o descartadas.');
  if (select count(*) from app.evidences where incident_code = v_inc.code and status = 'Activa') >= 10 then
    perform app.fail('La incidencia ya tiene el máximo de 10 evidencias activas.');
  end if;
  if v_mime not in ('application/pdf', 'image/jpeg', 'image/png',
                    'application/vnd.openxmlformats-officedocument.wordprocessingml.document') then
    perform app.fail('Tipo de archivo no permitido. Usa PDF, JPG, PNG o DOCX.');
  end if;
  if app.text_field(p_meta, 'description') = '' then
    perform app.fail('Describe la evidencia.');
  end if;
  begin
    v_size := coalesce((p_meta ->> 'sizeBytes')::bigint, 0);
  exception when others then
    v_size := 0;
  end;
  if v_size > 10485760 then
    perform app.fail('El archivo supera el tamaño máximo de 10 MB.');
  end if;
  if v_size <= 0 then
    perform app.fail('El archivo está vacío.');
  end if;
  if v_sha !~ '^[0-9a-f]{64}$' then
    perform app.fail('Falta la huella SHA-256 del archivo.');
  end if;

  -- Limpia las cargas propias que quedaron a medias hace más de un día
  delete from app.evidences
  where uploaded_by = v_user.id and status = 'Pendiente' and uploaded_at < now() - interval '1 day';

  insert into app.evidences (incident_code, file_name, mime_type, size_bytes, original_size_bytes, compressed,
                             evidence_type, description, sha256, uploaded_by)
  values (v_inc.code, left(app.text_field(p_meta, 'fileName'), 200), v_mime, v_size,
          coalesce((p_meta ->> 'originalSizeBytes')::int, 0),
          coalesce((p_meta ->> 'compressed')::boolean, false),
          app.text_field(p_meta, 'evidenceType'), app.text_field(p_meta, 'description'), v_sha, v_user.id)
  returning id into v_id;

  -- Ruta en el bucket: la arma el servidor (nunca el navegador) y separa cada colegio
  update app.evidences
  set storage_key = v_inc.institution_id::text || '/' || v_inc.code || '/' || v_id::text || '-'
                    || encode(extensions.gen_random_bytes(8), 'hex')
  where id = v_id;
  return jsonb_build_object('id', v_id);
end;
$$;

-- Clave del servicio de almacenamiento (Worker): compara su huella con la registrada
create or replace function app.require_storage_service(p_secret text) returns void
language plpgsql stable set search_path = app, extensions, pg_temp as $$
begin
  if p_secret is null or length(p_secret) < 32 or not exists (
    select 1 from app.service_secrets
    where name = 'storage' and secret_hash = encode(extensions.digest(p_secret, 'sha256'), 'hex')) then
    perform app.forbidden('Servicio no autorizado.');
  end if;
end;
$$;

-- El Worker pregunta si la sesión puede subir el archivo de esa evidencia
create or replace function public.evidence_upload_target(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_ev app.evidences;
begin
  perform app.require_writable(v_user);
  select * into v_ev from app.evidences where id = p_id;
  if not found or v_ev.uploaded_by <> v_user.id or v_ev.status <> 'Pendiente' then
    perform app.not_found('La carga de evidencia no existe o ya finalizó.');
  end if;
  return jsonb_build_object('id', v_ev.id, 'key', v_ev.storage_key, 'mimeType', v_ev.mime_type,
                            'sizeBytes', v_ev.size_bytes, 'sha256', v_ev.sha256);
end;
$$;

-- El Worker confirma que el archivo quedó guardado en R2 (con la huella verificada por R2)
create or replace function public.evidence_store_finish(p_secret text, p_id bigint, p_size bigint) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_ev app.evidences;
  v_user app.users;
  v_status text;
begin
  perform app.require_storage_service(p_secret);
  select * into v_ev from app.evidences where id = p_id for update;
  if not found or v_ev.status <> 'Pendiente' then
    perform app.not_found('La carga de evidencia no existe o ya finalizó.');
  end if;
  if p_size is distinct from v_ev.size_bytes::bigint then
    perform app.fail('La carga del archivo está incompleta. Intenta nuevamente.');
  end if;
  select * into v_user from app.users where id = v_ev.uploaded_by;

  update app.evidences set status = 'Activa' where id = p_id;
  update app.incidents set updated_at = now() where code = v_ev.incident_code returning status into v_status;
  perform app.add_follow_up(v_ev.incident_code, 'Evidencia', v_status, v_status,
    'Evidencia agregada: ' || v_ev.file_name, null, null, v_user.id);
  perform app.log(v_user, 'Registro de evidencia', 'Evidencias', v_ev.incident_code,
    format('Agregó "%s" (%s bytes%s). Huella SHA-256: %s…', v_ev.file_name, v_ev.size_bytes,
           case when v_ev.compressed then ', comprimida' else '' end, left(v_ev.sha256, 16)));
  return jsonb_build_object('id', p_id, 'sizeBytes', v_ev.size_bytes);
end;
$$;

-- El Worker descarta una carga rechazada (firma o huella que no coinciden)
create or replace function public.evidence_store_discard(p_secret text, p_id bigint) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
begin
  perform app.require_storage_service(p_secret);
  delete from app.evidences where id = p_id and status = 'Pendiente';
end;
$$;

-- El Worker pregunta si la sesión puede ver el archivo (misma regla que la incidencia)
create or replace function public.evidence_download_target(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_ev app.evidences;
begin
  select * into v_ev from app.evidences where id = p_id and status <> 'Pendiente';
  if not found then
    perform app.not_found('Evidencia no encontrada.');
  end if;
  perform app.get_incident_for(v_user, v_ev.incident_code);
  perform app.log(v_user, 'Consulta de evidencia', 'Evidencias', v_ev.incident_code,
    format('Abrió "%s".', v_ev.file_name));
  return jsonb_build_object('id', v_ev.id, 'key', v_ev.storage_key, 'mimeType', v_ev.mime_type,
                            'fileName', v_ev.file_name, 'sizeBytes', v_ev.size_bytes, 'sha256', v_ev.sha256);
end;
$$;

-- E3: las evidencias no se borran; se anulan con motivo (RN-009)
create or replace function public.evidence_void(p_token text, p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_ev app.evidences;
  v_inc app.incidents;
begin
  perform app.require_writable(v_user);
  select * into v_ev from app.evidences where id = p_id and status = 'Activa' for update;
  if not found then
    perform app.not_found('Evidencia no encontrada o ya anulada.');
  end if;
  v_inc := app.get_incident_for(v_user, v_ev.incident_code);
  if not (app.is_manager(v_user)
          or (v_ev.uploaded_by = v_user.id and v_inc.status not in ('Cerrado', 'Descartado'))) then
    perform app.forbidden('Solo quien subió la evidencia o un gestor puede anularla.');
  end if;
  if trim(coalesce(p_reason, '')) = '' then
    perform app.fail('Debe indicar el motivo de la anulación.');
  end if;

  update app.evidences
  set status = 'Anulada', void_reason = trim(p_reason), voided_by = v_user.id, voided_at = now()
  where id = p_id;
  perform app.add_follow_up(v_inc.code, 'Evidencia', v_inc.status, v_inc.status,
    'Evidencia anulada: ' || v_ev.file_name, p_reason, null, v_user.id);
  perform app.log(v_user, 'Anulación de evidencia', 'Evidencias', v_inc.code,
    format('Anuló "%s". Motivo: %s', v_ev.file_name, trim(p_reason)));
  return jsonb_build_object('id', p_id);
end;
$$;

-- =====================================================================
-- RPC: Usuarios (solo Administrador)
-- =====================================================================
create or replace function app.require_admin(u app.users) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if u.role <> 'Administrador' then
    perform app.forbidden('Solo un Administrador puede gestionar usuarios.');
  end if;
end;
$$;

-- Grado y sección normalizado ("3.° B"); solo aplica a estudiantes
create or replace function app.grade_for(p_role text, p_grade text) returns text
language sql immutable set search_path = app, extensions, pg_temp as $$
  select case when p_role = 'Estudiante' then nullif(regexp_replace(trim(coalesce(p_grade, '')), '\s+', ' ', 'g'), '') end;
$$;

create or replace function app.validate_user_data(p_data jsonb) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  if app.text_field(p_data, 'dni') !~ '^[0-9]{8}$' then
    perform app.fail('El DNI debe tener 8 dígitos.');
  end if;
  if app.text_field(p_data, 'nombres') = '' then
    perform app.fail('Ingresa los nombres.');
  end if;
  if app.text_field(p_data, 'apellidos') = '' then
    perform app.fail('Ingresa los apellidos.');
  end if;
  if app.text_field(p_data, 'role') not in ('Estudiante', 'Docente', 'Orientador', 'Administrador') then
    perform app.fail('Selecciona un rol válido.');
  end if;
  -- El correo es opcional solo para estudiantes (muchos no tienen uno propio)
  if app.text_field(p_data, 'email') = '' then
    if app.text_field(p_data, 'role') <> 'Estudiante' then
      perform app.fail('Ingresa un correo electrónico válido.');
    end if;
  elsif app.text_field(p_data, 'email') !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    perform app.fail('Ingresa un correo electrónico válido.');
  end if;
  if length(app.text_field(p_data, 'gradeSection')) > 20 then
    perform app.fail('El grado y sección admite hasta 20 caracteres.');
  end if;
end;
$$;

create or replace function public.list_users(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  perform app.require_admin(v_user);
  return coalesce((
    select jsonb_agg(app.user_json(u) || jsonb_build_object(
      'activeAssignments', (select count(*) from app.incidents i
                            where i.responsible_id = u.id and i.status in ('Asignado', 'En atención')),
      'isLocked', coalesce(u.locked_until > now(), false))
      order by u.created_at)
    from app.users u
    where u.institution_id = v_user.institution_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.create_user(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_new app.users;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  perform app.validate_user_data(p_data);
  perform app.validate_password(p_data ->> 'password');
  if exists (select 1 from app.users where dni = app.text_field(p_data, 'dni')
             and institution_id = v_admin.institution_id) then
    perform app.fail('Ya existe un usuario con ese DNI.');
  end if;
  perform app.check_user_limit(v_admin.institution_id);

  insert into app.users (dni, nombres, apellidos, email, role, grade_section, password_hash, must_change_password, institution_id)
  values (app.text_field(p_data, 'dni'), app.text_field(p_data, 'nombres'), app.text_field(p_data, 'apellidos'),
          nullif(lower(app.text_field(p_data, 'email')), ''), app.text_field(p_data, 'role'),
          app.grade_for(app.text_field(p_data, 'role'), app.text_field(p_data, 'gradeSection')),
          extensions.crypt(p_data ->> 'password', extensions.gen_salt('bf')), true, v_admin.institution_id)
  returning * into v_new;

  perform app.log(v_admin, 'Creación de usuario', 'Usuarios', v_new.code,
    format('Creó a %s (%s) con rol %s.', app.full_name(v_new), v_new.dni, v_new.role));
  return app.user_json(v_new);
end;
$$;

create or replace function public.update_user(p_token text, p_id uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_old app.users;
  v_new app.users;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  select * into v_old from app.users where id = p_id and institution_id = v_admin.institution_id for update;
  if not found then
    perform app.not_found('Usuario no encontrado.');
  end if;
  perform app.validate_user_data(p_data);
  if exists (select 1 from app.users where dni = app.text_field(p_data, 'dni') and id <> p_id
             and institution_id = v_admin.institution_id) then
    perform app.fail('Ya existe un usuario con ese DNI.');
  end if;
  if v_old.id = v_admin.id and app.text_field(p_data, 'role') <> v_old.role then
    perform app.fail('No puedes cambiar tu propio rol.');
  end if;
  if v_old.role = 'Administrador' and app.text_field(p_data, 'role') <> 'Administrador'
     and v_old.status = 'Activo'
     and (select count(*) from app.users where role = 'Administrador' and status = 'Activo'
          and institution_id = v_admin.institution_id) <= 1 then
    perform app.fail('Debe existir al menos un Administrador activo.');
  end if;

  update app.users set
    dni = app.text_field(p_data, 'dni'),
    nombres = app.text_field(p_data, 'nombres'),
    apellidos = app.text_field(p_data, 'apellidos'),
    email = nullif(lower(app.text_field(p_data, 'email')), ''),
    role = app.text_field(p_data, 'role'),
    grade_section = app.grade_for(app.text_field(p_data, 'role'), app.text_field(p_data, 'gradeSection')),
    updated_at = now()
  where id = p_id
  returning * into v_new;

  if v_new.role <> v_old.role then
    perform app.log(v_admin, 'Cambio de rol', 'Usuarios', v_new.code,
      format('%s: %s → %s.', app.full_name(v_new), v_old.role, v_new.role));
    -- Si deja de ser elegible como responsable, sus casos quedan pendientes de reasignación
    if v_new.role = 'Estudiante' then
      update app.incidents set pending_reassignment = true, updated_at = now()
      where responsible_id = v_new.id and status in ('Asignado', 'En atención');
    end if;
  end if;
  perform app.log(v_admin, 'Actualización de usuario', 'Usuarios', v_new.code,
    format('Actualizó los datos de %s.', app.full_name(v_new)));
  return app.user_json(v_new);
end;
$$;

-- C4: al desactivar, sus incidencias activas quedan "pendientes de reasignación"
create or replace function public.set_user_status(p_token text, p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_user app.users;
  v_pending integer := 0;
  r record;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  if p_status not in ('Activo', 'Inactivo') then
    perform app.fail('Estado no válido.');
  end if;
  select * into v_user from app.users where id = p_id and institution_id = v_admin.institution_id for update;
  if not found then
    perform app.not_found('Usuario no encontrado.');
  end if;
  if v_user.status = p_status then
    perform app.fail(format('El usuario ya está %s.', lower(p_status)));
  end if;
  if p_status = 'Inactivo' and v_user.id = v_admin.id then
    perform app.fail('No puedes desactivar tu propia cuenta.');
  end if;
  if p_status = 'Activo' then
    perform app.check_user_limit(v_admin.institution_id);
  end if;
  if p_status = 'Inactivo' and v_user.role = 'Administrador'
     and (select count(*) from app.users where role = 'Administrador' and status = 'Activo'
          and institution_id = v_admin.institution_id) <= 1 then
    perform app.fail('Debe existir al menos un Administrador activo.');
  end if;

  update app.users set status = p_status, failed_attempts = 0, locked_until = null, updated_at = now()
  where id = p_id returning * into v_user;

  if p_status = 'Inactivo' then
    delete from app.sessions where user_id = v_user.id;
    for r in
      update app.incidents set pending_reassignment = true, updated_at = now()
      where responsible_id = v_user.id and status in ('Asignado', 'En atención')
      returning code, title
    loop
      v_pending := v_pending + 1;
      perform app.notify_managers(r.code, 'Incidencia pendiente de reasignación',
        format('%s: %s (responsable desactivado)', r.code, r.title), null);
    end loop;
    perform app.log(v_admin, 'Desactivación de usuario', 'Usuarios', v_user.code,
      format('Desactivó a %s. Incidencias pendientes de reasignación: %s.', app.full_name(v_user), v_pending));
  else
    perform app.log(v_admin, 'Activación de usuario', 'Usuarios', v_user.code,
      format('Activó a %s.', app.full_name(v_user)));
  end if;
  return app.user_json(v_user) || jsonb_build_object('pendingReassignments', v_pending);
end;
$$;

-- B4: sin recuperación por correo; el Administrador restablece la clave
create or replace function public.reset_user_password(p_token text, p_id uuid, p_new_password text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_user app.users;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  perform app.validate_password(p_new_password);
  update app.users
  set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
      must_change_password = true, failed_attempts = 0, locked_until = null, updated_at = now()
  where id = p_id and institution_id = v_admin.institution_id returning * into v_user;
  if v_user.id is null then
    perform app.not_found('Usuario no encontrado.');
  end if;
  delete from app.sessions where user_id = v_user.id;
  perform app.log(v_admin, 'Restablecimiento de contraseña', 'Usuarios', v_user.code,
    format('Restableció la contraseña de %s.', app.full_name(v_user)));
  return app.user_json(v_user);
end;
$$;

-- =====================================================================
-- RPC: Auditoría (solo Administrador)
-- =====================================================================
create or replace function public.list_audit(p_token text, p_limit integer default 2000) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  if v_user.role <> 'Administrador' then
    perform app.forbidden('Solo un Administrador puede consultar la auditoría.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'timestamp', a.created_at, 'userId', a.user_id, 'userName', a.user_label,
      'dni', a.dni, 'action', a.action, 'module', a.module,
      'entityId', a.entity_id, 'description', a.description) order by a.created_at desc, a.id desc)
    from (select * from app.audit_logs where institution_id = v_user.institution_id
          order by created_at desc, id desc
          limit least(greatest(coalesce(p_limit, 2000), 1), 5000)) a
  ), '[]'::jsonb);
end;
$$;

-- =====================================================================
-- RPC: Notificaciones
-- =====================================================================
create or replace function public.list_notifications(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token, false); -- automática: no cuenta como actividad
begin
  return jsonb_build_object(
    'unread', (select count(*) from app.notifications where user_id = v_user.id and read_at is null),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'incidentCode', n.incident_code, 'title', n.title, 'body', n.body,
        'read', n.read_at is not null, 'createdAt', n.created_at) order by n.created_at desc, n.id desc)
      from (select * from app.notifications where user_id = v_user.id
            order by created_at desc, id desc limit 30) n
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.mark_notifications_read(p_token text, p_ids bigint[] default null) returns void
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  update app.notifications set read_at = now()
  where user_id = v_user.id and read_at is null and (p_ids is null or id = any (p_ids));
end;
$$;

-- =====================================================================
-- Actas de resolución (RN-011)
-- =====================================================================

-- DNI parcialmente oculto para documentos impresos: 70****07
create or replace function app.mask_dni(p_dni text) returns text
language sql immutable set search_path = app, extensions, pg_temp as $$
  select case when p_dni is null then null else left(p_dni, 2) || '****' || right(p_dni, 2) end;
$$;

create or replace function app.person_json(p_id uuid) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select case when u.id is null then null else jsonb_build_object(
    'fullName', u.nombres || ' ' || u.apellidos, 'role', u.role, 'dni', app.mask_dni(u.dni)
  ) end
  from (select 1) d left join app.users u on u.id = p_id;
$$;

-- Contenido completo del acta: todo lo documentado sobre la incidencia
create or replace function app.acta_content(p_code text, p_kind text) returns jsonb
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  i app.incidents;
  v_res app.resolutions;
  v_clo app.closures;
begin
  select * into i from app.incidents where code = p_code;
  select * into v_res from app.resolutions where incident_code = p_code and not superseded order by id desc limit 1;
  select * into v_clo from app.closures where incident_code = p_code and not superseded order by id desc limit 1;

  return jsonb_build_object(
    'kind', p_kind,
    'incident', jsonb_build_object(
      'code', i.code, 'title', i.title, 'description', i.description,
      'category', i.category, 'priority', i.priority, 'status', i.status,
      'incidentDate', i.incident_date, 'location', i.location,
      'involvedPeople', i.involved_people, 'observations', i.observations,
      'registeredAt', i.registered_at),
    'reporter', app.person_json(i.reported_by),
    'responsible', app.person_json(i.responsible_id),
    'followUps', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', f.kind, 'previousStatus', f.previous_status, 'newStatus', f.new_status,
        'observation', f.observation, 'reason', f.reason,
        'responsible', app.person_json(f.responsible_id),
        'user', app.person_json(f.user_id), 'createdAt', f.created_at
      ) order by f.created_at, f.id)
      from app.follow_ups f where f.incident_code = p_code), '[]'::jsonb),
    'evidences', coalesce((
      select jsonb_agg(jsonb_build_object(
        'fileName', e.file_name, 'mimeType', e.mime_type, 'sizeBytes', e.size_bytes,
        'sha256', e.sha256,
        'evidenceType', e.evidence_type, 'description', e.description, 'status', e.status,
        'voidReason', e.void_reason, 'voidedAt', e.voided_at,
        'uploadedBy', app.person_json(e.uploaded_by), 'uploadedAt', e.uploaded_at
      ) order by e.uploaded_at, e.id)
      from app.evidences e where e.incident_code = p_code and e.status <> 'Pendiente'), '[]'::jsonb),
    'resolution', case when v_res.id is null then null else jsonb_build_object(
      'summary', v_res.summary, 'actionsTaken', v_res.actions_taken, 'result', v_res.result,
      'observations', v_res.observations, 'resolutionDate', v_res.resolution_date,
      'registeredBy', app.person_json(v_res.registered_by), 'registeredAt', v_res.registered_at) end,
    'closure', case when v_clo.id is null then null else jsonb_build_object(
      'observations', v_clo.observations, 'closedBy', app.person_json(v_clo.closed_by),
      'closedAt', v_clo.closed_at) end,
    'case', app.acta_case_json(i),
    'institution', app.acta_institution_json(i.institution_id),
    'metrics', jsonb_build_object(
      'hoursToResolve', case when v_res.id is null then null
        else round(extract(epoch from (v_res.registered_at - i.registered_at)) / 3600.0, 1) end,
      'hoursToClose', case when v_clo.id is null then null
        else round(extract(epoch from (v_clo.closed_at - i.registered_at)) / 3600.0, 1) end)
  );
end;
$$;

-- Emite una nueva acta y marca como reemplazadas las anteriores vigentes
create or replace function app.emit_acta(
  p_code text, p_kind text, p_user uuid, p_reason text default null, p_at timestamptz default now()
) returns app.actas
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_seq integer;
  v_content jsonb := app.acta_content(p_code, p_kind);
  v_hash text;
  v_acta app.actas;
  v_user app.users;
begin
  update app.actas
  set status = 'Reemplazada', replaced_at = p_at,
      replaced_reason = coalesce(p_reason, 'Reemplazada por una nueva versión del acta.')
  where incident_code = p_code and status = 'Vigente';

  select coalesce(max(seq), 0) + 1 into v_seq from app.actas where incident_code = p_code;
  v_hash := encode(extensions.digest(v_content::text, 'sha256'), 'hex');

  insert into app.actas (number, incident_code, seq, kind, content, content_hash, verification_code, issued_by, issued_at)
  values (
    -- Colegio ER (instalación original): ACT-2026-0001-01; los demás llevan su prefijo: ACT-SJB-2026-0001-01
    'ACT-' || case when p_code like 'ER-%' then substr(p_code, 4) else p_code end || '-' || lpad(v_seq::text, 2, '0'),
    p_code, v_seq, p_kind, v_content, v_hash,
    -- Código de verificación: 16 caracteres derivados de la huella + aleatorio (no adivinable)
    upper(regexp_replace(substr(encode(extensions.digest(v_hash || encode(extensions.gen_random_bytes(16), 'hex'), 'sha256'), 'hex'), 1, 16),
                         '(.{4})(?!$)', '\1-', 'g')),
    p_user, p_at)
  returning * into v_acta;

  select * into v_user from app.users where id = p_user;
  perform app.log(v_user, 'Emisión de acta', 'Actas', p_code,
    format('Acta %s (%s) emitida. Huella SHA-256: %s…', v_acta.number, p_kind, left(v_hash, 16)));
  return v_acta;
end;
$$;

-- Marca las actas vigentes como reemplazadas (reapertura)
create or replace function app.replace_actas(p_code text, p_reason text) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
begin
  update app.actas set status = 'Reemplazada', replaced_at = now(), replaced_reason = p_reason
  where incident_code = p_code and status = 'Vigente';
end;
$$;

create or replace function app.acta_meta_json(a app.actas) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'number', a.number, 'seq', a.seq, 'kind', a.kind, 'status', a.status,
    'issuedAt', a.issued_at, 'issuedBy', app.person_json(a.issued_by),
    'replacedAt', a.replaced_at, 'replacedReason', a.replaced_reason,
    'verificationCode', a.verification_code);
$$;

-- Versión resumida para el Estudiante: sin observaciones internas ni nombres de terceros
create or replace function app.acta_summary_content(c jsonb) returns jsonb
language sql immutable set search_path = app, extensions, pg_temp as $$
  select (c - 'case')
    || jsonb_build_object('incident', (c -> 'incident') - 'involvedPeople' - 'observations')
    || jsonb_build_object('followUps', coalesce((
         select jsonb_agg(jsonb_build_object(
           'kind', f -> 'kind', 'previousStatus', f -> 'previousStatus', 'newStatus', f -> 'newStatus',
           'createdAt', f -> 'createdAt', 'user', jsonb_build_object('role', f -> 'user' -> 'role')))
         from jsonb_array_elements(c -> 'followUps') f), '[]'::jsonb))
    || jsonb_build_object('evidences', coalesce((
         select jsonb_agg(jsonb_build_object(
           'fileName', e -> 'fileName', 'evidenceType', e -> 'evidenceType', 'status', e -> 'status',
           'uploadedAt', e -> 'uploadedAt'))
         from jsonb_array_elements(c -> 'evidences') e), '[]'::jsonb))
    || jsonb_build_object('resolution', case when c -> 'resolution' = 'null'::jsonb then 'null'::jsonb
         else (c -> 'resolution') - 'observations' end)
    || jsonb_build_object('closure', case when c -> 'closure' = 'null'::jsonb then 'null'::jsonb
         else (c -> 'closure') - 'observations' end);
$$;

create or replace function public.get_acta(p_token text, p_number text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_acta app.actas;
  v_summary boolean;
begin
  select * into v_acta from app.actas where number = upper(trim(coalesce(p_number, '')));
  if not found then
    perform app.not_found('No encontramos el acta solicitada o no tienes acceso a ella.');
  end if;
  perform app.get_incident_for(v_user, v_acta.incident_code); -- valida acceso (RN-010)

  v_summary := v_user.role = 'Estudiante';
  perform app.log(v_user, 'Consulta de acta', 'Actas', v_acta.incident_code,
    format('Consultó el acta %s (%s).', v_acta.number, case when v_summary then 'versión resumida' else 'versión completa' end));

  return app.acta_meta_json(v_acta) || jsonb_build_object(
    'incidentCode', v_acta.incident_code,
    'contentHash', v_acta.content_hash,
    'version', case when v_summary then 'Resumida' else 'Completa' end,
    -- Actas anteriores al multi-colegio no traen el encabezado: se usa el nombre actual del colegio
    'institutionName', coalesce(v_acta.content -> 'institution' ->> 'name',
                                (select s.name from app.institutions s where s.id = v_user.institution_id)),
    'content', case when v_summary then app.acta_summary_content(v_acta.content) else v_acta.content end);
end;
$$;

-- Verificación pública (sin sesión): confirma que un acta impresa es auténtica, sin exponer datos personales
create or replace function public.verify_acta(p_code text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_norm text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Fa-f]', '', 'g'));
  v_acta app.actas;
  v_newer text;
begin
  if length(v_norm) <> 16 then
    return jsonb_build_object('valid', false, 'message', 'El código debe tener 16 caracteres (por ejemplo 1A2B-3C4D-5E6F-7A8B).');
  end if;
  select * into v_acta from app.actas
  where verification_code = regexp_replace(v_norm, '(.{4})(?!$)', '\1-', 'g');
  if not found then
    return jsonb_build_object('valid', false, 'message', 'No existe un acta con ese código de verificación.');
  end if;
  select number into v_newer from app.actas
  where incident_code = v_acta.incident_code and status = 'Vigente' and number <> v_acta.number;

  insert into app.audit_logs (user_label, action, module, entity_id, description, institution_id)
  values ('Verificación pública', 'Verificación de acta', 'Actas', v_acta.incident_code,
          format('Se verificó el acta %s.', v_acta.number),
          (select institution_id from app.incidents where code = v_acta.incident_code));

  return jsonb_build_object(
    'valid', true,
    'number', v_acta.number,
    'incidentCode', v_acta.incident_code,
    -- Actas anteriores al multi-colegio no traen el encabezado: se usa el nombre actual del colegio
    'institution', coalesce(v_acta.content -> 'institution' ->> 'name',
                            (select s.name from app.incidents i join app.institutions s on s.id = i.institution_id
                             where i.code = v_acta.incident_code)),
    'kind', v_acta.kind,
    'status', v_acta.status,
    'issuedAt', v_acta.issued_at,
    'category', v_acta.content -> 'incident' ->> 'category',
    'resolutionDate', v_acta.content -> 'resolution' ->> 'resolutionDate',
    'closedAt', v_acta.content -> 'closure' ->> 'closedAt',
    'replacedAt', v_acta.replaced_at,
    'replacedReason', v_acta.replaced_reason,
    'currentNumber', v_newer,
    'hashPrefix', left(v_acta.content_hash, 16));
end;
$$;

-- Genera las actas que falten para incidencias ya resueltas o cerradas (instalaciones existentes y datos demo)
create or replace function app.backfill_actas() returns integer
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  r record;
  v_count integer := 0;
begin
  for r in
    select i.code, i.status, res.registered_by, res.registered_at, clo.closed_by, clo.closed_at
    from app.incidents i
    join lateral (select * from app.resolutions x where x.incident_code = i.code and not x.superseded
                  order by x.id desc limit 1) res on true
    left join lateral (select * from app.closures x where x.incident_code = i.code and not x.superseded
                       order by x.id desc limit 1) clo on true
    where i.status in ('Resuelto', 'Cerrado')
      and not exists (select 1 from app.actas a where a.incident_code = i.code)
    order by i.code
  loop
    perform app.emit_acta(r.code, 'Provisional', r.registered_by, null, r.registered_at);
    v_count := v_count + 1;
    if r.status = 'Cerrado' and r.closed_by is not null then
      perform app.emit_acta(r.code, 'Definitiva', r.closed_by, 'Reemplazada por el acta definitiva tras el cierre.', r.closed_at);
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- =====================================================================
-- Encuesta de satisfacción (RN-012)
-- =====================================================================

-- Cierre vigente de la incidencia (el último no reemplazado)
create or replace function app.current_closure(p_code text) returns app.closures
language sql stable set search_path = app, extensions, pg_temp as $$
  select * from app.closures where incident_code = p_code and not superseded order by id desc limit 1;
$$;

-- Estado de la encuesta del cierre vigente para el usuario:
-- 'Pendiente' | 'Respondida' | 'No aplica' (atendió o cerró su propia incidencia) | null (no corresponde)
create or replace function app.survey_state(u app.users, i app.incidents) returns text
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  c app.closures;
begin
  if i.status <> 'Cerrado' then
    return null;
  end if;
  c := app.current_closure(i.code);
  if c.id is null then
    return null;
  end if;
  if exists (select 1 from app.surveys s where s.closure_id = c.id) then
    return 'Respondida';
  end if;
  if i.reported_by = i.responsible_id or i.reported_by = c.closed_by then
    return 'No aplica';
  end if;
  if u.id = i.reported_by then
    return 'Pendiente';
  end if;
  return 'Pendiente de respuesta';
end;
$$;

create or replace function app.survey_response_json(s app.surveys) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'rating', s.rating, 'resolved', s.resolved, 'speedRating', s.speed_rating,
    'comment', s.comment, 'createdAt', s.created_at, 'user', app.user_ref(s.user_id));
$$;

-- Lo que ve cada usuario: quien registró y los gestores ven la respuesta; el resto, nada.
create or replace function app.survey_json(u app.users, i app.incidents) returns jsonb
language plpgsql stable set search_path = app, extensions, pg_temp as $$
declare
  v_state text := app.survey_state(u, i);
  v_resp app.surveys;
begin
  if v_state is null or not (app.is_manager(u) or u.id = i.reported_by) then
    return null;
  end if;
  select s.* into v_resp from app.surveys s
  where s.closure_id = (app.current_closure(i.code)).id;
  return jsonb_build_object(
    'status', case when v_state = 'Pendiente de respuesta' then 'Pendiente' else v_state end,
    'response', case when v_resp.id is null then null else app.survey_response_json(v_resp) end);
end;
$$;

create or replace function app.rating_field(p_data jsonb, p_key text) returns smallint
language plpgsql immutable set search_path = app, extensions, pg_temp as $$
begin
  return (p_data ->> p_key)::smallint;
exception when others then
  return null;
end;
$$;

create or replace function public.submit_survey(p_token text, p_code text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_rating smallint := app.rating_field(p_data, 'rating');
  v_speed smallint := app.rating_field(p_data, 'speedRating');
  v_resolved text := app.text_field(p_data, 'resolved');
  v_comment text := app.text_field(p_data, 'comment');
  v_survey app.surveys;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'survey',
    'Solo quien registró la incidencia puede responder la encuesta, una vez cerrada y una sola vez.');
  if v_rating is null or v_rating not between 1 and 5 then
    perform app.fail('Califica tu satisfacción general del 1 al 5.');
  end if;
  if v_resolved not in ('Sí', 'Parcialmente', 'No') then
    perform app.fail('Indica si se resolvió tu problema.');
  end if;
  if v_speed is null or v_speed not between 1 and 5 then
    perform app.fail('Califica la rapidez de la atención del 1 al 5.');
  end if;
  if length(v_comment) > 500 then
    perform app.fail('El comentario admite como máximo 500 caracteres.');
  end if;

  insert into app.surveys (incident_code, closure_id, user_id, rating, resolved, speed_rating, comment)
  values (v_inc.code, (app.current_closure(v_inc.code)).id, v_user.id, v_rating, v_resolved, v_speed, v_comment)
  returning * into v_survey;

  perform app.log(v_user, 'Respuesta de encuesta', 'Encuestas', v_inc.code,
    format('Satisfacción %s/5, rapidez %s/5, ¿resuelto?: %s.', v_rating, v_speed, v_resolved));

  -- Control de calidad: una atención mal evaluada se informa a los gestores para que actúen
  if v_rating <= 2 or v_resolved = 'No' then
    perform app.notify_managers(v_inc.code, 'Atención con baja satisfacción',
      format('%s: satisfacción %s/5, ¿resuelto?: %s. Revisa el caso.', v_inc.code, v_rating, v_resolved), v_user.id);
  end if;
  return app.survey_response_json(v_survey);
end;
$$;

-- =====================================================================
-- Tiempos de respuesta (RNF-001)
-- =====================================================================

-- Recibe un lote de mediciones del navegador (máx. 50). Las inválidas se ignoran.
create or replace function public.log_perf(p_token text, p_samples jsonb) returns integer
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token, false); -- automática: no cuenta como actividad
  v_count integer;
begin
  if jsonb_typeof(p_samples) <> 'array' then
    perform app.fail('Formato de mediciones inválido.');
  end if;
  if jsonb_array_length(p_samples) > 50 then
    perform app.fail('Se admiten como máximo 50 mediciones por envío.');
  end if;

  insert into app.perf_samples (fn, duration_ms, ok, role, device, institution_id)
  select x ->> 'fn', round((x ->> 'ms')::numeric)::integer, (x ->> 'ok')::boolean, v_user.role, x ->> 'device',
         v_user.institution_id
  from jsonb_array_elements(p_samples) x
  where jsonb_typeof(x) = 'object'
    and coalesce(x ->> 'fn', '') ~ '^[a-z_]{2,40}$'
    and coalesce(x ->> 'ms', '') ~ '^[0-9]+(\.[0-9]+)?$'
    and (x ->> 'ms')::numeric between 0 and 600000
    and x ->> 'ok' in ('true', 'false')
    and x ->> 'device' in ('Escritorio', 'Móvil');
  get diagnostics v_count = row_count;

  -- Retención: 90 días
  delete from app.perf_samples where created_at < now() - interval '90 days';
  return v_count;
end;
$$;

-- Estadísticas de rendimiento del servicio: solo la plataforma, sobre todos los colegios (sin datos personales)
create or replace function public.perf_stats(p_token text, p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 90);
  v_threshold integer := 3000;
begin
  perform app.require_platform(v_user);

  return (
    with s as (
      select * from app.perf_samples
      where created_at >= now() - make_interval(days => v_days)
    ),
    agg as (
      select
        count(*) as n,
        round(avg(duration_ms)) as avg_ms,
        round(percentile_cont(0.5) within group (order by duration_ms)) as p50,
        round(percentile_cont(0.95) within group (order by duration_ms)) as p95,
        max(duration_ms) as max_ms,
        round(100.0 * count(*) filter (where duration_ms <= v_threshold) / nullif(count(*), 0), 1) as under_pct,
        round(100.0 * count(*) filter (where not ok) / nullif(count(*), 0), 1) as error_pct
      from s
    )
    select jsonb_build_object(
      'days', v_days,
      'thresholdMs', v_threshold,
      'since', now() - make_interval(days => v_days),
      'overall', (select jsonb_build_object('count', n, 'avgMs', avg_ms, 'p50Ms', p50, 'p95Ms', p95,
                    'maxMs', max_ms, 'underThresholdPct', under_pct, 'errorPct', error_pct) from agg),
      'byOperation', coalesce((
        select jsonb_agg(row_to_json(o)::jsonb order by o."p95Ms" desc)
        from (
          select fn as "operation", count(*) as "count",
                 round(avg(duration_ms)) as "avgMs",
                 round(percentile_cont(0.5) within group (order by duration_ms)) as "p50Ms",
                 round(percentile_cont(0.95) within group (order by duration_ms)) as "p95Ms",
                 max(duration_ms) as "maxMs",
                 round(100.0 * count(*) filter (where duration_ms <= v_threshold) / count(*), 1) as "underThresholdPct",
                 round(100.0 * count(*) filter (where not ok) / count(*), 1) as "errorPct"
          from s group by fn
        ) o), '[]'::jsonb),
      'byDevice', coalesce((
        select jsonb_agg(row_to_json(d)::jsonb order by d."device")
        from (
          select device as "device", count(*) as "count",
                 round(avg(duration_ms)) as "avgMs",
                 round(percentile_cont(0.95) within group (order by duration_ms)) as "p95Ms",
                 round(100.0 * count(*) filter (where duration_ms <= v_threshold) / count(*), 1) as "underThresholdPct"
          from s group by device
        ) d), '[]'::jsonb)
    )
  );
end;
$$;

-- =====================================================================
-- Panel de calidad: tiempos de resolución, calidad de datos y satisfacción
-- =====================================================================

-- Metas de resolución por prioridad (horas). Documentadas en el informe de calidad.
create or replace function app.target_hours(p_priority text) returns integer
language sql immutable set search_path = app, extensions, pg_temp as $$
  select case p_priority when 'Crítica' then 24 when 'Alta' then 72 when 'Media' then 168 else 360 end;
$$;

create or replace function public.quality_stats(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  -- Colegio: solo el suyo. Plataforma: todos los colegios, en cifras y sin códigos de incidencia.
  v_inst uuid := v_user.institution_id;
  v_platform boolean := v_user.role = 'Plataforma';
  v_checks jsonb;
begin
  if not (app.is_manager(v_user) or v_platform) then
    perform app.forbidden('Solo Orientación o Administración puede ver las métricas de calidad.');
  end if;

  -- ---------------- Calidad de datos (Fase 10) ----------------
  with inc as (select * from app.incidents where v_platform or institution_id = v_inst),
  open_inc as (select * from inc where status not in ('Resuelto', 'Cerrado', 'Descartado')),
  checks(ord, dimension, name, severity, total, codes) as (
    select 1, 'Integridad', 'Resueltas o cerradas sin resolución registrada', 'error',
           (select count(*) from inc where status in ('Resuelto', 'Cerrado')),
           array(select code from inc i where status in ('Resuelto', 'Cerrado')
                 and not exists (select 1 from app.resolutions r where r.incident_code = i.code and not r.superseded) order by code)
    union all
    select 2, 'Integridad', 'Cerradas sin cierre registrado', 'error',
           (select count(*) from inc where status = 'Cerrado'),
           array(select code from inc i where status = 'Cerrado'
                 and not exists (select 1 from app.closures c where c.incident_code = i.code and not c.superseded) order by code)
    union all
    select 3, 'Integridad', 'Resueltas o cerradas sin acta vigente (RN-011)', 'error',
           (select count(*) from inc where status in ('Resuelto', 'Cerrado')),
           array(select code from inc i where status in ('Resuelto', 'Cerrado')
                 and not exists (select 1 from app.actas a where a.incident_code = i.code and a.status = 'Vigente') order by code)
    union all
    select 4, 'Consistencia', 'Asignadas o en atención sin responsable', 'error',
           (select count(*) from inc where status in ('Asignado', 'En atención')),
           array(select code from inc where status in ('Asignado', 'En atención') and responsible_id is null order by code)
    union all
    select 5, 'Consistencia', 'Fecha del hecho posterior a la fecha de registro', 'error',
           (select count(*) from inc),
           array(select code from inc where incident_date > (registered_at at time zone 'America/Lima')::date order by code)
    union all
    select 6, 'Consistencia', 'Abiertas con responsable inactivo', 'warning',
           (select count(*) from open_inc where responsible_id is not null),
           array(select o.code from open_inc o join app.users u on u.id = o.responsible_id
                 where u.status <> 'Activo' order by o.code)
    union all
    select 7, 'Unicidad', 'Posibles duplicados (mismo título y categoría en 7 días)', 'warning',
           (select count(*) from inc),
           array(select distinct a.code from inc a join inc b
                   on a.code <> b.code and a.category = b.category
                  and lower(trim(a.title)) = lower(trim(b.title))
                  and abs(extract(epoch from (a.registered_at - b.registered_at))) <= 7 * 86400
                 order by a.code)
    union all
    select 8, 'Actualización', 'Abiertas sin movimiento en más de 7 días', 'warning',
           (select count(*) from open_inc),
           array(select code from open_inc where updated_at < now() - interval '7 days' order by code)
    union all
    select 9, 'Completitud', 'Sin personas involucradas registradas', 'info',
           (select count(*) from inc),
           array(select code from inc where trim(involved_people) = '' order by code)
    -- Cumplimiento del D.S. 021-2026-MINEDU y de la R.M. 383-2025-MINEDU
    union all
    select 10, 'Cumplimiento normativo', 'Asignadas sin registro formal del incidente (8.2)', 'warning',
           (select count(*) from inc where status in ('Asignado', 'En atención', 'Resuelto', 'Cerrado')),
           array(select code from inc where status in ('Asignado', 'En atención', 'Resuelto', 'Cerrado')
                 and formal_registered_at is null order by code)
    union all
    select 11, 'Cumplimiento normativo', 'Faltas graves no comunicadas a Dirección dentro de 24 h', 'warning',
           (select count(*) from inc where severity in ('Grave', 'Muy grave')),
           array(select code from inc where severity in ('Grave', 'Muy grave')
                 and (director_notified_at is null or app.director_late(inc)) order by code)
    union all
    select 12, 'Cumplimiento normativo', 'Medidas decididas sin la versión previa del estudiante', 'error',
           (select count(distinct m.incident_code) from app.case_measures m join inc on inc.code = m.incident_code),
           array(select distinct m.incident_code from app.case_measures m
                 join inc on inc.code = m.incident_code
                 join app.case_participants p on p.id = m.participant_id
                 where p.statement_status = 'Pendiente' or p.statement_at > m.decided_at order by 1)
    union all
    select 13, 'Cumplimiento normativo', 'Casos de violencia sin código SíseVe', 'warning',
           (select count(*) from inc where regime in ('Violencia', 'Disciplina y violencia') and status <> 'Descartado'),
           array(select code from inc where regime in ('Violencia', 'Disciplina y violencia') and status <> 'Descartado'
                 and siseve_code is null order by code)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'dimension', dimension, 'check', name, 'severity', severity,
           'total', total, 'affected', cardinality(codes),
           'okPct', case when total = 0 then 100 else round(100.0 * (total - cardinality(codes)) / total, 1) end,
           'codes', case when v_platform then '[]'::jsonb else to_jsonb(codes[1:10]) end) order by ord), '[]'::jsonb)
  into v_checks
  from checks;

  return jsonb_build_object(
    'generatedAt', now(),
    'totals', (select jsonb_build_object(
        'incidents', count(*),
        'open', count(*) filter (where status not in ('Resuelto', 'Cerrado', 'Descartado')),
        'resolved', count(*) filter (where status = 'Resuelto'),
        'closed', count(*) filter (where status = 'Cerrado'),
        'discarded', count(*) filter (where status = 'Descartado'))
      from app.incidents where v_platform or institution_id = v_inst),

    -- ---------------- Tiempos de resolución por prioridad ----------------
    -- Desde el registro original hasta la resolución / cierre vigentes (los reabiertos cuentan completo).
    'resolution', (
      with t as (
        select i.code, i.priority, i.status, i.registered_at,
               app.target_hours(i.priority) as target,
               extract(epoch from (r.registered_at - i.registered_at)) / 3600.0 as h_res,
               extract(epoch from (c.closed_at - i.registered_at)) / 3600.0 as h_clo,
               extract(epoch from (now() - i.registered_at)) / 3600.0 as age
        from app.incidents i
        left join lateral (select x.registered_at from app.resolutions x
                           where x.incident_code = i.code and not x.superseded order by x.id desc limit 1) r on true
        left join lateral (select x.closed_at from app.closures x
                           where x.incident_code = i.code and not x.superseded order by x.id desc limit 1) c on true
        where i.status <> 'Descartado' and (v_platform or i.institution_id = v_inst)
      ),
      p(priority, ord) as (values ('Crítica', 1), ('Alta', 2), ('Media', 3), ('Baja', 4))
      select jsonb_build_object(
        'withinTargetPct', (select round(100.0 * count(*) filter (where h_res <= target)
                                   / nullif(count(*) filter (where h_res is not null), 0), 1) from t),
        'byPriority', jsonb_agg((
          select jsonb_build_object(
            'priority', p.priority,
            'targetHours', app.target_hours(p.priority),
            'resolved', count(*) filter (where h_res is not null),
            'avgHoursToResolve', round(avg(h_res)::numeric, 1),
            'medianHoursToResolve', round((percentile_cont(0.5) within group (order by h_res))::numeric, 1),
            'withinTargetPct', round(100.0 * count(*) filter (where h_res <= target)
                                     / nullif(count(*) filter (where h_res is not null), 0), 1),
            'closed', count(*) filter (where h_clo is not null),
            'avgHoursToClose', round(avg(h_clo)::numeric, 1),
            'medianHoursToClose', round((percentile_cont(0.5) within group (order by h_clo))::numeric, 1),
            'open', count(*) filter (where status not in ('Resuelto', 'Cerrado')),
            'overdueOpen', count(*) filter (where status not in ('Resuelto', 'Cerrado') and age > target),
            'overdueCodes', case when v_platform then '[]'::jsonb else coalesce(to_jsonb(array_agg(code order by registered_at)
                              filter (where status not in ('Resuelto', 'Cerrado') and age > target)), '[]'::jsonb) end)
          from t where t.priority = p.priority) order by p.ord)
      )
      from p
    ),

    -- ---------------- Calidad de datos ----------------
    'dataQuality', jsonb_build_object(
      'score', (select round(avg((c ->> 'okPct')::numeric), 1) from jsonb_array_elements(v_checks) c
                where c ->> 'severity' in ('error', 'warning')),
      'checks', v_checks),

    -- ---------------- Satisfacción (RN-012) ----------------
    'satisfaction', (
      with s as (select x.* from app.surveys x join app.incidents i on i.code = x.incident_code
                 where v_platform or i.institution_id = v_inst),
      eligible as (
        select i.code, c.id as closure_id from app.incidents i
        join lateral (select * from app.closures x where x.incident_code = i.code and not x.superseded
                      order by x.id desc limit 1) c on true
        where i.status = 'Cerrado' and (v_platform or i.institution_id = v_inst)
          and i.reported_by is distinct from i.responsible_id
          and i.reported_by <> c.closed_by
      )
      select jsonb_build_object(
        'responses', (select count(*) from s),
        'pending', (select count(*) from eligible e
                    where not exists (select 1 from app.surveys x where x.closure_id = e.closure_id)),
        'avgRating', (select round(avg(rating), 2) from s),
        'csatPct', (select round(100.0 * count(*) filter (where rating >= 4) / nullif(count(*), 0), 1) from s),
        'avgSpeed', (select round(avg(speed_rating), 2) from s),
        'lowCount', (select count(*) from s where rating <= 2 or resolved = 'No'),
        'resolved', jsonb_build_object(
          'Sí', (select count(*) from s where resolved = 'Sí'),
          'Parcialmente', (select count(*) from s where resolved = 'Parcialmente'),
          'No', (select count(*) from s where resolved = 'No')),
        'ratingDistribution', (select jsonb_agg(jsonb_build_object(
                                 'rating', g, 'count', (select count(*) from s where rating = g)) order by g)
                               from generate_series(1, 5) g))
    )
  );
end;
$$;

-- =====================================================================
-- Reportes (Orientación / Administración)
-- Una fila por incidencia con todo lo necesario para los reportes:
-- tiempos frente a la meta, vencimiento, acta vigente y satisfacción.
-- =====================================================================
create or replace function public.report_incidents(p_token text, p_from date default null, p_to date default null)
returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  if not app.is_manager(v_user) then
    perform app.forbidden('Solo Orientación o Administración puede ver los reportes.');
  end if;
  if p_from is not null and p_to is not null and p_from > p_to then
    perform app.fail('La fecha inicial no puede ser posterior a la fecha final.');
  end if;

  perform app.log(v_user, 'Consulta de reporte', 'Reportes', '',
    format('Periodo: %s a %s.', coalesce(to_char(p_from, 'DD/MM/YYYY'), 'inicio'), coalesce(to_char(p_to, 'DD/MM/YYYY'), 'hoy')));

  return coalesce((
    select jsonb_agg(x.row order by x.registered_at desc)
    from (
      select i.registered_at, jsonb_build_object(
        'code', i.code, 'title', i.title, 'category', i.category, 'priority', i.priority, 'status', i.status,
        'location', i.location, 'incidentDate', i.incident_date, 'registeredAt', i.registered_at, 'updatedAt', i.updated_at,
        'reporter', app.user_ref(i.reported_by), 'responsible', app.user_ref(i.responsible_id),
        'pendingReassignment', i.pending_reassignment,
        'targetHours', app.target_hours(i.priority),
        'resolvedAt', r.registered_at,
        'closedAt', c.closed_at,
        'hoursToResolve', round((extract(epoch from (r.registered_at - i.registered_at)) / 3600.0)::numeric, 1),
        'hoursToClose', round((extract(epoch from (c.closed_at - i.registered_at)) / 3600.0)::numeric, 1),
        'ageHours', round((extract(epoch from (now() - i.registered_at)) / 3600.0)::numeric, 1),
        'acta', (select jsonb_build_object('number', a.number, 'kind', a.kind)
                 from app.actas a where a.incident_code = i.code and a.status = 'Vigente'
                 order by a.seq desc limit 1),
        'surveyRating', (select s.rating from app.surveys s where s.closure_id = c.id)
      ) as row
      from app.incidents i
      left join lateral (select x.registered_at from app.resolutions x
                         where x.incident_code = i.code and not x.superseded order by x.id desc limit 1) r on true
      left join lateral (select x.id, x.closed_at from app.closures x
                         where x.incident_code = i.code and not x.superseded order by x.id desc limit 1) c on true
      where i.institution_id = v_user.institution_id
        and (p_from is null or (i.registered_at at time zone 'America/Lima')::date >= p_from)
        and (p_to is null or (i.registered_at at time zone 'America/Lima')::date <= p_to)
    ) x
  ), '[]'::jsonb);
end;
$$;

-- =====================================================================
-- Registro formal y convivencia escolar
-- D.S. 021-2026-MINEDU (anexo 8.2, 9.1 y IX), R.M. 383-2025-MINEDU y Ley 29719.
--   · Cualquier usuario puede REPORTAR un hecho.
--   · El REGISTRO FORMAL lo hace el personal (Docente, Orientador o Administrador).
--   · Administrador = Dirección: recibe las faltas graves y decide sus medidas.
-- =====================================================================

create or replace function app.is_staff(u app.users) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select u.role in ('Docente', 'Orientador', 'Administrador');
$$;

-- Personal que puede documentar el caso: lo ve, y la incidencia sigue abierta
create or replace function app.can_manage_case(u app.users, i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select app.is_staff(u) and app.can_view(u, i) and i.status not in ('Cerrado', 'Descartado');
$$;

create or replace function app.has_discipline(i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select i.regime in ('Disciplina', 'Disciplina y violencia');
$$;

create or replace function app.has_violence(i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select i.regime in ('Violencia', 'Disciplina y violencia');
$$;

-- Falta grave o muy grave sin constancia de que Dirección tomó conocimiento
create or replace function app.director_pending(i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select coalesce(i.severity in ('Grave', 'Muy grave'), false) and i.director_ack_at is null
         and i.status not in ('Cerrado', 'Descartado');
$$;

-- Comunicación a Dirección fuera de las 24 h desde que la institución conoció el hecho (8.2)
create or replace function app.director_late(i app.incidents) returns boolean
language sql immutable set search_path = app, extensions, pg_temp as $$
  select case when i.director_notified_at is null then null
              else i.director_notified_at > i.registered_at + interval '24 hours' end;
$$;

-- Indicadores del caso para listados (solo personal)
create or replace function app.case_flags_json(i app.incidents) returns jsonb
language sql immutable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'regime', i.regime,
    'severity', i.severity,
    'formalRegistered', i.formal_registered_at is not null,
    'directorPending', app.director_pending(i));
$$;

create or replace function app.parse_time(p_value text) returns time
language plpgsql immutable set search_path = app, extensions, pg_temp as $$
begin
  if p_value is null or p_value !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
    return null;
  end if;
  return p_value::time;
end;
$$;

create or replace function app.parse_date(p_value text) returns date
language plpgsql immutable set search_path = app, extensions, pg_temp as $$
begin
  return p_value::date;
exception when others then
  return null;
end;
$$;

-- Aplica los datos del registro formal (8.2). La primera vez fija quién y cuándo lo hizo.
create or replace function app.apply_formal(u app.users, i app.incidents, p_data jsonb) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  v_regime text := app.text_field(p_data, 'regime');
  v_time time := app.parse_time(app.text_field(p_data, 'incidentTime'));
  v_actions text := app.text_field(p_data, 'immediateActions');
  v_first boolean := i.formal_registered_at is null;
begin
  if not app.is_staff(u) then
    perform app.forbidden('El registro formal lo realiza el personal de la institución (D.S. 021-2026-MINEDU, 8.2).');
  end if;
  if v_regime not in ('Ninguno', 'Disciplina', 'Violencia', 'Disciplina y violencia') then
    perform app.fail('Selecciona el régimen aplicable.');
  end if;
  if v_time is null then
    perform app.fail('Indica la hora del hecho (HH:MM).');
  end if;
  if i.incident_date = (now() at time zone 'America/Lima')::date
     and v_time > (now() at time zone 'America/Lima')::time then
    perform app.fail('La hora del hecho no puede ser futura.');
  end if;
  if v_actions = '' then
    perform app.fail('Describe las acciones inmediatas adoptadas (o indica que no fueron necesarias).');
  end if;
  if length(v_actions) > 1000 then
    perform app.fail('Las acciones inmediatas admiten como máximo 1000 caracteres.');
  end if;
  if coalesce((p_data ->> 'objective')::boolean, false) is not true then
    perform app.fail('Confirma que la descripción es objetiva: sin calificativos, diagnósticos ni conclusiones sobre responsabilidad.');
  end if;

  update app.incidents set
    regime = v_regime,
    incident_time = v_time,
    immediate_actions = v_actions,
    formal_registered_by = coalesce(formal_registered_by, u.id),
    formal_registered_at = coalesce(formal_registered_at, now()),
    updated_at = now()
  where code = i.code;

  perform app.add_follow_up(i.code, 'Registro formal', i.status, i.status,
    case when v_first then 'Registro formal del incidente. Régimen: ' || v_regime || '.'
         else 'Actualizó el registro formal. Régimen: ' || v_regime || '.' end,
    null, null, u.id);
  perform app.log(u, case when v_first then 'Registro formal' else 'Edición de registro formal' end,
    'Convivencia', i.code, 'Régimen: ' || v_regime || '.');
end;
$$;

-- Notifica a Dirección (Administradores activos) una falta grave o muy grave
create or replace function app.notify_director(i app.incidents, p_severity text, p_actor uuid) returns void
language plpgsql set search_path = app, extensions, pg_temp as $$
declare
  r record;
begin
  for r in select id from app.users
           where role = 'Administrador' and status = 'Activo' and id <> p_actor and institution_id = i.institution_id loop
    perform app.notify(r.id, i.code, format('Falta %s: comunicación a Dirección', lower(p_severity)),
                       format('%s: %s. Confirma que tomaste conocimiento.', i.code, i.title), p_actor);
  end loop;
end;
$$;

-- Datos del caso que no son el registro formal: estudiantes, medidas, reuniones y derivaciones
create or replace function app.case_json(u app.users, i app.incidents) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'regime', i.regime,
    'incidentTime', to_char(i.incident_time, 'HH24:MI'),
    'immediateActions', i.immediate_actions,
    'formalRegisteredBy', app.user_ref(i.formal_registered_by),
    'formalRegisteredAt', i.formal_registered_at,
    'severity', i.severity,
    'directorNotifiedAt', i.director_notified_at,
    'directorLate', app.director_late(i),
    'directorAckBy', app.user_ref(i.director_ack_by),
    'directorAckAt', i.director_ack_at,
    'violenceType', i.violence_type,
    'violenceModality', i.violence_modality,
    'siseveCode', i.siseve_code,
    'bookFolio', i.book_folio,
    'canManage', app.can_manage_case(u, i),
    'canDecideSevere', u.role = 'Administrador',
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'role', p.role, 'fullName', p.full_name, 'dni', p.dni, 'gradeSection', p.grade_section,
        'statement', p.statement, 'statementStatus', p.statement_status, 'statementBy', p.statement_by,
        'statementAt', p.statement_at, 'createdAt', p.created_at) order by p.id)
      from app.case_participants p where p.incident_code = i.code), '[]'::jsonb),
    'measures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'participantId', m.participant_id, 'participantName', p.full_name,
        'kind', m.kind, 'description', m.description, 'isSeparation', m.is_separation,
        'decidedBy', app.user_ref(m.decided_by), 'decidedAt', m.decided_at) order by m.id)
      from app.case_measures m join app.case_participants p on p.id = m.participant_id
      where m.incident_code = i.code), '[]'::jsonb),
    'meetings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'meetingDate', m.meeting_date, 'attendees', m.attendees, 'agreements', m.agreements,
        'signatureStatus', m.signature_status, 'notes', m.notes,
        'createdBy', app.user_ref(m.created_by), 'createdAt', m.created_at) order by m.meeting_date, m.id)
      from app.case_meetings m where m.incident_code = i.code), '[]'::jsonb),
    'referrals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'entity', r.entity, 'officeNumber', r.office_number, 'referralDate', r.referral_date,
        'notes', r.notes, 'createdBy', app.user_ref(r.created_by), 'createdAt', r.created_at)
        order by r.referral_date, r.id)
      from app.case_referrals r where r.incident_code = i.code), '[]'::jsonb)
  );
$$;

-- Registro formal y caso de convivencia tal como quedan en el acta (copia fija)
create or replace function app.acta_case_json(i app.incidents) returns jsonb
language sql stable set search_path = app, extensions, pg_temp as $$
  select jsonb_build_object(
    'regime', i.regime,
    'incidentTime', to_char(i.incident_time, 'HH24:MI'),
    'immediateActions', i.immediate_actions,
    'formalRegisteredBy', app.person_json(i.formal_registered_by),
    'formalRegisteredAt', i.formal_registered_at,
    'severity', i.severity,
    'directorNotifiedAt', i.director_notified_at,
    'directorLate', app.director_late(i),
    'directorAckBy', app.person_json(i.director_ack_by),
    'directorAckAt', i.director_ack_at,
    'violenceType', i.violence_type,
    'violenceModality', i.violence_modality,
    'siseveCode', i.siseve_code,
    'bookFolio', i.book_folio,
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'role', p.role, 'fullName', p.full_name, 'dni', p.dni, 'gradeSection', p.grade_section,
        'statement', p.statement, 'statementStatus', p.statement_status, 'statementBy', p.statement_by,
        'statementAt', p.statement_at) order by p.id)
      from app.case_participants p where p.incident_code = i.code), '[]'::jsonb),
    'measures', coalesce((
      select jsonb_agg(jsonb_build_object(
        'participantId', m.participant_id, 'kind', m.kind, 'description', m.description,
        'isSeparation', m.is_separation, 'decidedBy', app.person_json(m.decided_by), 'decidedAt', m.decided_at)
        order by m.id)
      from app.case_measures m where m.incident_code = i.code), '[]'::jsonb),
    'meetings', coalesce((
      select jsonb_agg(jsonb_build_object(
        'meetingDate', m.meeting_date, 'attendees', m.attendees, 'agreements', m.agreements,
        'signatureStatus', m.signature_status, 'notes', m.notes) order by m.meeting_date, m.id)
      from app.case_meetings m where m.incident_code = i.code), '[]'::jsonb),
    'referrals', coalesce((
      select jsonb_agg(jsonb_build_object(
        'entity', r.entity, 'officeNumber', r.office_number, 'referralDate', r.referral_date, 'notes', r.notes)
        order by r.referral_date, r.id)
      from app.case_referrals r where r.incident_code = i.code), '[]'::jsonb)
  );
$$;

-- RPC: registro formal del incidente (8.2)
create or replace function public.register_formal(p_token text, p_code text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'formal',
    'El registro formal lo realiza el personal de la institución, mientras la incidencia esté abierta.');
  perform app.apply_formal(v_user, v_inc, coalesce(p_data, '{}'::jsonb));
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- RPC: calificación de la falta y datos del protocolo de violencia
create or replace function public.update_case(p_token text, p_code text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
  v_severity text;
  v_changes text[] := '{}';
  v_value text;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'case',
    'Solo el personal que atiende el caso puede documentarlo, mientras la incidencia esté abierta.');
  if v_inc.formal_registered_at is null then
    perform app.fail('Primero completa el registro formal del incidente.');
  end if;

  if v_data ? 'severity' then
    v_severity := nullif(app.text_field(v_data, 'severity'), '');
    if not app.has_discipline(v_inc) then
      perform app.fail('La calificación de la falta solo corresponde al régimen disciplinario.');
    end if;
    if v_severity is null or v_severity not in ('Leve', 'Grave', 'Muy grave') then
      perform app.fail('Selecciona la gravedad de la falta: Leve, Grave o Muy grave.');
    end if;
    if v_inc.severity in ('Grave', 'Muy grave') and v_severity = 'Leve'
       and exists (select 1 from app.case_measures where incident_code = v_inc.code) and v_user.role <> 'Administrador' then
      perform app.forbidden('Solo Dirección puede recalificar como leve una falta grave con medidas registradas.');
    end if;
    if v_severity is distinct from v_inc.severity then
      update app.incidents set severity = v_severity,
        director_notified_at = case when v_severity in ('Grave', 'Muy grave') then coalesce(director_notified_at, now())
                                    else director_notified_at end
      where code = v_inc.code;
      v_changes := v_changes || ('gravedad: ' || v_severity);
      if v_severity in ('Grave', 'Muy grave') and v_inc.director_notified_at is null then
        perform app.notify_director(v_inc, v_severity, v_user.id);
        if v_user.role = 'Administrador' then
          update app.incidents set director_ack_by = v_user.id, director_ack_at = now() where code = v_inc.code;
        end if;
      end if;
    end if;
  end if;

  if v_data ?| array['violenceType', 'violenceModality', 'siseveCode', 'bookFolio'] and not app.has_violence(v_inc) then
    perform app.fail('Los datos del protocolo solo corresponden a casos de violencia escolar.');
  end if;
  if v_data ? 'violenceType' then
    v_value := nullif(app.text_field(v_data, 'violenceType'), '');
    if v_value is not null and v_value not in ('Física', 'Psicológica', 'Sexual') then
      perform app.fail('Selecciona un tipo de violencia válido.');
    end if;
    if v_value is distinct from v_inc.violence_type then
      update app.incidents set violence_type = v_value where code = v_inc.code;
      v_changes := v_changes || ('tipo de violencia: ' || coalesce(v_value, 'sin dato'));
    end if;
  end if;
  if v_data ? 'violenceModality' then
    v_value := nullif(app.text_field(v_data, 'violenceModality'), '');
    if v_value is not null and v_value not in ('Entre estudiantes', 'Del personal de la IE hacia estudiantes') then
      perform app.fail('Selecciona una modalidad válida.');
    end if;
    if v_value is distinct from v_inc.violence_modality then
      update app.incidents set violence_modality = v_value where code = v_inc.code;
      v_changes := v_changes || ('modalidad: ' || coalesce(v_value, 'sin dato'));
    end if;
  end if;
  if v_data ? 'siseveCode' then
    v_value := nullif(app.text_field(v_data, 'siseveCode'), '');
    if length(v_value) > 40 then
      perform app.fail('El código SíseVe admite como máximo 40 caracteres.');
    end if;
    if v_value is distinct from v_inc.siseve_code then
      update app.incidents set siseve_code = v_value where code = v_inc.code;
      v_changes := v_changes || ('código SíseVe: ' || coalesce(v_value, 'sin dato'));
    end if;
  end if;
  if v_data ? 'bookFolio' then
    v_value := nullif(app.text_field(v_data, 'bookFolio'), '');
    if length(v_value) > 40 then
      perform app.fail('El folio admite como máximo 40 caracteres.');
    end if;
    if v_value is distinct from v_inc.book_folio then
      update app.incidents set book_folio = v_value where code = v_inc.code;
      v_changes := v_changes || ('folio del Libro de Registro: ' || coalesce(v_value, 'sin dato'));
    end if;
  end if;

  if cardinality(v_changes) = 0 then
    perform app.fail('No hay cambios para guardar.');
  end if;
  update app.incidents set updated_at = now() where code = v_inc.code;
  perform app.add_follow_up(v_inc.code, 'Convivencia', v_inc.status, v_inc.status,
    'Actualizó ' || array_to_string(v_changes, '; ') || '.', null, null, v_user.id);
  perform app.log(v_user, 'Datos del caso', 'Convivencia', v_inc.code, array_to_string(v_changes, '; '));
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- RPC: Dirección deja constancia de que tomó conocimiento de la falta grave
create or replace function public.acknowledge_director(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'acknowledge',
    'Solo Dirección (Administrador) confirma la comunicación de faltas graves o muy graves.');
  update app.incidents set director_ack_by = v_user.id, director_ack_at = now(), updated_at = now()
  where code = v_inc.code;
  perform app.add_follow_up(v_inc.code, 'Convivencia', v_inc.status, v_inc.status,
    format('Dirección tomó conocimiento de la falta %s.', lower(v_inc.severity)), null, null, v_user.id);
  perform app.log(v_user, 'Comunicación a Dirección', 'Convivencia', v_inc.code,
    format('Tomó conocimiento de la falta %s.', lower(v_inc.severity)));
  if v_inc.responsible_id is not null and v_inc.responsible_id <> v_user.id then
    perform app.notify(v_inc.responsible_id, v_inc.code, 'Dirección tomó conocimiento del caso',
                       format('%s: %s', v_inc.code, v_inc.title), v_user.id);
  end if;
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- RPC: agrega o actualiza un registro del caso.
--   p_kind: participant | measure | meeting | referral; p_data.id presente = actualizar
create or replace function public.case_save(p_token text, p_code text, p_kind text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
  v_id bigint;
  v_text text;
  v_date date;
  v_participant app.case_participants;
  v_label text;
  v_today date := (now() at time zone 'America/Lima')::date;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'case',
    'Solo el personal que atiende el caso puede documentarlo, mientras la incidencia esté abierta.');
  if v_inc.formal_registered_at is null then
    perform app.fail('Primero completa el registro formal del incidente.');
  end if;
  if v_inc.regime = 'Ninguno' then
    perform app.fail('Esta incidencia no está en el régimen disciplinario ni de violencia escolar.');
  end if;
  begin
    v_id := nullif(v_data ->> 'id', '')::bigint;
  exception when others then
    perform app.fail('Identificador inválido.');
  end;

  if p_kind = 'participant' then
    if app.text_field(v_data, 'role') not in ('Estudiante afectado', 'Estudiante involucrado', 'Testigo') then
      perform app.fail('Selecciona el rol de la persona: estudiante afectado, estudiante señalado o testigo.');
    end if;
    if length(app.text_field(v_data, 'fullName')) not between 3 and 120 then
      perform app.fail('Ingresa los nombres y apellidos (de 3 a 120 caracteres).');
    end if;
    if app.text_field(v_data, 'dni') <> '' and app.text_field(v_data, 'dni') !~ '^[0-9]{8}$' then
      perform app.fail('El DNI debe tener 8 dígitos.');
    end if;
    if length(app.text_field(v_data, 'gradeSection')) > 40 then
      perform app.fail('Grado y sección admite como máximo 40 caracteres.');
    end if;
    if app.text_field(v_data, 'statementStatus') not in ('Pendiente', 'Registrada', 'Se abstuvo') then
      perform app.fail('Indica el estado de la versión de los hechos.');
    end if;
    if app.text_field(v_data, 'statementStatus') = 'Registrada' then
      if app.text_field(v_data, 'statement') = '' then
        perform app.fail('Escribe la versión de los hechos tal como fue expresada.');
      end if;
      if app.text_field(v_data, 'statementBy') not in ('Estudiante', 'Padre, madre o apoderado') then
        perform app.fail('Indica quién brindó la versión: el estudiante o su padre, madre o apoderado.');
      end if;
    end if;
    if length(app.text_field(v_data, 'statement')) > 2000 then
      perform app.fail('La versión de los hechos admite como máximo 2000 caracteres.');
    end if;

    if v_id is null then
      insert into app.case_participants (incident_code, role, full_name, dni, grade_section, statement,
                                         statement_status, statement_by, statement_at, created_by)
      values (v_inc.code, app.text_field(v_data, 'role'), app.text_field(v_data, 'fullName'),
              nullif(app.text_field(v_data, 'dni'), ''), app.text_field(v_data, 'gradeSection'),
              case when app.text_field(v_data, 'statementStatus') = 'Registrada' then app.text_field(v_data, 'statement') else '' end,
              app.text_field(v_data, 'statementStatus'),
              case when app.text_field(v_data, 'statementStatus') = 'Registrada' then app.text_field(v_data, 'statementBy') end,
              case when app.text_field(v_data, 'statementStatus') <> 'Pendiente' then now() end,
              v_user.id)
      returning id into v_id;
      v_label := format('Agregó a una persona (%s).', lower(app.participant_role_label(app.text_field(v_data, 'role'))));
    else
      select * into v_participant from app.case_participants where id = v_id and incident_code = v_inc.code;
      if not found then
        perform app.not_found('No encontramos a la persona indicada en este caso.');
      end if;
      update app.case_participants set
        role = app.text_field(v_data, 'role'),
        full_name = app.text_field(v_data, 'fullName'),
        dni = nullif(app.text_field(v_data, 'dni'), ''),
        grade_section = app.text_field(v_data, 'gradeSection'),
        statement = case when app.text_field(v_data, 'statementStatus') = 'Registrada' then app.text_field(v_data, 'statement') else '' end,
        statement_status = app.text_field(v_data, 'statementStatus'),
        statement_by = case when app.text_field(v_data, 'statementStatus') = 'Registrada' then app.text_field(v_data, 'statementBy') end,
        statement_at = case
          when app.text_field(v_data, 'statementStatus') = 'Pendiente' then null
          when v_participant.statement_status = app.text_field(v_data, 'statementStatus')
               and v_participant.statement = app.text_field(v_data, 'statement') then v_participant.statement_at
          else now() end
      where id = v_id;
      v_label := case
        when v_participant.statement_status <> app.text_field(v_data, 'statementStatus')
             or v_participant.statement <> app.text_field(v_data, 'statement')
          then format('Consignó la versión de los hechos (%s).', lower(app.participant_role_label(app.text_field(v_data, 'role'))))
        else format('Actualizó los datos de una persona (%s).', lower(app.participant_role_label(app.text_field(v_data, 'role')))) end;
    end if;

  elsif p_kind = 'measure' then
    if v_id is not null then
      perform app.fail('Las medidas no se modifican: elimínala con un motivo y registra una nueva.');
    end if;
    if not app.has_discipline(v_inc) then
      perform app.fail('Las medidas corresponden al régimen disciplinario.');
    end if;
    if v_inc.severity is null then
      perform app.fail('Antes de adoptar una medida, califica la falta como leve, grave o muy grave.');
    end if;
    if v_inc.severity in ('Grave', 'Muy grave') and v_user.role <> 'Administrador' then
      perform app.forbidden('Las medidas por faltas graves o muy graves las decide Dirección (D.S. 021-2026-MINEDU).');
    end if;
    select * into v_participant from app.case_participants
    where id = nullif(v_data ->> 'participantId', '')::bigint and incident_code = v_inc.code;
    if not found or v_participant.role <> 'Estudiante involucrado' then
      perform app.fail('Selecciona al estudiante señalado al que se aplica la medida.');
    end if;
    if v_participant.statement_status = 'Pendiente' then
      perform app.fail('Antes de decidir una medida, consigna la versión de los hechos del estudiante o de su familia (8.2).');
    end if;
    if app.text_field(v_data, 'kind') not in ('Formativa', 'Correctiva', 'Disciplinaria') then
      perform app.fail('Selecciona el tipo de medida.');
    end if;
    if length(app.text_field(v_data, 'description')) not between 1 and 1000 then
      perform app.fail('Describe la medida (máximo 1000 caracteres).');
    end if;
    if coalesce((v_data ->> 'isSeparation')::boolean, false) and v_inc.severity <> 'Muy grave' then
      perform app.fail('La separación del estudiante solo procede ante faltas muy graves.');
    end if;
    insert into app.case_measures (incident_code, participant_id, kind, description, is_separation, decided_by)
    values (v_inc.code, v_participant.id, app.text_field(v_data, 'kind'), app.text_field(v_data, 'description'),
            coalesce((v_data ->> 'isSeparation')::boolean, false), v_user.id)
    returning id into v_id;
    v_label := format('Registró una medida %s.', lower(app.text_field(v_data, 'kind')));
    perform app.notify(v_inc.responsible_id, v_inc.code, 'Se registró una medida en el caso',
                       format('%s: %s', v_inc.code, v_inc.title), v_user.id);

  elsif p_kind = 'meeting' then
    v_date := app.parse_date(v_data ->> 'meetingDate');
    if v_date is null then
      perform app.fail('Selecciona la fecha de la reunión.');
    end if;
    if v_date > v_today or v_date < v_inc.incident_date then
      perform app.fail('La fecha de la reunión debe estar entre la fecha del hecho y hoy.');
    end if;
    if length(app.text_field(v_data, 'attendees')) not between 1 and 300 then
      perform app.fail('Indica quiénes asistieron (máximo 300 caracteres).');
    end if;
    if length(app.text_field(v_data, 'agreements')) not between 1 and 2000 then
      perform app.fail('Registra los acuerdos y compromisos verificables (máximo 2000 caracteres).');
    end if;
    if app.text_field(v_data, 'signatureStatus') not in ('Firmada', 'Se negó a firmar', 'Pendiente de firma') then
      perform app.fail('Indica si el acta de la reunión fue firmada.');
    end if;
    if length(app.text_field(v_data, 'notes')) > 1000 then
      perform app.fail('Las notas admiten como máximo 1000 caracteres.');
    end if;
    if v_id is null then
      insert into app.case_meetings (incident_code, meeting_date, attendees, agreements, signature_status, notes, created_by)
      values (v_inc.code, v_date, app.text_field(v_data, 'attendees'), app.text_field(v_data, 'agreements'),
              app.text_field(v_data, 'signatureStatus'), app.text_field(v_data, 'notes'), v_user.id)
      returning id into v_id;
      v_label := format('Registró la reunión con la familia del %s.', to_char(v_date, 'DD/MM/YYYY'));
    else
      update app.case_meetings set meeting_date = v_date, attendees = app.text_field(v_data, 'attendees'),
        agreements = app.text_field(v_data, 'agreements'), signature_status = app.text_field(v_data, 'signatureStatus'),
        notes = app.text_field(v_data, 'notes')
      where id = v_id and incident_code = v_inc.code;
      if not found then
        perform app.not_found('No encontramos la reunión indicada en este caso.');
      end if;
      v_label := format('Actualizó la reunión con la familia del %s (%s).', to_char(v_date, 'DD/MM/YYYY'),
                        lower(app.text_field(v_data, 'signatureStatus')));
    end if;

  elsif p_kind = 'referral' then
    if v_id is not null then
      perform app.fail('Las derivaciones no se modifican: elimínala con un motivo y registra una nueva.');
    end if;
    if app.text_field(v_data, 'entity') not in ('DEMUNA', 'UPE', 'PNP', 'Fiscalía', 'UGEL', 'Centro de salud', 'Otra') then
      perform app.fail('Selecciona la institución a la que se deriva.');
    end if;
    if length(app.text_field(v_data, 'officeNumber')) not between 1 and 60 then
      perform app.fail('Ingresa el número de oficio (máximo 60 caracteres).');
    end if;
    v_date := app.parse_date(v_data ->> 'referralDate');
    if v_date is null or v_date > v_today or v_date < v_inc.incident_date then
      perform app.fail('La fecha de la derivación debe estar entre la fecha del hecho y hoy.');
    end if;
    if length(app.text_field(v_data, 'notes')) > 500 then
      perform app.fail('Las notas admiten como máximo 500 caracteres.');
    end if;
    insert into app.case_referrals (incident_code, entity, office_number, referral_date, notes, created_by)
    values (v_inc.code, app.text_field(v_data, 'entity'), app.text_field(v_data, 'officeNumber'), v_date,
            app.text_field(v_data, 'notes'), v_user.id)
    returning id into v_id;
    v_label := format('Derivó el caso a %s (oficio %s).', app.text_field(v_data, 'entity'), app.text_field(v_data, 'officeNumber'));

  else
    perform app.fail('Tipo de registro no reconocido.');
  end if;

  update app.incidents set updated_at = now() where code = v_inc.code;
  perform app.add_follow_up(v_inc.code, 'Convivencia', v_inc.status, v_inc.status, v_label, null, null, v_user.id);
  perform app.log(v_user, 'Datos del caso', 'Convivencia', v_inc.code, v_label);
  return jsonb_build_object('id', v_id);
end;
$$;

-- RPC: valores propuestos para el caso (el personal los confirma o corrige):
--   · siguiente folio del Libro de Registro de Incidencias (último folio numérico + 1)
--   · siguiente correlativo de oficio del año (convención "N° correlativo-año-siglas")
create or replace function public.case_suggestions(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_year integer := extract(year from now() at time zone 'America/Lima')::int;
begin
  if not app.is_staff(v_user) then
    perform app.forbidden();
  end if;
  return jsonb_build_object(
    'year', v_year,
    'nextFolio', coalesce((
      select max(book_folio::int) from app.incidents
      where book_folio ~ '^[0-9]{1,6}$' and institution_id = v_user.institution_id), 0) + 1,
    'nextOficio', coalesce((
      select max((regexp_match(r.office_number, '([0-9]{1,6})\s*-\s*' || v_year))[1]::int)
      from app.case_referrals r join app.incidents i on i.code = r.incident_code
      where i.institution_id = v_user.institution_id), 0) + 1);
end;
$$;

-- RPC: elimina un registro del caso (con motivo; queda en el historial)
create or replace function public.case_remove(p_token text, p_code text, p_kind text, p_id bigint, p_reason text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inc app.incidents := app.get_incident_for(v_user, p_code);
  v_reason text := trim(coalesce(p_reason, ''));
  v_label text;
  v_severity_guard boolean;
begin
  perform app.require_writable(v_user);
  perform app.require_action(v_user, v_inc, 'case',
    'Solo el personal que atiende el caso puede documentarlo, mientras la incidencia esté abierta.');
  if v_reason = '' then
    perform app.fail('Indica el motivo de la eliminación.');
  end if;

  if p_kind = 'participant' then
    if exists (select 1 from app.case_measures where participant_id = p_id) then
      perform app.fail('No se puede quitar a un estudiante con medidas registradas. Elimina primero sus medidas.');
    end if;
    delete from app.case_participants where id = p_id and incident_code = v_inc.code;
    v_label := 'Quitó a una persona del caso.';
  elsif p_kind = 'measure' then
    v_severity_guard := v_inc.severity in ('Grave', 'Muy grave') and v_user.role <> 'Administrador';
    if v_severity_guard then
      perform app.forbidden('Solo Dirección puede dejar sin efecto medidas por faltas graves o muy graves.');
    end if;
    delete from app.case_measures where id = p_id and incident_code = v_inc.code;
    v_label := 'Dejó sin efecto una medida.';
  elsif p_kind = 'meeting' then
    delete from app.case_meetings where id = p_id and incident_code = v_inc.code;
    v_label := 'Eliminó el registro de una reunión con la familia.';
  elsif p_kind = 'referral' then
    delete from app.case_referrals where id = p_id and incident_code = v_inc.code;
    v_label := 'Eliminó una derivación.';
  else
    perform app.fail('Tipo de registro no reconocido.');
  end if;
  if not found then
    perform app.not_found('No encontramos el registro indicado en este caso.');
  end if;

  update app.incidents set updated_at = now() where code = v_inc.code;
  perform app.add_follow_up(v_inc.code, 'Convivencia', v_inc.status, v_inc.status, v_label, v_reason, null, v_user.id);
  perform app.log(v_user, 'Datos del caso', 'Convivencia', v_inc.code, v_label || ' Motivo: ' || v_reason);
  return jsonb_build_object('code', v_inc.code);
end;
$$;

-- =====================================================================
-- RPC: Ajustes del colegio (Administrador = Dirección)
-- =====================================================================
create or replace function public.get_institution(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inst app.institutions;
begin
  if v_user.role <> 'Administrador' then
    perform app.forbidden('Solo Dirección (Administrador) puede ver los ajustes del colegio.');
  end if;
  select * into v_inst from app.institutions where id = v_user.institution_id;
  return app.institution_full_json(v_inst) || jsonb_build_object(
    'license', app.license_status(v_inst.id),
    'activeUsers', (select count(*) from app.users where institution_id = v_inst.id and status = 'Activo'),
    'licenses', coalesce((
      select jsonb_agg(jsonb_build_object('plan', l.plan, 'maxUsers', l.max_users,
                                          'startsOn', l.starts_on, 'endsOn', l.ends_on)
                       order by l.ends_on desc, l.id desc)
      from app.licenses l where l.institution_id = v_inst.id), '[]'::jsonb));
end;
$$;

-- El prefijo y el sector los fija la plataforma; el colegio edita sus datos y su escudo.
create or replace function public.update_institution(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inst app.institutions;
begin
  if v_user.role <> 'Administrador' then
    perform app.forbidden('Solo Dirección (Administrador) puede modificar los datos del colegio.');
  end if;
  perform app.validate_institution_data(p_data, false);

  update app.institutions set
    name = app.text_field(p_data, 'name'),
    codigo_modular = nullif(app.text_field(p_data, 'codigoModular'), ''),
    ruc = nullif(app.text_field(p_data, 'ruc'), ''),
    ugel = app.text_field(p_data, 'ugel'),
    region = app.text_field(p_data, 'region'),
    address = app.text_field(p_data, 'address'),
    director_name = app.text_field(p_data, 'directorName'),
    logo = nullif(app.text_field(p_data, 'logo'), ''),
    updated_at = now()
  where id = v_user.institution_id
  returning * into v_inst;

  perform app.log(v_user, 'Actualización de datos del colegio', 'Ajustes', v_inst.prefix,
    'Actualizó los datos institucionales que se imprimen en las actas nuevas.');
  return app.institution_full_json(v_inst);
end;
$$;

-- =====================================================================
-- RPC: Plataforma (dueño del servicio)
-- Administra colegios y licencias. Por privacidad (Ley 29733: la plataforma es
-- encargada del tratamiento), nunca ve incidencias ni datos de estudiantes:
-- solo cifras agregadas de uso.
-- =====================================================================
create or replace function public.platform_list_institutions(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  perform app.require_platform(v_user);
  return coalesce((
    select jsonb_agg(app.institution_full_json(s) - 'logo' || jsonb_build_object(
      'hasLogo', s.logo is not null,
      'license', app.license_status(s.id),
      'usage', jsonb_build_object(
        'activeUsers', (select count(*) from app.users u where u.institution_id = s.id and u.status = 'Activo'),
        'incidents', (select count(*) from app.incidents i where i.institution_id = s.id),
        'incidentsLast30Days', (select count(*) from app.incidents i
                                where i.institution_id = s.id and i.registered_at >= now() - interval '30 days'),
        'lastActivityAt', (select max(a.created_at) from app.audit_logs a
                           where a.institution_id = s.id and a.user_id is not null)))
      order by s.name)
    from app.institutions s
  ), '[]'::jsonb);
end;
$$;

-- Alta de un colegio con su primer Administrador (Dirección) y su licencia inicial
create or replace function public.platform_create_institution(p_token text, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_prefix text := upper(app.text_field(p_data, 'prefix'));
  v_admin_data jsonb := coalesce(p_data -> 'admin', '{}'::jsonb) || '{"role": "Administrador"}'::jsonb;
  v_inst app.institutions;
  v_admin app.users;
begin
  perform app.require_platform(v_user);
  if v_prefix !~ '^[A-Z]{2,6}$' then
    perform app.fail('El prefijo del colegio tiene de 2 a 6 letras (se usa en los códigos, por ejemplo SJB-2026-0001).');
  end if;
  if exists (select 1 from app.institutions where prefix = v_prefix) then
    perform app.fail('Ya existe un colegio con ese prefijo.');
  end if;
  perform app.validate_institution_data(p_data, true);
  perform app.validate_user_data(v_admin_data);
  perform app.validate_password(v_admin_data ->> 'password');
  perform app.validate_license_data(coalesce(p_data -> 'license', '{}'::jsonb));

  insert into app.institutions (prefix, name, sector, codigo_modular, ruc, ugel, region, address, director_name)
  values (v_prefix, app.text_field(p_data, 'name'), app.text_field(p_data, 'sector'),
          nullif(app.text_field(p_data, 'codigoModular'), ''), nullif(app.text_field(p_data, 'ruc'), ''),
          app.text_field(p_data, 'ugel'), app.text_field(p_data, 'region'),
          app.text_field(p_data, 'address'), app.text_field(p_data, 'directorName'))
  returning * into v_inst;

  perform app.insert_license(v_inst.id, p_data -> 'license', v_user.id);

  insert into app.users (dni, nombres, apellidos, email, role, password_hash, must_change_password, institution_id)
  values (app.text_field(v_admin_data, 'dni'), app.text_field(v_admin_data, 'nombres'),
          app.text_field(v_admin_data, 'apellidos'), lower(app.text_field(v_admin_data, 'email')), 'Administrador',
          extensions.crypt(v_admin_data ->> 'password', extensions.gen_salt('bf')), true, v_inst.id)
  returning * into v_admin;

  perform app.log(v_user, 'Alta de colegio', 'Plataforma', v_inst.prefix,
    format('Registró el colegio %s (%s) y su Administrador %s.', v_inst.name, v_inst.prefix, app.full_name(v_admin)));
  return app.institution_full_json(v_inst) || jsonb_build_object(
    'license', app.license_status(v_inst.id), 'admin', app.user_json(v_admin));
end;
$$;

-- Renovación o cambio de plan: agrega un periodo al historial
create or replace function public.platform_add_license(p_token text, p_institution uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_inst app.institutions;
  v_lic app.licenses;
begin
  perform app.require_platform(v_user);
  select * into v_inst from app.institutions where id = p_institution;
  if not found then
    perform app.not_found('Colegio no encontrado.');
  end if;
  v_lic := app.insert_license(v_inst.id, p_data, v_user.id);
  perform app.log(v_user, 'Licencia registrada', 'Plataforma', v_inst.prefix,
    format('Plan %s del %s al %s para %s.', v_lic.plan, to_char(v_lic.starts_on, 'DD/MM/YYYY'),
           to_char(v_lic.ends_on, 'DD/MM/YYYY'), v_inst.name));
  return app.license_json(v_lic) || jsonb_build_object('status', app.license_status(v_inst.id));
end;
$$;

create or replace function public.platform_list_licenses(p_token text, p_institution uuid) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  perform app.require_platform(v_user);
  return coalesce((
    select jsonb_agg(app.license_json(l) order by l.ends_on desc, l.id desc)
    from app.licenses l where l.institution_id = p_institution), '[]'::jsonb);
end;
$$;

-- Suspender (sin acceso) o reactivar un colegio. Suspender no borra datos.
create or replace function public.platform_set_status(p_token text, p_institution uuid, p_status text, p_reason text)
returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_reason text := trim(coalesce(p_reason, ''));
  v_inst app.institutions;
begin
  perform app.require_platform(v_user);
  if p_status not in ('Activa', 'Suspendida') then
    perform app.fail('Estado no válido.');
  end if;
  if p_status = 'Suspendida' and v_reason = '' then
    perform app.fail('Indica el motivo de la suspensión.');
  end if;
  update app.institutions
  set status = p_status, status_reason = case when p_status = 'Suspendida' then v_reason else '' end, updated_at = now()
  where id = p_institution
  returning * into v_inst;
  if v_inst.id is null then
    perform app.not_found('Colegio no encontrado.');
  end if;
  if p_status = 'Suspendida' then
    delete from app.sessions s using app.users u where u.id = s.user_id and u.institution_id = v_inst.id;
  end if;
  perform app.log(v_user, case when p_status = 'Suspendida' then 'Suspensión de colegio' else 'Reactivación de colegio' end,
    'Plataforma', v_inst.prefix,
    format('%s: %s.%s', v_inst.name, lower(p_status), case when v_reason <> '' then ' Motivo: ' || v_reason else '' end));
  return app.institution_full_json(v_inst) - 'logo' || jsonb_build_object('license', app.license_status(v_inst.id));
end;
$$;

-- Administradores (Dirección) de un colegio. La plataforma solo ve y gestiona esta cuenta de
-- contacto, para dar acceso al colegio o recuperarlo: nunca al resto del personal ni a estudiantes.
create or replace function public.platform_list_admins(p_token text, p_institution uuid) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
begin
  perform app.require_platform(v_user);
  if not exists (select 1 from app.institutions where id = p_institution) then
    perform app.not_found('Colegio no encontrado.');
  end if;
  return coalesce((
    select jsonb_agg(app.user_json(u) order by u.status, u.apellidos, u.nombres)
    from app.users u where u.institution_id = p_institution and u.role = 'Administrador'), '[]'::jsonb);
end;
$$;

create or replace function public.platform_create_admin(p_token text, p_institution uuid, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_data jsonb := coalesce(p_data, '{}'::jsonb) || '{"role": "Administrador"}'::jsonb;
  v_inst app.institutions;
  v_admin app.users;
begin
  perform app.require_platform(v_user);
  select * into v_inst from app.institutions where id = p_institution;
  if not found then
    perform app.not_found('Colegio no encontrado.');
  end if;
  perform app.validate_user_data(v_data);
  perform app.validate_password(v_data ->> 'password');
  if exists (select 1 from app.users where dni = app.text_field(v_data, 'dni') and institution_id = v_inst.id) then
    perform app.fail('Ya existe un usuario con ese DNI en este colegio.');
  end if;
  perform app.check_user_limit(v_inst.id);

  insert into app.users (dni, nombres, apellidos, email, role, password_hash, must_change_password, institution_id)
  values (app.text_field(v_data, 'dni'), app.text_field(v_data, 'nombres'), app.text_field(v_data, 'apellidos'),
          lower(app.text_field(v_data, 'email')), 'Administrador',
          extensions.crypt(v_data ->> 'password', extensions.gen_salt('bf')), true, v_inst.id)
  returning * into v_admin;

  perform app.log(v_user, 'Alta de Administrador', 'Plataforma', v_inst.prefix,
    format('Creó a %s (%s) como Administrador de %s.', app.full_name(v_admin), v_admin.code, v_inst.name));
  return app.user_json(v_admin);
end;
$$;

-- Recupera el acceso de un Administrador: clave temporal, desbloqueo y cierre de sus sesiones.
-- No reactiva cuentas inactivas (eso lo decide el colegio).
create or replace function public.platform_reset_admin_password(p_token text, p_id uuid, p_new_password text)
returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_user app.users := app.session_user(p_token);
  v_admin app.users;
begin
  perform app.require_platform(v_user);
  perform app.validate_password(p_new_password);
  update app.users
  set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf')),
      must_change_password = true, failed_attempts = 0, locked_until = null, updated_at = now()
  where id = p_id and role = 'Administrador' and institution_id is not null
  returning * into v_admin;
  if v_admin.id is null then
    perform app.not_found('Administrador no encontrado.');
  end if;
  delete from app.sessions where user_id = v_admin.id;
  perform app.log(v_user, 'Restablecimiento de contraseña', 'Plataforma',
    (select prefix from app.institutions where id = v_admin.institution_id),
    format('Restableció la contraseña del Administrador %s (%s).', app.full_name(v_admin), v_admin.code));
  return app.user_json(v_admin);
end;
$$;

-- =====================================================================
-- Permisos de ejecución: solo las RPC públicas son invocables
-- =====================================================================
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app'
  loop
    execute format('revoke all on function %s from public', r.sig);
  end loop;
end;
$$;

-- =====================================================================
-- Carga masiva de usuarios (CSV)
-- La clave es el DNI dentro del colegio: una nueva carga solo crea a
-- los que faltan; los existentes no se tocan salvo que el Administrador
-- marque, fila por fila, que quiere actualizar sus datos. Nunca cambia
-- contraseñas, estados ni borra a quien no aparece en el archivo.
-- =====================================================================

-- Contraseña temporal aleatoria (letras y números, sin caracteres ambiguos)
create or replace function app.random_password() returns text
language plpgsql volatile set search_path = app, extensions, pg_temp as $$
declare
  c_letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  c_digits constant text := '23456789';
  v_bytes bytea := extensions.gen_random_bytes(10);
  v text := '';
begin
  for i in 0..7 loop
    v := v || substr(c_letters || c_digits, 1 + get_byte(v_bytes, i) % 56, 1);
  end loop;
  return v || substr(c_digits, 1 + get_byte(v_bytes, 8) % 8, 1) || substr(c_letters, 1 + get_byte(v_bytes, 9) % 48, 1);
end;
$$;

-- Clasifica las filas del archivo frente a los usuarios del colegio, sin escribir nada.
-- status: new (se crea), same (ya registrado, igual), diff (ya registrado, con diferencias), error.
create or replace function app.classify_user_rows(p_institution uuid, p_rows jsonb)
returns table (line integer, dni text, nombres text, apellidos text, email text, role text, grade_section text,
               status text, errors text[], changes text[], existing_id uuid, existing jsonb)
language plpgsql stable set search_path = app, extensions, pg_temp as $$
#variable_conflict use_column
begin
  if jsonb_typeof(p_rows) is distinct from 'array' then
    perform app.fail('El archivo no tiene filas.');
  end if;
  if jsonb_array_length(p_rows) > 1000 then
    perform app.fail('El archivo admite hasta 1000 filas. Divídelo en partes.');
  end if;

  return query
  with r as (
    select coalesce((x.value ->> 'line')::integer, x.ord::integer + 1) as line,
           app.text_field(x.value, 'dni') as dni,
           regexp_replace(app.text_field(x.value, 'nombres'), '\s+', ' ', 'g') as nombres,
           regexp_replace(app.text_field(x.value, 'apellidos'), '\s+', ' ', 'g') as apellidos,
           nullif(lower(app.text_field(x.value, 'email')), '') as email,
           initcap(lower(app.text_field(x.value, 'role'))) as role,
           regexp_replace(app.text_field(x.value, 'gradeSection'), '\s+', ' ', 'g') as grade_raw,
           x.ord
    from jsonb_array_elements(p_rows) with ordinality as x(value, ord)
  ),
  d as (
    select r.*, min(r.line) over (partition by r.dni) as first_line,
           app.grade_for(r.role, r.grade_raw) as grade_section
    from r
  ),
  e as (
    select d.*, u.id as uid, u.nombres as u_nombres, u.apellidos as u_apellidos, u.email as u_email,
           u.role as u_role, u.grade_section as u_grade, u.status as u_status,
           array_remove(array[
             case when d.dni !~ '^[0-9]{8}$' then 'El DNI debe tener 8 dígitos.' end,
             case when d.dni ~ '^[0-9]{8}$' and d.line <> d.first_line
                  then format('DNI repetido en el archivo (fila %s).', d.first_line) end,
             case when d.nombres = '' then 'Faltan los nombres.'
                  when length(d.nombres) > 80 then 'Los nombres admiten hasta 80 caracteres.' end,
             case when d.apellidos = '' then 'Faltan los apellidos.'
                  when length(d.apellidos) > 80 then 'Los apellidos admiten hasta 80 caracteres.' end,
             case when u.role = 'Administrador' then null
                  when d.role = 'Administrador'
                    then 'Las cuentas de Administrador se crean una por una desde Usuarios.'
                  when d.role not in ('Estudiante', 'Docente', 'Orientador')
                    then 'Rol no válido: usa Estudiante, Docente u Orientador.' end,
             case when d.email is null and d.role in ('Docente', 'Orientador')
                    then 'El correo es obligatorio para docentes y orientadores.'
                  when d.email is not null and d.email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
                    then 'Correo electrónico no válido.' end,
             case when length(d.grade_raw) > 20 then 'El grado y sección admite hasta 20 caracteres.' end,
             case when u.role = 'Administrador'
                    and (u.nombres, u.apellidos, u.email) is distinct from (d.nombres, d.apellidos, d.email)
                    then 'Es un Administrador del colegio: sus datos se editan desde Usuarios.' end
           ], null) as errs
    from d
    left join app.users u on u.institution_id = p_institution and u.dni = d.dni
  )
  select e.line, e.dni, e.nombres, e.apellidos, e.email, e.role, e.grade_section,
         case when cardinality(e.errs) > 0 then 'error'
              when e.uid is null then 'new'
              when e.u_role = 'Administrador' then 'same'
              when cardinality(ch.list) = 0 then 'same'
              else 'diff' end,
         e.errs,
         case when cardinality(e.errs) > 0 or e.uid is null or e.u_role = 'Administrador' then '{}'::text[] else ch.list end,
         e.uid,
         case when e.uid is null then null else jsonb_build_object(
           'nombres', e.u_nombres, 'apellidos', e.u_apellidos, 'email', e.u_email,
           'role', e.u_role, 'gradeSection', e.u_grade, 'status', e.u_status) end
  from e
  cross join lateral (select array_remove(array[
      case when e.u_nombres is distinct from e.nombres then 'nombres' end,
      case when e.u_apellidos is distinct from e.apellidos then 'apellidos' end,
      case when e.u_email is distinct from e.email then 'email' end,
      case when e.u_role is distinct from e.role then 'role' end,
      case when e.u_grade is distinct from e.grade_section then 'gradeSection' end
    ], null) as list) ch
  order by e.ord;
end;
$$;

-- Paso 2 del asistente: revisar sin guardar
create or replace function public.preview_user_import(p_token text, p_rows jsonb, p_file_hash text default '')
returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_max integer;
  v_active integer;
  v_rows jsonb;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  v_max := (app.license_status(v_admin.institution_id) ->> 'maxUsers')::integer;
  v_active := (select count(*) from app.users where institution_id = v_admin.institution_id and status = 'Activo');

  select coalesce(jsonb_agg(jsonb_build_object(
           'line', c.line, 'dni', c.dni, 'nombres', c.nombres, 'apellidos', c.apellidos, 'email', c.email,
           'role', c.role, 'gradeSection', c.grade_section, 'status', c.status,
           'errors', to_jsonb(c.errors), 'changes', to_jsonb(c.changes), 'current', c.existing)), '[]'::jsonb)
  into v_rows
  from app.classify_user_rows(v_admin.institution_id, p_rows) c;

  return jsonb_build_object(
    'rows', v_rows,
    'counts', jsonb_build_object(
      'new', (select count(*) from jsonb_array_elements(v_rows) x where x ->> 'status' = 'new'),
      'same', (select count(*) from jsonb_array_elements(v_rows) x where x ->> 'status' = 'same'),
      'diff', (select count(*) from jsonb_array_elements(v_rows) x where x ->> 'status' = 'diff'),
      'error', (select count(*) from jsonb_array_elements(v_rows) x where x ->> 'status' = 'error')),
    'limit', jsonb_build_object('maxUsers', v_max, 'active', v_active,
                                'available', case when v_max is null then null else greatest(v_max - v_active, 0) end),
    'previousImports', coalesce((
      select jsonb_agg(jsonb_build_object(
               'fileName', i.file_name, 'createdAt', i.created_at, 'by', app.full_name(u),
               'created', i.created_count, 'updated', i.updated_count) order by i.created_at desc)
      from app.user_imports i join app.users u on u.id = i.created_by
      where i.institution_id = v_admin.institution_id and i.file_hash = lower(coalesce(p_file_hash, ''))
    ), '[]'::jsonb));
end;
$$;

-- Paso 3: guardar. Se llama por partes (hasta 100 filas) para no exceder el tiempo
-- de una consulta; cada parte es atómica y repetirla no duplica nada (clave: DNI).
-- p_update: DNIs con diferencias que el Administrador eligió actualizar.
create or replace function public.import_users(
  p_token text, p_rows jsonb, p_update text[] default '{}', p_file jsonb default '{}',
  p_import_id uuid default null, p_last boolean default true
) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  v_admin app.users := app.session_user(p_token);
  v_import app.user_imports;
  v_max integer;
  v_new_count integer;
  r record;
  v_user app.users;
  v_password text;
  v_created jsonb := '[]'::jsonb;
  v_updated integer := 0;
  v_skipped integer := 0;
  v_errors integer := 0;
begin
  perform app.require_writable(v_admin);
  perform app.require_admin(v_admin);
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 100 then
    perform app.fail('Envía las filas en partes de hasta 100.');
  end if;

  if p_import_id is null then
    if coalesce(p_file ->> 'hash', '') !~ '^[0-9a-fA-F]{64}$' then
      perform app.fail('Falta la huella del archivo.');
    end if;
    insert into app.user_imports (institution_id, file_name, file_hash, total_rows, created_by)
    values (v_admin.institution_id, left(app.text_field(p_file, 'name'), 200), lower(p_file ->> 'hash'),
            greatest(coalesce((p_file ->> 'totalRows')::integer, 0), 0), v_admin.id)
    returning * into v_import;
  else
    select * into v_import from app.user_imports
    where id = p_import_id and institution_id = v_admin.institution_id and created_by = v_admin.id
      and finished_at is null
    for update;
    if not found then
      perform app.not_found('Carga no encontrada o ya finalizada.');
    end if;
  end if;

  create temp table if not exists import_rows on commit drop as
    select * from app.classify_user_rows(v_admin.institution_id, '[]'::jsonb) limit 0;
  truncate import_rows;
  insert into import_rows select * from app.classify_user_rows(v_admin.institution_id, p_rows);

  -- Límite de usuarios activos del plan, para el bloque completo
  v_max := (app.license_status(v_admin.institution_id) ->> 'maxUsers')::integer;
  v_new_count := (select count(*) from import_rows where status = 'new');
  if v_max is not null and v_new_count > 0
     and (select count(*) from app.users where institution_id = v_admin.institution_id and status = 'Activo')
         + v_new_count > v_max then
    perform app.fail(format(
      'Tu plan permite hasta %s usuarios activos y esta carga lo supera. Desactiva cuentas que ya no se usan o comunícate con EduResuelve para ampliar el plan.',
      v_max));
  end if;

  for r in select * from import_rows loop
    if r.status = 'new' then
      v_password := app.random_password();
      insert into app.users (dni, nombres, apellidos, email, role, grade_section, password_hash,
                             must_change_password, institution_id)
      values (r.dni, r.nombres, r.apellidos, r.email, r.role, r.grade_section,
              extensions.crypt(v_password, extensions.gen_salt('bf')), true, v_admin.institution_id)
      returning * into v_user;
      perform app.log(v_admin, 'Creación de usuario', 'Usuarios', v_user.code,
        format('Creó a %s (%s) con rol %s por carga masiva.', app.full_name(v_user), v_user.dni, v_user.role));
      v_created := v_created || jsonb_build_object(
        'line', r.line, 'dni', r.dni, 'fullName', app.full_name(v_user), 'role', v_user.role,
        'gradeSection', v_user.grade_section, 'password', v_password);
    elsif r.status = 'diff' and r.dni = any(coalesce(p_update, '{}')) then
      update app.users set nombres = r.nombres, apellidos = r.apellidos, email = r.email,
                           role = r.role, grade_section = r.grade_section, updated_at = now()
      where id = r.existing_id
      returning * into v_user;
      if r.role <> (r.existing ->> 'role') then
        perform app.log(v_admin, 'Cambio de rol', 'Usuarios', v_user.code,
          format('%s: %s → %s (carga masiva).', app.full_name(v_user), r.existing ->> 'role', r.role));
        if r.role = 'Estudiante' then
          update app.incidents set pending_reassignment = true, updated_at = now()
          where responsible_id = v_user.id and status in ('Asignado', 'En atención');
        end if;
      end if;
      perform app.log(v_admin, 'Actualización de usuario', 'Usuarios', v_user.code,
        format('Actualizó los datos de %s por carga masiva (%s).', app.full_name(v_user), array_to_string(r.changes, ', ')));
      v_updated := v_updated + 1;
    elsif r.status = 'error' then
      v_errors := v_errors + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;

  update app.user_imports set
    created_count = created_count + jsonb_array_length(v_created),
    updated_count = updated_count + v_updated,
    skipped_count = skipped_count + v_skipped,
    error_count = error_count + v_errors,
    finished_at = case when p_last then now() end
  where id = v_import.id
  returning * into v_import;

  if p_last then
    perform app.log(v_admin, 'Carga masiva de usuarios', 'Usuarios', v_import.file_name,
      format('Archivo «%s» (%s filas): %s nuevos, %s actualizados, %s sin cambios, %s con error.',
             v_import.file_name, v_import.total_rows, v_import.created_count, v_import.updated_count,
             v_import.skipped_count, v_import.error_count));
  end if;

  return jsonb_build_object('importId', v_import.id, 'created', v_created, 'updated', v_updated,
                            'skipped', v_skipped, 'errors', v_errors);
end;
$$;

do $$
declare
  fn text;
  r record;
begin
  foreach fn in array array[
    'login', 'logout', 'me', 'change_password',
    'list_incidents', 'get_incident', 'create_incident', 'update_incident',
    'transition_incident', 'reassign_incident', 'add_observation',
    'resolve_incident', 'close_incident', 'list_assignable_users',
    'evidence_begin', 'evidence_upload_target', 'evidence_store_finish', 'evidence_store_discard',
    'evidence_download_target', 'evidence_void',
    'list_users', 'create_user', 'update_user', 'set_user_status', 'reset_user_password',
    'preview_user_import', 'import_users',
    'list_audit', 'list_notifications', 'mark_notifications_read',
    'get_acta', 'verify_acta', 'submit_survey', 'log_perf', 'perf_stats', 'quality_stats', 'report_incidents',
    'register_formal', 'update_case', 'acknowledge_director', 'case_save', 'case_remove', 'case_suggestions',
    'get_institution', 'update_institution',
    'platform_list_institutions', 'platform_create_institution', 'platform_add_license',
    'platform_list_licenses', 'platform_set_status',
    'platform_list_admins', 'platform_create_admin', 'platform_reset_admin_password'
  ] loop
    for r in
      select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = fn
    loop
      execute format('revoke all on function %s from public', r.sig);
      if exists (select 1 from pg_roles where rolname = 'anon') then
        execute format('grant execute on function %s to anon', r.sig);
      end if;
      if exists (select 1 from pg_roles where rolname = 'authenticated') then
        execute format('grant execute on function %s to authenticated', r.sig);
      end if;
    end loop;
  end loop;
end;
$$;

-- Actas faltantes de incidencias ya resueltas o cerradas (idempotente)
select app.backfill_actas();
