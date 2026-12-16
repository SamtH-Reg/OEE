-- 041 · El turno Día arranca a las 05:00
-- La asistencia de UCO empieza a las 05:00 (el proceso del día arranca ahí), pero
-- los turnos estaban en Día 08:00-20:00 / Noche 20:00-08:00: entre las 05:00 y
-- las 08:00 el tablero cargaba la Noche de la FECHA ANTERIOR, así que un armado
-- hecho a las 07:50 quedaba con la fecha de ayer.
-- Ahora: Día 05:00-20:00 y Noche 20:00-05:00 (la noche sigue perteneciendo a la
-- fecha en que empieza; de 00:00 a 05:00 todavía es la noche del día anterior).

update turnos set hora_inicio = '05:00', hora_fin = '20:00' where nombre = 'Día';
update turnos set hora_inicio = '20:00', hora_fin = '05:00' where nombre = 'Noche';

alter table turnos alter column hora_inicio set default '05:00';
alter table turnos alter column hora_fin    set default '20:00';

create or replace function fn_asegurar_turno(p_momento timestamptz default now())
returns bigint
language plpgsql as $fn$
declare
    v_hoy  date;
    v_id   bigint;
begin
    v_id := fn_turno_para(p_momento);
    if v_id is not null then
        return v_id;
    end if;

    v_hoy := (p_momento at time zone 'America/Punta_Arenas')::date;

    -- Se crean el día en curso y el anterior: a las 02:00 el turno vigente
    -- es la Noche que empezó ayer (termina a las 05:00).
    insert into turnos (fecha, nombre, supervisor, hora_inicio, hora_fin)
    values (v_hoy,         'Día',   'Supervisor turno', '05:00', '20:00'),
           (v_hoy,         'Noche', 'Supervisor turno', '20:00', '05:00'),
           (v_hoy - 1,     'Día',   'Supervisor turno', '05:00', '20:00'),
           (v_hoy - 1,     'Noche', 'Supervisor turno', '20:00', '05:00')
    on conflict (fecha, nombre) do nothing;

    return fn_turno_para(p_momento);
end $fn$;
