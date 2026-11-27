-- =====================================================================
--  035 · Carga de paradas del papel «Paradas máquinas Trio · Noviembre»
--  Datos confirmados por José el 27-nov-2026.
--  Se cargan cerradas, origen 'importado', con el turno Día de cada fecha.
-- =====================================================================

-- causa que pidió textualmente ("Cambio de cuchillas")
insert into codigos_causa (codigo, categoria_id, descripcion, es_planificada, activo, direccion)
select 'CAMBIO-CUCHILLAS', c.id, 'Cambio de cuchillas', false, true, 'abajo'
  from categorias_falla c where c.nombre = 'Mecánica'
   and not exists (select 1 from codigos_causa x where lower(x.descripcion) = lower('Cambio de cuchillas'));

-- turnos Día de los días que faltan
insert into turnos (fecha, nombre, hora_inicio, hora_fin, cerrado, supervisor)
select d::date, 'Día', '08:00', '20:00', true, 'carga del papel'
  from (values ('2026-11-10'), ('2026-11-12'), ('2026-11-21')) as t(d)
 where not exists (select 1 from turnos x where x.fecha = d::date and x.nombre = 'Día');

-- las 8 paradas (no duplica si ya están cargadas)
with datos(fecha, hora, equipo, causa, minutos, papel) as (
  values
    ('2026-11-10', '10:00', 'TRIO 1', 'Perdida Liquido Freon',        15, 'Problema de congelación, se llama a mantención'),
    ('2026-11-19', '08:00', 'TRIO 2', 'Perdida Liquido Freon',        40, 'no congela, entra mantención, carga de freón'),
    ('2026-11-20', '07:30', 'TRIO 2', 'Falla de contacto',            11, 'no prende (problema eléctrico)'),
    ('2026-11-21', '09:33', 'TRIO 3', 'Cinta trabada',                18, 'cuchilla: la cinta se fue hacia atrás, se cambia a Trio 2'),
    ('2026-11-25', '13:00', 'TRIO 1', 'Cinta trabada',                15, 'cambio de cuchilla por corte de cinta'),
    ('2026-11-24', '14:00', 'TRIO 1', 'Cambio de cuchillas',          20, 'problemas con los raspadores, se solicita cambio'),
    ('2026-11-18', '15:46', 'TRIO 4', 'Placa del separador gastada',  30, 'fuera de servicio por recalentamiento / rozamiento de plato'),
    ('2026-11-12', '10:00', 'TRIO 4', 'Guías desalineadas',           20, 'guía y cuchilla, se cambia cuchilla')
),
lista as (
  select (d.fecha || ' ' || d.hora || ':00-03')::timestamptz as inicio,
         d.minutos, d.papel,
         m.id as maquina_id,
         c.id as causa_id,
         (select lm.linea_id from linea_maquinas lm where lm.maquina_id = m.id order by lm.linea_id limit 1) as linea_id,
         (select t.id from turnos t where t.fecha = d.fecha::date and t.nombre = 'Día' limit 1) as turno_id
    from datos d
    join maquinas m on upper(m.nombre_corto) = d.equipo
    join codigos_causa c on lower(c.descripcion) = lower(d.causa)
)
insert into registro_paradas
  (maquina_id, codigo_causa_id, turno_id, hora_inicio, hora_fin, estado, linea_id,
   origen, impacto, alcance, comentarios_operador, creado_por)
select l.maquina_id, l.causa_id, l.turno_id, l.inicio,
       l.inicio + make_interval(mins => l.minutos), 'cerrada', l.linea_id,
       'importado', 'Total', 'maquina', 'Papel noviembre: ' || l.papel, 'carga del papel'
  from lista l
 where l.turno_id is not null
   and not exists (select 1 from registro_paradas p
                    where p.maquina_id = l.maquina_id and p.hora_inicio = l.inicio);
