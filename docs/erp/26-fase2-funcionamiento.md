# 26 · FASE 2 — Funcionamiento, estados, planificación, compras, capital y costos

## 1. Arquitectura

- **Base de datos** (dos migraciones aditivas):
  - `20261210010000_fase2_diagnostico.sql`: herramientas, configuración temporal, diagnóstico, catálogo, resultados, importaciones, averías y ajustes.
  - `20261210020000_fase2_planificacion.sql`: planes, reservas, solicitudes, capital, cierre, localizadores, panel y costo actualizado.
- **Comandos** (transaccionales, idempotentes por clave en `workshop_operations`):
  - `erp_fase2_command`: diagnóstico, herramientas, averías y catálogo.
  - `erp_plan_command`: planes, reservas, compras, capital, importación y cierre.
- **Lecturas**:
  - `erp_fase2_read`, `erp_fase2_tools`, `erp_fase2_dashboard`;
  - `erp_unit_locator`, `erp_component_locator`;
  - `erp_plans_list`, `erp_plan_summary`;
  - `erp_unit_cost_view` (solo con `profitability.view`).
- **Interfaz**:
  - ficha del Taller, pestaña «Fase 2 · Diagnóstico»: diagnóstico, herramientas, averías, costo y cierre. La alerta de averías aparece arriba de la ficha en todas las pestañas;
  - `/admin/fase2`: panel, buscador, planes, herramientas y ajustes;
  - `/admin/fase2/plan/[id]`: plan por lote o individual.
- **Reutilizado sin duplicar**:
  - `product_units` (equipos, piezas y herramientas), QR STU/STUM/STUD, `UBI:`;
  - `workshop_events` (historial `fase2.*`);
  - `component_move` (instalar y retirar definitivamente, con su costo);
  - `cost_entries` (gastos `repair` de correctivos), `unit_cost_allocations` (doc 23);
  - estación y sesión validadas (`erp_current_station`), Reparación (`part_review`, `repair_send`), compras de equipos y lotes de remate.

## 2. Estados (sin un campo único)

| Dimensión | Dónde vive |
|---|---|
| Diagnóstico | `workshop_diagnoses.status` (en proceso / aprobado / pendiente de correctivo / cancelado) y `power_result` |
| Averías | `workshop_faults.status` (detectada … solucionada), con historial en `workshop_fault_events` |
| Planificación | `config_plan_units` + `config_plans.status` |
| Componentes | `component_reservations` (activa / liberada / consumida) |
| Financiero | `erp_unit_updated_cost` (provisional si falta algo) |
| Comercial | `product_units.status` (sin cambios: la FASE 2 nunca publica) |
| Ubicación | `product_units.location_id` + `workshop_locations.purposes` |

La **etapa** que se muestra se calcula con `erp_fase2_stage`:
1. pendiente de diagnóstico → diagnóstico en proceso;
2. pendiente de correctivo / correctivo en proceso / pendiente de verificar reparación;
3. pendiente de definir configuración → planificada → pendiente de componentes → componentes reservados → ensamble en proceso;
4. pendiente de verificación final → hardware verificado;
5. **FASE 2 completada — Listo para alistamiento**.

Las transiciones las valida la base: no se salta una comprobación cambiando un estado a mano.

## 3. Herramientas de prueba

- Una herramienta es una pieza del inventario con `operational_use='diagnostic_tool'`. Tiene su QR STUM/STUD, estado, ubicación e historial.
- Un disparador impide instalarla de forma definitiva, venderla o reservarla. Tampoco aparece en el buscador de piezas ni en los faltantes.
- **Instalación temporal**: `workshop_temp_changes`.
  - Como máximo una fila abierta por pieza: nunca está en dos equipos.
  - Guarda quién, cuándo, estación y sesión.
  - No cambia la configuración permanente ni transfiere costo.
  - Si la sesión se cae, la asignación queda abierta hasta que alguien confirme la devolución.
- **Pieza propia retirada para probar** (`own_removed`): exige dónde queda custodiada. No es despiece: la pieza sigue en la configuración permanente. Al reinstalarla se cierra el movimiento. Un retiro definitivo posterior (`component_move`) lo cierra solo.
- **Tres configuraciones**: inicial (recepción), permanente (`installed_in_unit_id`) y temporal (permanente más los cambios abiertos).
- No se puede aprobar un diagnóstico ni cerrar la FASE 2 con herramientas o piezas propias fuera de lugar.

## 4. Diagnóstico manual

