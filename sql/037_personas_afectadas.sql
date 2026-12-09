-- =====================================================================
--  037 · Personas afectadas por línea (para H.H. perdidas)
--
--  Cuando falla una Trío se detienen las funciones ABASTECIMIENTO TRIO,
--  ORDEN FILETE y RECORTE de esa línea. Se guarda la dotación de esas
--  tres funciones; las H.H. se calculan con esa dotación dividida por la
--  cantidad de Tríos que tiene la línea (dos Tríos en la misma línea se
--  reparten la gente).
--  Rige desde el 09-12-2026: los registros anteriores siguen con 15.
-- =====================================================================

alter table lineas add column if not exists personas_afectadas integer;

-- dotación de hoy (asistencia 09-12-2026, funciones ABASTECIMIENTO TRIO +
-- ORDEN FILETE + RECORTE):  A 12 · B 12 · C 20 (dos Tríos) · D sin funciones de Trío
update lineas set personas_afectadas = 12 where codigo in ('LINEA-A', 'LINEA-B');
update lineas set personas_afectadas = 20 where codigo = 'LINEA-C';
update lineas set personas_afectadas = 0  where codigo = 'LINEA-D';
