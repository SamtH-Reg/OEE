-- 042 · Tramos por linea (cambio de proceso por linea, no corte global)
-- Cada linea del turno (clave de la asistencia: 1, 2, 3, A, ..., EMPAQUE,
-- SUBPRODUCTO) tiene sus tramos: desde/hasta con la especie y producto que
-- estuvo haciendo. La linea es una sola (clave); al cambiar de producto se
-- actualiza su nombre/especie/producto y sus secciones, no se crea otra linea.

alter table lineas add column if not exists clave text;

create table if not exists turno_linea_tramos (
    id          bigserial primary key,
    turno_id    bigint   not null references turnos(id) on delete cascade,
    linea_id    integer  not null references lineas(id) on delete cascade,
    clave       text,
    desde       timestamptz not null,
    hasta       timestamptz,
    especie_id  integer  references especies(id),
    producto_id integer  references productos(id),
    nombre      text,
    constraint ck_turno_linea_tramos_rango check (hasta is null or hasta >= desde)
);
create unique index if not exists ux_turno_linea_tramos_desde
    on turno_linea_tramos (turno_id, linea_id, desde);
create index if not exists ix_turno_linea_tramos_turno
    on turno_linea_tramos (turno_id, clave, desde);