1. Escanear el equipo y abrir la pestaña «Fase 2». Se ve todo lo de la FASE 1 (ficha, componentes, fotos, historial).
2. **Iniciar diagnóstico**. Queda un responsable; otro técnico solo lo toma escribiendo un motivo.
3. **Encendido**: sí / no / enciende pero no inicia / intermitente / pendiente.
4. **Pruebas por categoría**, cada una con un botón por resultado. Se guarda al tocar (guardado automático):
   - «No aplica» exige justificación;
   - una prueba sin hacer no cuenta como aprobada;
   - no hay «aprobar todo».
5. Una falla abre el formulario de avería ya relleno.
6. **Aprobar** exige:
   - que encienda;
   - las obligatorias aplicables aprobadas (o «no aplica» justificado);
   - ninguna avería bloqueante;
   - las herramientas devueltas.
7. **Dejar pendiente de correctivo** exige al menos una avería. El equipo se ubica en Bodega o en correctivos (movimiento normal del Taller) y se sigue con otro.

El catálogo de pruebas lo administra el administrador (Fase 2 → Ajustes): se pueden agregar pruebas, desactivarlas, marcarlas obligatorias o limitarlas a portátil o escritorio.

## 5. Averías y correctivos

- Cada avería es un registro propio. Tiene categoría, prueba relacionada, gravedad, si es bloqueante, posible solución, repuesto y causa.
- **Sé solucionarla**: se registra la causa, el procedimiento, los minutos, las piezas intervenidas y el gasto directo. El gasto crea un `cost_entries` de categoría `repair`; sin gasto no se crea nada. La avería pasa a «Pendiente de verificación».
- **Verificar**: «funciona» la marca solucionada; «sigue fallando» la devuelve a pendiente de correctivo. Solucionar sin verificar está bloqueado en la base.
- **No puedo solucionarla**: pasa a pendiente de correctivo, o a pendiente de repuesto si se indica uno, con el motivo y lo comprobado.
- **Reabrir**: con motivo. El historial se conserva y no se puede editar.
- Si se usa un repuesto del inventario, se instala con el flujo existente («Reparación» o «Componentes»). Así se descuenta del inventario y su costo se transfiere una sola vez.

## 6. Buscador general

Está en `/admin/fase2` → Buscar.

- **Equipos**: filtros combinables por código, serial, modelo, marca, procesador, generación, RAM (GB y tecnología), disco (GB y tipo), batería, lote, producto, ubicación (incluye sububicaciones), fase, estado comercial, averías activas, texto de falla y trabajos pendientes.
  - Cada resultado muestra la **configuración permanente** (nunca la temporal), la etapa y si está disponible para venta o en procesamiento.
- **Piezas**: código, características, estado, dónde está, procedencia, reserva y costo (solo con permiso de rentabilidad). Sin herramientas de prueba ni piezas retiradas.

## 7. Planificación por lote (administrador o supervisor)

1. Fase 2 → Planificación → **Nuevo plan**, con el lote o sin lote (individual).
2. Se agregan **configuraciones objetivo**:
   - RAM total, disco (GB, SSD/HDD, interfaz SATA / M.2 SATA / NVMe), batería, otros componentes y cantidad;
   - producto comercial opcional, del que se muestran las unidades listas para vender.
3. Se marcan los **equipos del lote** y se asignan a una configuración. Un equipo de otro lote se rechaza.
4. Para cada equipo, el ERP muestra qué se conserva, qué se retira y qué falta:
   - la RAM soldada y la extraíble que se conserva cuentan; solo se pide la diferencia (4 GB soldada + objetivo 8 GB = **un módulo de 4 GB**, no de 8);
   - si la diferencia no es un módulo estándar, se reemplazan los extraíbles;
   - un disco que ya cumple se conserva;
   - si no se conoce la tecnología o la interfaz, se marca «compatibilidad por verificar».
5. **Faltantes consolidados** por grupo (tipo · tecnología · formato · capacidad), con DDR3/DDR4/DDR5 y SATA/NVMe por separado:
   - requeridas, reservadas para el plan, disponibles sin reservar, compras pendientes;
   - **faltan hoy** y **faltan después de las compras**.
