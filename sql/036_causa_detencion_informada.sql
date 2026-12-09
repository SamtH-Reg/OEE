-- =====================================================================
--  036 · «Detención informada»: las horas que se cargan a mano en
--  «Horas del corte» son tiempo detenido que informa el turno.
-- =====================================================================

insert into codigos_causa (codigo, categoria_id, descripcion, es_planificada, activo, direccion)
select 'OPE-DET-INFO', c.id, 'Detención informada', false, true, 'abajo'
  from categorias_falla c
 where c.nombre = 'Operativa'
   and not exists (select 1 from codigos_causa x where lower(x.descripcion) = 'detención informada');
