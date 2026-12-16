-- =====================================================================
-- EduResuelve — 05_colegio_demo.sql  (OPCIONAL, DESTRUCTIVO)
-- Convierte el colegio original (prefijo ER) en el «Colegio Demo
-- EduResuelve» (prefijo DEMO) para presentaciones comerciales:
--
--  1. BORRA todas sus incidencias y lo que depende de ellas (actas,
--     historial, encuestas, evidencias, casos, notificaciones), su
--     auditoría, sus mediciones de rendimiento, su numeración y las
--     cuentas de prueba antiguas (@example.com). Las demás cuentas del
--     colegio (las creadas por la Dirección o la plataforma) se conservan.
--  2. Lo renombra (prefijo DEMO, nombre «Colegio Demo EduResuelve»).
--  3. Crea 6 cuentas ficticias activas (@colegio-demo.example), una por
--     perfil, con la contraseña indicada antes de ejecutar:
--        set eduresuelve.demo_password = '<contraseña>';
--     (nunca se escribe en este archivo: el repositorio es público).
--  4. Carga 15 incidencias SIMULADAS con nombres ficticios, repartidas en
--     el año escolar y en todos los estados, con registro formal, casos de
--     convivencia, resoluciones, cierres, encuestas, actas y auditoría.
--
-- · Ejecutar antes un respaldo. Las actas borradas dejan de verificarse.
-- · Si el colegio ya es DEMO, no hace nada.
-- · Determinista (misma semilla → mismos datos).
-- =====================================================================

