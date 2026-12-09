-- =====================================================================
--  039 · Registro de acciones por equipo (histórico individual)
--
--  Cada equipo lleva su propio registro de intervenciones (reparación,
--  cambio de equipo, ajuste, otro) con su fecha, detalle y responsable.
--  Puede venir de una parada (parada_id) o cargarse suelto, para que el
--  histórico del equipo no dependa de que la parada siga existiendo.
-- =====================================================================

create table if not exists equipo_acciones (
  id          serial primary key,
  maquina_id  integer not null references maquinas(id) on delete cascade,
  parada_id   integer references registro_paradas(id) on delete set null,
  tipo        text not null default 'reparacion'
              check (tipo in ('reparacion', 'cambio_equipo', 'ajuste', 'otro')),
  detalle     text,
  responsable text,
  ocurrido_en timestamptz not null default now(),
  creado_por  text
);

create index if not exists ix_equipo_acciones_maquina
  on equipo_acciones (maquina_id, ocurrido_en desc);

-- lo que ya estaba anotado en las paradas pasa al histórico del equipo
insert into equipo_acciones (maquina_id, parada_id, tipo, detalle, responsable, ocurrido_en)
select p.maquina_id, a.parada_id, a.tipo, a.detalle, a.responsable, coalesce(a.ocurrido_en, now())
  from parada_acciones a
  join registro_paradas p on p.id = a.parada_id
 where not exists (select 1 from equipo_acciones x where x.parada_id = a.parada_id and x.detalle is not distinct from a.detalle);
