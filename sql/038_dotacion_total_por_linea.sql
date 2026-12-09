-- =====================================================================
--  038 · Dotación total por línea (para personas afectadas / H.H.)
--
--  Se usa el total de la línea en la asistencia (no sólo las 3 funciones
--  del Trío). Números del tablero de producción del 09-12-2026:
--      línea 1: 13 · A: 33 · B: 33 · C: 40 · D: 5 · EMPAQUE: 52
--  Los 13 que pasaron de D a 1 durante el día se cuentan en la línea donde
--  estaban al momento de la parada, por eso D y 1 no se suman juntas.
--  El Túnel IQF no pertenece a una línea: lleva su propia dotación (52).
-- =====================================================================

alter table maquinas add column if not exists personas_afectadas integer;

update lineas set personas_afectadas = 33 where codigo = 'LINEA-A';
update lineas set personas_afectadas = 33 where codigo = 'LINEA-B';
update lineas set personas_afectadas = 40 where codigo = 'LINEA-C';
update lineas set personas_afectadas = 5  where codigo = 'LINEA-D';

update maquinas set personas_afectadas = 52 where nombre_corto ilike '%Túnel%';