do $$
declare
  c_inst constant uuid := '00000000-0000-4000-b000-000000000001';
  c_domain constant text := '@colegio-demo.example';
  v_password text := current_setting('eduresuelve.demo_password', true);
  v_inst app.institutions;

  -- Cuentas ficticias (DNI que empiezan con 000001: no son DNI reales)
  u_est1 uuid; u_est2 uuid; u_doc uuid; u_ori1 uuid; u_ori2 uuid; u_dir uuid;

  -- Estado final de cada una de las 15 incidencias (orden fijo)
  plan text[] := array[
    'Cerrado','Cerrado','Resuelto','Cerrado','En atención','Cerrado','Asignado','Nuevo','Cerrado','En revisión',
    'Cerrado','Resuelto','En atención','Descartado','Cerrado'];
  priorities text[] := array['Media','Alta','Baja','Media','Crítica','Alta','Media','Baja','Alta','Media'];
  -- 5 de 15 son de convivencia (k = 1, 3, 6, 11, 13)
  cat_cycle text[] := array['Convivencia','Académica','Convivencia','Infraestructura','Orientación',
                            'Convivencia','Administrativa','Académica','Infraestructura','Orientación'];
  categories text[] := array['Convivencia','Académica','Infraestructura','Orientación','Administrativa'];

  conv_titles text[] := array[
    'Discusión con empujones durante el recreo', 'Uso de lenguaje ofensivo en el aula',
    'Pelea entre estudiantes a la salida', 'Agresión con un objeto durante la clase de educación física',
    'Mensajes ofensivos en el grupo del salón'];
  conv_descriptions text[] := array[
    'Durante el recreo, junto a los bebederos, dos estudiantes discutieron y uno empujó al otro, que cayó al piso. La auxiliar los separó.',
    'Mientras un estudiante exponía, otro dijo en voz alta palabras ofensivas dirigidas a él. Varios estudiantes se rieron y la docente detuvo la exposición.',
    'A la salida, frente a la puerta principal, dos estudiantes intercambiaron golpes de puño. El personal de portería intervino.',
    'En la clase de educación física, un estudiante lanzó un cono de plástico contra un compañero y le golpeó la cabeza. El docente suspendió la actividad.',
    'La familia de un estudiante mostró capturas de un grupo de mensajería del salón con burlas y apodos dirigidos a su hijo, enviadas durante el fin de semana.'];
  conv_regimes text[] := array['Disciplina','Disciplina','Disciplina y violencia','Disciplina y violencia','Violencia'];
  conv_severity text[] := array['Leve','Leve','Grave','Muy grave',null];
  conv_violence text[] := array[null,null,'Física','Física','Psicológica'];
  conv_referral text[] := array[null,null,'UGEL','PNP','DEMUNA'];

  other_titles text[] := array[
    -- Académica
    'Bajo rendimiento en matemáticas', 'Inasistencias reiteradas a clases', 'Dificultad para entregar tareas',
    'Solicitud de reforzamiento en lectura', 'Copia en evaluación parcial', 'Desmotivación en el curso de ciencias',
    'Necesidad de adaptación curricular', 'Retraso en notas del bimestre',
    -- Infraestructura
    'Luminaria averiada en el pasillo', 'Puerta del baño sin seguro', 'Proyector del aula sin funcionar',
    'Filtración en el techo del laboratorio', 'Carpetas rotas en el salón', 'Falla eléctrica en el aula de cómputo',
    'Caño con fuga en el patio', 'Ventana con vidrio rajado',
    -- Orientación
    'Solicitud de orientación vocacional', 'Estudiante con ansiedad antes de exámenes', 'Acompañamiento por duelo familiar',
    'Dificultades de adaptación al colegio', 'Orientación a la familia sobre hábitos de estudio', 'Estudiante aislado en el recreo',
    'Seguimiento por cambios de conducta', 'Solicitud de taller de autoestima',
    -- Administrativa
    'Corrección de datos en la matrícula', 'Constancia de estudios pendiente', 'Error en el registro de asistencia',
    'Solicitud de cambio de sección', 'Actualización de contacto de apoderado', 'Pago registrado dos veces',
    'Certificado con nombre mal escrito', 'Traslado de expediente pendiente'];
  other_descriptions text[] := array[
    'El docente del curso informa la situación con el detalle de las fechas y evaluaciones en que se observó.',
    'Se observó la falla durante la jornada; se indica el lugar exacto y desde cuándo ocurre.',
    'La familia o el tutor solicitan el acompañamiento y describen la situación observada en las últimas semanas.',
    'Se presenta el pedido con los datos del estudiante afectado y los documentos que lo sustentan.'];
  immediate text[] := array[
    'Se separó a los estudiantes, se verificó su estado de salud y se comunicó a las familias.',
    'Se informó al tutor del aula y se citó a la familia para una entrevista.',
    'Se aisló el área para evitar accidentes y se avisó al personal de mantenimiento.',
    'Se conversó con el estudiante y se coordinó una cita con Orientación.',
    'Se verificó la información en el sistema y se informó al interesado el plazo de atención.'];
  locations text[] := array['Aula 1A','Aula 2B','Aula 3C','Patio central','Laboratorio','Biblioteca','Aula de cómputo',
                            'Oficina de orientación','Secretaría','Pasillo del segundo piso'];
  involved text[] := array['Estudiantes de 1.° A','Estudiantes de 2.° B','Estudiante de 3.° C y su familia',
                           'Docente del curso y estudiantes','Personal de mantenimiento','Apoderado del estudiante',
                           'Grupo de trabajo de 4.° A','Estudiantes de 5.° B'];
  students text[] := array[
    'Diego Ramírez Soto','Mateo Quispe Huamán','Bruno Salazar Peña','Valeria Torres Lima','Joaquín Medina Ríos','Lucía Paredes Chávez',
    'Thiago Flores Aguilar','Camila Rojas Vega','Sebastián Vargas Castro','Ana Sofía Díaz León'];
  witnesses text[] := array['Sofía Mendoza Ruiz','Carlos Benítez Tello','Daniela Prado Núñez','Rodrigo Valdivia Soto'];
  grades text[] := array['1.° A','2.° B','3.° C','4.° A','5.° B','2.° A'];

  resp_summary text[] := array[
    'Se aplicó el procedimiento de convivencia y se acordaron compromisos con las familias.',
    'Se aplicó un plan de reforzamiento académico.',
    'Se realizó la reparación y se verificó el funcionamiento.',
    'Se brindó acompañamiento y orientación personalizada.',
    'Se corrigió el registro y se entregó la documentación.'];
  resp_actions text[] := array[
    'Entrevistas individuales, registro de la versión de los estudiantes, reunión con las familias y medidas formativas.',
    'Reunión con el docente, horario de reforzamiento y seguimiento semanal.',
    'Inspección, compra de repuestos y reparación por el equipo de mantenimiento.',
    'Sesiones con orientación, coordinación con la familia y plan de seguimiento.',
    'Revisión de documentos, corrección en el sistema y entrega al interesado.'];
  resp_result text[] := array[
    'Los estudiantes cumplen los compromisos; no se reportaron nuevos hechos.',
    'El estudiante mejoró su participación y entrega de tareas.',
    'El espacio quedó operativo y seguro.',
    'El estudiante y su familia cuentan con pautas de apoyo.',
    'La información quedó corregida y verificada.'];
  comments text[] := array['', 'Me atendieron con amabilidad.', '', 'Todo bien, gracias.', 'Pudo ser más rápido.',
                           '', 'Explicaron claramente los pasos.', '', 'Hubo que insistir varias veces.', ''];

  targets constant integer[] := array[24, 72, 168, 360]; -- Crítica, Alta, Media, Baja
  managers uuid[];
  reporters uuid[];
  responsibles uuid[];

  k integer; n integer := 0; cat_idx integer; other_n integer[] := array[0, 0, 0, 0, 0];
  v_status text; v_priority text; v_category text; stage integer;
  v_code text; v_number integer; v_title text; v_description text;
  v_reporter uuid; v_responsible uuid; v_manager uuid; v_closer uuid; v_formal_by uuid; v_decider uuid;
  v_reg timestamptz; t_review timestamptz; t_assign timestamptz; t_start timestamptz; t_res timestamptz;
  t_clo timestamptz; t_cap timestamptz; t_formal timestamptz; t_sev timestamptz; t timestamptz;
  v_target integer; v_factor numeric; v_hours numeric;
  v_closure_id bigint; v_rating integer; v_resolved text;
  v_regime text; v_severity text; v_staff_reporter boolean; v_has_formal boolean;
  v_involved_id bigint; v_stmt_status text; v_stmt_by text;
  v_count integer := 0;
  v_deleted jsonb;