6. Lo disponible solo cuenta piezas **funcionales, sueltas, del inventario y sin reserva**. No cuenta herramientas, defectuosas, sin probar ni reservadas para otro plan. Lo que aún no se ha retirado físicamente no se cuenta como disponible.
7. **Reservar disponibles**: toma piezas libres que coinciden. Una pieza tiene una sola reserva activa, y una pieza reservada no se instala en otro equipo o plan. La reserva no transfiere costo.
8. Cambiar un objetivo recalcula las necesidades y **libera las reservas que sobran**. Cada cambio queda en el historial de versiones del plan.
9. Se puede completar un equipo apenas tenga sus piezas, sin esperar el resto del lote.

## 8. Faltantes, precios y capital adicional

- **Costo unitario estimado**, en este orden:
  1. cotización o precio manual del plan;
  2. último costo de compra de una pieza igual.
  - Sin dato queda **«pendiente de cotizar»**: nunca se convierte en 0, y el capital se marca **incompleto**.
- **Capital adicional** = faltantes de hoy × costo unitario. Las piezas que ya están en inventario no son dinero nuevo: su valor aparece aparte («piezas propias reservadas»).
- **Solicitud de compra** (`SOL-000001`): se crea con los faltantes del plan.
  - Estados: borrador → pendiente de aprobación → aprobada → compra en proceso → recibida parcialmente / completamente, o cancelada.
  - **Aprobar no crea inventario, no registra capital y no paga nada.**
- **Recepción de lo comprado**:
  1. la pieza se registra con el flujo existente (Taller → Registrar repuesto suelto: QR, costo real, ubicación y estado);
  2. en el plan se **vincula** a la línea de la solicitud;
  3. el ERP actualiza lo recibido y los faltantes, y la reserva para el plan.
- **Capital** (solo administrador; seguimiento operativo, sin asientos contables): presupuesto, solicitud de financiación, aporte real, uso de caja existente, compra realizada y pago realizado, registrados por separado. El panel del plan muestra:
  - capital inicial del lote, correctivos invertidos y piezas propias reservadas;
  - capital requerido y aprobado, aportes, compras y pagos;
  - capital pendiente y costo proyectado. El costo proyectado es una estimación, no un resultado.

## 9. Instalación definitiva y costos

- Se instala o retira con el flujo existente del Taller (`component_move`):
  - **instalar** consume la reserva y crea el gasto `spare_part` con el costo de la pieza (si lo tiene);
  - **retirar** crea el reverso.
  - Reinstalar no duplica (probado: 290.000 antes y después).
- **Costo actualizado** (`erp_unit_updated_cost`) = histórico − transferido a piezas retiradas (doc 23) + piezas instaladas (`spare_part` + costo asignado de piezas recuperadas de otro equipo) + gastos directos (`repair`, `labor`, `upgrade`, `accessory`, `other`).
  - El costo histórico nunca se modifica.
  - Las herramientas no suman.
  - El envío o la comisión de Interrapidísimo (`transport`, `sale_fee`) **no** entran: son de la venta.
  - Es **provisional** si falta el histórico o hay piezas recuperadas sin costo asignado.
- Después de cualquier cambio de hardware se hace una **verificación final** (diagnóstico corto: encendido, arranque, RAM, almacenamiento, estabilidad). El cierre la exige si hubo instalaciones después del último diagnóstico aprobado.

## 10. Cierre de la FASE 2 (`fase2_finish`)

Se bloquea con la lista de motivos si falta cualquiera de estas condiciones:
- diagnóstico aprobado, y ninguno abierto;
- sin averías bloqueantes ni críticas, y sin correctivos sin verificar;
- herramientas devueltas;
- hardware verificado después del último cambio;
- configuración planificada, con la RAM y el disco definitivos instalados (nada por instalar ni por retirar);
- otros componentes instalados, o autorizados por el administrador con motivo;
- nota si quedan averías no bloqueantes;
- ubicación de destino.

Al cerrar:
- se guarda el acta (`workshop_fase2_completions`), con la lista de comprobación y el costo del momento;
- el equipo se mueve al destino y su fase pasa a «alistamiento» (`aesthetic`).

**No** se publica, **no** queda disponible para venta, **no** se certifica. El administrador puede reabrirlo con motivo.

## 11. Permisos

| Acción | Quién |
|---|---|
| Diagnosticar, herramientas, averías, correctivos, cerrar | Técnico, supervisor, bodega, administrador (`inventory.manage`) |
| Planes, reservas, solicitudes | Supervisor, bodega, administrador (`purchases.manage`) |
| Aprobar o cancelar solicitudes, registrar capital, marcar herramientas, catálogo, ubicaciones, importación, reabrir | Administrador |
| Ver costos, precios y capital | Quien tenga `profitability.view` (supervisor, administrador) |
