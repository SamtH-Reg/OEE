-- 040 · Funciones de cada línea y cuántas personas trabajan en cada una.
-- Al detenerse la línea, el tablero muestra qué funciones quedan afectadas y con
-- cuánta gente. Se administran en Ajustes -> Líneas -> Funciones (o pegando el listado).

create table if not exists linea_funciones (
  id        serial primary key,
  linea_id  integer not null references lineas(id) on delete cascade,
  nombre    text not null,
  personas  integer not null default 0,
  orden     smallint not null default 1
);

create index if not exists linea_funciones_linea_idx on linea_funciones (linea_id, orden);

-- Punto de partida: las tres funciones de una línea de filete, con la dotación de la
-- línea repartida en partes iguales. Se corrige desde Ajustes (nombre y personas).
insert into linea_funciones (linea_id, nombre, personas, orden)
select l.id, f.nombre,
       (coalesce(l.personas_afectadas, 0) / 3)
         + case when f.orden <= (coalesce(l.personas_afectadas, 0) % 3) then 1 else 0 end,
       f.orden
  from lineas l
  cross join (values ('ABASTECIMIENTO', 1), ('FILETEO', 2), ('RECORTE', 3)) as f(nombre, orden)
 where l.codigo in ('LINEA-A', 'LINEA-B', 'LINEA-C')
   and not exists (select 1 from linea_funciones x where x.linea_id = l.id);