begin
  select * into v_inst from app.institutions where id = c_inst;
  if not found then
    raise exception 'No existe el colegio original (%).', c_inst;
  end if;
  if v_inst.prefix = 'DEMO' then
    raise notice 'El colegio ya es el Colegio Demo. No se hizo nada.';
    return;
  end if;
  if v_inst.prefix <> 'ER' then
    raise exception 'Se esperaba el colegio con prefijo ER y tiene %.', v_inst.prefix;
  end if;
  if coalesce(length(v_password), 0) < 10 then
    raise exception 'Indica la contraseña de las cuentas demo antes de ejecutar: set eduresuelve.demo_password = ''...'' (10+ caracteres).';
  end if;
  perform app.validate_password(v_password);

  -- ------------------------------------------------------------------
  -- 1. Limpieza total del colegio (los registros inmutables se liberan solo aquí)
  -- ------------------------------------------------------------------
  alter table app.follow_ups disable trigger follow_ups_immutable;
  alter table app.actas disable trigger actas_immutable;
  alter table app.surveys disable trigger surveys_immutable;
  alter table app.audit_logs disable trigger audit_logs_immutable;

  create temp table demo_codes on commit drop as select code from app.incidents where institution_id = c_inst;

  v_deleted := jsonb_build_object('incidencias', (select count(*) from demo_codes),
                                  'actas', (select count(*) from app.actas where incident_code in (select code from demo_codes)),
                                  'auditoria', (select count(*) from app.audit_logs where institution_id = c_inst));

  delete from app.notifications
  where incident_code in (select code from demo_codes)
     or user_id in (select id from app.users where institution_id = c_inst);
  delete from app.evidences where incident_code in (select code from demo_codes);      -- y sus partes (cascade)
  delete from app.surveys where incident_code in (select code from demo_codes);
  delete from app.actas where incident_code in (select code from demo_codes);
  delete from app.closures where incident_code in (select code from demo_codes);
  delete from app.resolutions where incident_code in (select code from demo_codes);
  delete from app.case_measures where incident_code in (select code from demo_codes);
  delete from app.case_meetings where incident_code in (select code from demo_codes);
  delete from app.case_referrals where incident_code in (select code from demo_codes);
  delete from app.case_participants where incident_code in (select code from demo_codes);
  delete from app.follow_ups where incident_code in (select code from demo_codes);
  delete from app.incidents where code in (select code from demo_codes);
  delete from app.audit_logs where institution_id = c_inst;
  delete from app.perf_samples where institution_id = c_inst;
  delete from app.incident_counters where institution_id = c_inst;
  -- Cuentas de prueba antiguas (sus sesiones se borran en cascada)
  delete from app.users where institution_id = c_inst and email like '%@example.com';

  -- ------------------------------------------------------------------
  -- 2. Colegio Demo
  -- ------------------------------------------------------------------
  update app.institutions set
    prefix = 'DEMO', name = 'Colegio Demo EduResuelve', codigo_modular = null, ruc = null,
    ugel = 'UGEL de demostración', region = 'Lima Metropolitana', address = 'Av. Ejemplo 123, Lima',
    director_name = 'Carmen Villanueva Ortiz', logo = null, status = 'Activa', status_reason = '', updated_at = now()
  where id = c_inst;

  -- ------------------------------------------------------------------
  -- 3. Cuentas ficticias, una por perfil
  -- ------------------------------------------------------------------
  insert into app.users (dni, nombres, apellidos, email, role, password_hash, must_change_password, institution_id, created_at)
  select x.dni, x.nombres, x.apellidos, x.email || c_domain, x.role,
         extensions.crypt(v_password, extensions.gen_salt('bf')), false, c_inst, timestamptz '2026-03-02 08:00-05'
  from (values
    ('00000101', 'Andrea',      'Salas Rojas',       'andrea.salas',     'Estudiante'),
    ('00000102', 'Kevin',       'Huamán Torres',     'kevin.huaman',     'Estudiante'),
    ('00000103', 'Patricia',    'Lozano Díaz',       'patricia.lozano',  'Docente'),
    ('00000104', 'Miguel Ángel','Vera Campos',       'miguel.vera',      'Orientador'),
    ('00000105', 'Rosa Elena',  'Quispe Mamani',     'rosa.quispe',      'Orientador'),
    ('00000106', 'Carmen',      'Villanueva Ortiz',  'carmen.villanueva','Administrador')
  ) as x(dni, nombres, apellidos, email, role)
  order by x.dni;

  select id into u_est1 from app.users where institution_id = c_inst and dni = '00000101';
  select id into u_est2 from app.users where institution_id = c_inst and dni = '00000102';
  select id into u_doc  from app.users where institution_id = c_inst and dni = '00000103';
  select id into u_ori1 from app.users where institution_id = c_inst and dni = '00000104';
  select id into u_ori2 from app.users where institution_id = c_inst and dni = '00000105';
  select id into u_dir  from app.users where institution_id = c_inst and dni = '00000106';

  -- ------------------------------------------------------------------
  -- 4. Incidencias simuladas (adaptado de 04_demo_ampliado.sql)
  -- ------------------------------------------------------------------
  create temp table demo_fu (
    incident_code text, kind text, previous_status text, new_status text, observation text,
    reason text, responsible_id uuid, user_id uuid, created_at timestamptz
  ) on commit drop;

  perform setseed(0.2027);
  managers := array[u_ori1, u_ori2, u_dir];
  reporters := array[u_est1, u_est2, u_doc, u_est1, u_est2, u_ori1];
  responsibles := array[u_doc, u_ori1, u_ori2, u_doc, u_dir];

  for k in 1..15 loop
    v_status := plan[k];
    stage := case v_status when 'Nuevo' then 0 when 'En revisión' then 1 when 'Descartado' then 1
                           when 'Asignado' then 2 when 'En atención' then 3 when 'Resuelto' then 4 else 5 end;
    v_priority := priorities[1 + (k - 1) % 10];
    v_category := cat_cycle[1 + (k - 1) % 10];
    cat_idx := array_position(categories, v_category);
    v_target := targets[array_position(array['Crítica','Alta','Media','Baja'], v_priority)];
    v_reporter := reporters[1 + (k - 1) % 6];
    v_staff_reporter := v_reporter in (u_doc, u_ori1);
    v_manager := managers[1 + (k - 1) % 3];
    v_responsible := responsibles[1 + (k * 7) % 5];
    if v_responsible = v_reporter then v_responsible := u_ori2; end if;

    if v_category = 'Convivencia' then
      n := n + 1;
      v_title := conv_titles[n];
      v_description := conv_descriptions[n];
      v_regime := conv_regimes[n];
      v_severity := conv_severity[n];
    else
      other_n[cat_idx] := other_n[cat_idx] + 1;
      v_title := other_titles[(cat_idx - 2) * 8 + 1 + (other_n[cat_idx] - 1) % 8];
      v_description := other_descriptions[cat_idx - 1];
      v_regime := 'Ninguno';
      v_severity := null;
    end if;

    -- Fechas repartidas en el año escolar: cerradas de abril a setiembre, resueltas en octubre, abiertas recientes
    if v_status in ('Cerrado', 'Descartado') then
      v_reg := timestamptz '2026-04-06 08:00-05' + (k * interval '11 days') + (random() * interval '9 hours');
    elsif v_status = 'Resuelto' then
      v_reg := timestamptz '2026-10-05 08:00-05' + (k * interval '1 day') + (random() * interval '8 hours');
    else
      v_reg := least(timestamptz '2026-11-16 08:00-05' + (k * interval '14 hours') + (random() * interval '6 hours'),
                     now() - interval '3 days');
    end if;

    v_factor := case when random() < 0.75 then 0.15 + random() * 0.8 else 1.05 + random() * 0.9 end;
    v_hours := greatest(4, v_target * v_factor);
    t_review := v_reg + (1 + random() * 10) * interval '1 hour';
    t_assign := t_review + (case when stage in (2, 3) then 2 + random() * 20 else v_hours * 0.15 end) * interval '1 hour';
    t_start := t_assign + (case when stage = 3 then 2 + random() * 20 else v_hours * 0.15 end) * interval '1 hour';
    t_res := greatest(t_start + interval '1 hour', least(v_reg + v_hours * interval '1 hour', now() - interval '6 hours'));
    t_clo := greatest(t_res + interval '1 hour', least(t_res + (2 + random() * 70) * interval '1 hour', now() - interval '3 hours'));
    t_cap := case when stage >= 4 then t_res - interval '10 minutes' else now() - interval '30 minutes' end;

    insert into app.incident_counters (institution_id, year, last)
    values (c_inst, extract(year from v_reg at time zone 'America/Lima')::int, 1)
    on conflict (institution_id, year) do update set last = app.incident_counters.last + 1
    returning last into v_number;
    v_code := format('DEMO-%s-%s', extract(year from v_reg at time zone 'America/Lima')::int, lpad(v_number::text, 4, '0'));

    insert into app.incidents (code, title, description, category, priority, status, incident_date, location,
                               involved_people, observations, reported_by, responsible_id, pending_reassignment,
                               registered_at, updated_at, institution_id)
    values (v_code, v_title, v_description, v_category, v_priority, v_status,
            ((v_reg at time zone 'America/Lima') - (floor(random() * 3) * interval '1 day'))::date,
            locations[1 + (k * 3) % 10],
            case when k % 9 = 0 then '' else involved[1 + (k - 1) % 8] end,
            case when k % 4 = 0 then 'Se solicitó información adicional a las personas involucradas.' else '' end,
            v_reporter,
            case when stage < 2 then null else v_responsible end,
            false, v_reg, v_reg, c_inst);

    insert into demo_fu values (v_code, 'Registro', null, 'Nuevo', 'Incidencia registrada.', null, null, v_reporter, v_reg);

    -- Registro formal (8.2): el personal lo hace al registrar; si reportó un estudiante, Orientación al revisar.
    -- Un reporte en revisión sigue pendiente de registro formal.
    v_has_formal := v_staff_reporter or (stage >= 1 and not (v_status = 'En revisión' and k = 10));
    if v_has_formal then
      v_formal_by := case when v_staff_reporter then v_reporter else v_manager end;
      t_formal := case when v_staff_reporter then v_reg + interval '2 minutes' else t_review - interval '5 minutes' end;
      update app.incidents set
        regime = v_regime,
        incident_time = time '07:30' + floor(random() * 16) * interval '30 minutes',
        immediate_actions = immediate[cat_idx],
        formal_registered_by = v_formal_by,
        formal_registered_at = t_formal
      where code = v_code;
      insert into demo_fu values (v_code, 'Registro formal', 'Nuevo', 'Nuevo',
        'Registro formal del incidente. Régimen: ' || v_regime || '.', null, null, v_formal_by, t_formal);
    end if;

    if stage >= 1 then
      insert into demo_fu values (v_code, 'Cambio de estado', 'Nuevo', 'En revisión', 'Se revisaron los antecedentes del caso.',
                                  null, null, v_manager, t_review);
    end if;
    if v_status = 'Descartado' then
      insert into demo_fu values (v_code, 'Cambio de estado', 'En revisión', 'Descartado', 'Se descarta tras la revisión.',
        'La situación no corresponde a una incidencia educativa; se derivó al área correspondiente.', null, v_manager,
        t_review + (2 + random() * 20) * interval '1 hour');
    end if;
    if stage >= 2 then
      insert into demo_fu values (v_code, 'Asignación', 'En revisión', 'Asignado', 'Caso asignado para su atención.', null,
                                  v_responsible, v_manager, t_assign);
    end if;
    if stage >= 3 then
      insert into demo_fu values (v_code, 'Cambio de estado', 'Asignado', 'En atención', 'Se inició la atención del caso.',
                                  null, null, v_responsible, t_start);
      if stage = 3 and k % 2 = 1 then
        insert into demo_fu values (v_code, 'Observación', 'En atención', 'En atención', 'Se coordinó una reunión de seguimiento.',
                                    null, null, v_responsible, least(t_start + (2 + random() * 24) * interval '1 hour', t_cap));
      end if;
    end if;

    -- Caso de convivencia (D.S. 021-2026-MINEDU; R.M. 383-2025-MINEDU)
    if v_category = 'Convivencia' and v_has_formal and stage >= 1 and v_status <> 'Descartado' then
      v_stmt_status := case when n = 3 then 'Se abstuvo' else 'Registrada' end;
      v_stmt_by := case when v_stmt_status <> 'Registrada' then null when n % 2 = 1 then 'Estudiante' else 'Padre, madre o apoderado' end;
      t := least(t_review + interval '30 minutes', t_cap);
      insert into app.case_participants (incident_code, role, full_name, dni, grade_section, statement, statement_status,
                                         statement_by, statement_at, created_by, created_at)
      values (v_code, 'Estudiante involucrado', students[2 * n - 1], '000002' || lpad((n * 7)::text, 2, '0'), grades[1 + n % 6],
              case when v_stmt_status = 'Registrada' then 'Señala que hubo un malentendido previo con su compañero y reconoce lo ocurrido.' else '' end,
              v_stmt_status, v_stmt_by, case when v_stmt_status <> 'Pendiente' then t + interval '1 hour' end, v_manager, t)
      returning id into v_involved_id;
      insert into app.case_participants (incident_code, role, full_name, grade_section, statement, statement_status,
                                         statement_by, statement_at, created_by, created_at)
      values (v_code, 'Estudiante afectado', students[2 * n], grades[1 + n % 6],
              'Refiere que no es la primera vez que ocurre y que se sintió afectado frente a sus compañeros.',
              'Registrada', 'Padre, madre o apoderado', t + interval '90 minutes', v_manager, t + interval '5 minutes');
      insert into demo_fu values (v_code, 'Convivencia', null, null, 'Agregó a una persona (estudiante señalado).', null, null, v_manager, t);
      insert into demo_fu values (v_code, 'Convivencia', null, null, 'Agregó a una persona (estudiante afectado).', null, null,
                                  v_manager, t + interval '5 minutes');
      insert into demo_fu values (v_code, 'Convivencia', null, null, 'Consignó la versión de los hechos (estudiante señalado).',
                                  null, null, v_manager, t + interval '1 hour');
      if n % 2 = 0 then
        insert into app.case_participants (incident_code, role, full_name, grade_section, statement_status, created_by, created_at)
        values (v_code, 'Testigo', witnesses[1 + (n / 2) % 4], grades[1 + n % 6], 'Pendiente', v_manager, t + interval '10 minutes');
        insert into demo_fu values (v_code, 'Convivencia', null, null, 'Agregó a una persona (testigo).', null, null,
                                    v_manager, t + interval '10 minutes');
      end if;

      if v_severity is not null then
        t_sev := least(case when n = 3 then v_reg + interval '30 hours' else t_review + interval '2 hours' end, t_cap);
        update app.incidents set severity = v_severity,
          director_notified_at = case when v_severity <> 'Leve' then t_sev end
        where code = v_code;
        insert into demo_fu values (v_code, 'Convivencia', null, null, 'Actualizó gravedad: ' || v_severity || '.', null, null, v_manager, t_sev);
        if v_severity <> 'Leve' then
          t := least(t_sev + (1 + random() * 5) * interval '1 hour', t_cap);
          update app.incidents set director_ack_by = u_dir, director_ack_at = t where code = v_code;
          insert into demo_fu values (v_code, 'Convivencia', null, null,
            'Dirección tomó conocimiento de la falta ' || lower(v_severity) || '.', null, null, u_dir, t);
        end if;
      end if;

      if conv_violence[n] is not null then
        t := least(t_review + interval '3 hours', t_cap);
        update app.incidents set violence_type = conv_violence[n], violence_modality = 'Entre estudiantes',
          siseve_code = 'SV-2026-' || lpad((4100 + k * 7)::text, 6, '0'), book_folio = lpad((n + 4)::text, 3, '0')
        where code = v_code;
        insert into demo_fu values (v_code, 'Convivencia', null, null,
          'Actualizó tipo de violencia: ' || conv_violence[n] || '; modalidad: Entre estudiantes; código SíseVe; folio del Libro de Registro.',
          null, null, v_manager, t);
      end if;
      if conv_referral[n] is not null then
        t := least(t_review + interval '6 hours', t_cap);
        insert into app.case_referrals (incident_code, entity, office_number, referral_date, notes, created_by, created_at)
        values (v_code, conv_referral[n], 'Oficio N.° ' || lpad((10 + n)::text, 3, '0') || '-2026-IE/D',
                (t at time zone 'America/Lima')::date, 'Comunicación del caso según el protocolo.', v_manager, t);
        insert into demo_fu values (v_code, 'Convivencia', null, null,
          'Derivó el caso a ' || conv_referral[n] || ' (oficio N.° ' || lpad((10 + n)::text, 3, '0') || '-2026-IE/D).', null, null, v_manager, t);
      end if;

      if stage >= 3 and v_severity is not null then
        v_decider := case when v_severity = 'Leve' then v_responsible else u_dir end;
        t := least(t_start + interval '2 hours', t_cap);
        insert into app.case_measures (incident_code, participant_id, kind, description, is_separation, decided_by, decided_at)
        values (v_code, v_involved_id,
                case v_severity when 'Leve' then 'Formativa' when 'Grave' then 'Correctiva' else 'Disciplinaria' end,
                case v_severity
                  when 'Leve' then 'Diálogo reflexivo con Orientación y compromiso escrito de respeto hacia sus compañeros.'
                  when 'Grave' then 'Reparación del daño y acompañamiento semanal de Orientación durante un mes.'
                  else 'Separación temporal de las actividades extracurriculares por el resto del bimestre, con plan de acompañamiento.' end,
                v_severity = 'Muy grave', v_decider, t);
        insert into demo_fu values (v_code, 'Convivencia', null, null,
          'Registró una medida ' || case v_severity when 'Leve' then 'formativa' when 'Grave' then 'correctiva' else 'disciplinaria' end || '.',
          null, null, v_decider, t);
      end if;

      if stage >= 4 then
        t := least(t_start + interval '4 hours', t_cap);
        insert into app.case_meetings (incident_code, meeting_date, attendees, agreements, signature_status, created_by, created_at)
        values (v_code, (t at time zone 'America/Lima')::date,
                'Madre o padre de los estudiantes, tutor del aula y orientadora',
                '1) La familia acompañará los compromisos en casa. 2) El tutor informará el avance cada semana durante un mes. 3) Nueva reunión si se repiten los hechos.',
                case when n = 3 then 'Se negó a firmar' else 'Firmada' end, v_responsible, t);
        insert into demo_fu values (v_code, 'Convivencia', null, null,
          'Registró la reunión con la familia del ' || to_char(t at time zone 'America/Lima', 'DD/MM/YYYY') || '.', null, null, v_responsible, t);
      end if;
    end if;

    if stage >= 4 then
      insert into app.resolutions (incident_code, summary, actions_taken, result, observations, resolution_date, registered_by, registered_at)
      values (v_code, resp_summary[cat_idx], resp_actions[cat_idx], resp_result[cat_idx],
              case when k % 3 = 0 then 'Se recomienda seguimiento en el próximo bimestre.' else '' end,
              (t_res at time zone 'America/Lima')::date, v_responsible, t_res);
      insert into demo_fu values (v_code, 'Cambio de estado', 'En atención', 'Resuelto',
                                  'Resolución registrada: ' || resp_summary[cat_idx], null, null, v_responsible, t_res);
    end if;

    if stage = 5 then
      v_closer := case when managers[1 + k % 3] = v_reporter then managers[1 + (k + 1) % 3] else managers[1 + k % 3] end;
      insert into app.closures (incident_code, observations, closed_by, closed_at)
      values (v_code, case when k % 2 = 0 then 'Se verificó la resolución con las personas involucradas.' else '' end, v_closer, t_clo)
      returning id into v_closure_id;
      insert into demo_fu values (v_code, 'Cambio de estado', 'Resuelto', 'Cerrado', 'Incidencia cerrada tras confirmar la resolución.',
                                  null, null, v_closer, t_clo);

      if v_reporter <> v_responsible and v_reporter <> v_closer and random() < 0.9 then
        v_rating := case
          when v_factor > 1 then 1 + floor(random() * 4)::int
          else (array[5, 5, 5, 5, 5, 4, 4, 4, 3, 2])[1 + floor(random() * 10)::int]
        end;
        v_resolved := case when v_rating >= 4 then 'Sí' when v_rating = 3 then 'Parcialmente' else
                        case when random() < 0.5 then 'No' else 'Parcialmente' end end;
        insert into app.surveys (incident_code, closure_id, user_id, rating, resolved, speed_rating, comment, created_at)
        values (v_code, v_closure_id, v_reporter, v_rating, v_resolved,
                greatest(1, least(5, v_rating + case when v_factor > 1 then -1 else 0 end)),
                comments[1 + (k * 3) % 10], least(t_clo + (3 + random() * 48) * interval '1 hour', now() - interval '1 hour'));
      end if;
    end if;
  end loop;

  insert into app.follow_ups (incident_code, kind, previous_status, new_status, observation, reason, responsible_id, user_id, created_at)
  select d.incident_code, d.kind,
         coalesce(d.previous_status, s.status), coalesce(d.new_status, s.status),
         d.observation, d.reason, d.responsible_id, d.user_id, d.created_at
  from demo_fu d
  cross join lateral (
    select coalesce((select x.new_status from demo_fu x
                     where x.incident_code = d.incident_code and x.kind in ('Registro', 'Cambio de estado', 'Asignación')
                       and x.created_at <= d.created_at
                     order by x.created_at desc limit 1), 'Nuevo') status
  ) s
  order by d.created_at, d.incident_code;

  update app.incidents i set updated_at = f.last
  from (select incident_code, max(created_at) last from app.follow_ups group by incident_code) f
  where f.incident_code = i.code and i.institution_id = c_inst;

  insert into app.audit_logs (created_at, user_id, user_label, dni, action, module, entity_id, description, institution_id)
  select f.created_at, u.id, u.nombres || ' ' || u.apellidos, u.dni,
         case when f.kind = 'Registro' then 'Registro de incidencia'
              when f.kind = 'Registro formal' then 'Registro formal'
              when f.kind = 'Convivencia' then 'Datos del caso'
              when f.kind = 'Asignación' then 'Asignación'
              when f.kind = 'Observación' then 'Seguimiento'
              when f.new_status = 'Resuelto' then 'Resolución'
              when f.new_status = 'Cerrado' then 'Cierre'
              when f.new_status = 'Descartado' then 'Descarte'
              else 'Cambio de estado' end,
         case when f.kind = 'Registro' then 'Incidencias'
              when f.kind in ('Registro formal', 'Convivencia') then 'Convivencia'
              when f.new_status = 'Resuelto' and f.kind = 'Cambio de estado' then 'Resolución'
              when f.new_status = 'Cerrado' and f.kind = 'Cambio de estado' then 'Cierre'
              else 'Seguimiento' end,
         f.incident_code,
         case when f.previous_status is null then 'Registró la incidencia.'
              when f.kind = 'Observación' then 'Agregó una observación.'
              when f.kind in ('Registro formal', 'Convivencia') then f.observation
              else f.previous_status || ' → ' || f.new_status || '.' end,
         c_inst
  from app.follow_ups f join app.users u on u.id = f.user_id
  where f.incident_code like 'DEMO-%';

  insert into app.audit_logs (created_at, user_id, user_label, dni, action, module, entity_id, description, institution_id)
  select s2.created_at, u.id, u.nombres || ' ' || u.apellidos, u.dni, 'Respuesta de encuesta', 'Encuestas', s2.incident_code,
         format('Satisfacción %s/5, rapidez %s/5, ¿resuelto?: %s.', s2.rating, s2.speed_rating, s2.resolved), c_inst
  from app.surveys s2 join app.users u on u.id = s2.user_id
  where s2.incident_code like 'DEMO-%';

  -- Actas de las resueltas y cerradas (RN-011), con el encabezado del Colegio Demo
  v_count := app.backfill_actas();
  -- La emisión se registró con la hora actual: se lleva a la fecha de cada acta
  update app.audit_logs a set created_at = x.issued_at
  from app.actas x
  where a.action = 'Emisión de acta' and a.entity_id = x.incident_code and a.created_at >= now() - interval '5 minutes'
    and a.description like 'Acta ' || x.number || ' %';

  insert into app.audit_logs (user_label, action, module, entity_id, description, institution_id)
  values ('Sistema', 'Carga de datos de demostración', 'Sistema', 'DEMO',
          format('Colegio Demo: se borraron los datos de prueba anteriores (%s) y se cargaron 15 incidencias SIMULADAS con nombres ficticios y %s actas. Script 05_colegio_demo.sql.',
                 v_deleted, v_count), c_inst);

  alter table app.follow_ups enable trigger follow_ups_immutable;
  alter table app.actas enable trigger actas_immutable;
  alter table app.surveys enable trigger surveys_immutable;
  alter table app.audit_logs enable trigger audit_logs_immutable;

  raise notice 'Colegio Demo listo: % incidencias, % actas. Borrado: %', 15, v_count, v_deleted;
end;
$$;
