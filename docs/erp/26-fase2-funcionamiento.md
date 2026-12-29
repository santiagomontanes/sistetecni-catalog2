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
  - Todo vive en un solo sistema, **Taller** (`/admin/taller`), con los pasos 1 Recepción, 2 Diagnóstico, 3 Reparación (solo si hace falta), 4 Configuración final (piezas definitivas, programas, controles, verificación final y cierre) y 5 Diseño y acabado. En el paso 2, sin ficha abierta, están el panel, el buscador, los planes y compras, las herramientas y los ajustes (`/admin/taller?paso=2&vista=panel|buscar|planes|herramientas|ajustes`);
  - `/admin/taller/plan/[id]`: plan por lote o individual;
  - las direcciones antiguas `/admin/fase2` y `/admin/fase2/plan/[id]` redirigen a las nuevas (unificación del 2026-12-26).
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

El catálogo de pruebas lo administra el administrador (Taller → 2 · Diagnóstico → Ajustes): se pueden agregar pruebas, desactivarlas, marcarlas obligatorias o limitarlas a portátil o escritorio.

## 5. Averías y correctivos

- Cada avería es un registro propio. Tiene categoría, prueba relacionada, gravedad, si es bloqueante, posible solución, repuesto y causa.
- **Sé solucionarla**: se registra la causa, el procedimiento, los minutos, las piezas intervenidas y el gasto directo. El gasto crea un `cost_entries` de categoría `repair`; sin gasto no se crea nada. La avería pasa a «Pendiente de verificación».
- **Verificar**: «funciona» la marca solucionada; «sigue fallando» la devuelve a pendiente de correctivo. Solucionar sin verificar está bloqueado en la base.
- **No puedo solucionarla**: pasa a pendiente de correctivo, o a pendiente de repuesto si se indica uno, con el motivo y lo comprobado.
- **Reabrir**: con motivo. El historial se conserva y no se puede editar.
- Si se usa un repuesto del inventario, se instala con el flujo existente («Reparación» o «Componentes»). Así se descuenta del inventario y su costo se transfiere una sola vez.

## 6. Buscador general

Está en Taller → 2 · Diagnóstico → Buscar equipos y piezas.

- **Equipos**: filtros combinables por código, serial, modelo, marca, procesador, generación, RAM (GB y tecnología), disco (GB y tipo), batería, lote, producto, ubicación (incluye sububicaciones), fase, estado comercial, averías activas, texto de falla y trabajos pendientes.
  - Cada resultado muestra la **configuración permanente** (nunca la temporal), la etapa y si está disponible para venta o en procesamiento.
- **Piezas**: código, características, estado, dónde está, procedencia, reserva y costo (solo con permiso de rentabilidad). Sin herramientas de prueba ni piezas retiradas.

## 7. Planificación por lote (administrador o supervisor)

1. Taller → 2 · Diagnóstico → Planificación y compras → **Nuevo plan**, con el lote o sin lote (individual).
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

## 12. Regla financiera definitiva y rentabilidad (cierre, 2026-12-02)

**Costo actualizado** = histórico − valor transferido a piezas retiradas + valor de piezas instaladas + gastos directos de reacondicionamiento (reparación, materiales, skin y otros).

Fuentes, sin una segunda contabilidad:
- `product_units.acquisition_cost_cop`: el histórico, que nunca cambia;
- `unit_cost_allocations`: transferencias de piezas retiradas (doc 23);
- `cost_entries` del equipo: `spare_part` (piezas instaladas, con reverso al retirar), `repair`, `labor`, `upgrade`, `accessory` y `other`.

Reglas:
- Una pieza recuperada de otro equipo suma su costo asignado en el receptor.
- Las herramientas de prueba y las extracciones temporales no transfieren nada.
- Los envíos (`transport`) y las comisiones (`sale_fee`) son costos **de la venta**.
- Los aportes de capital no son ingresos.
- Comprar una pieza no suma costo al equipo: suma cuando se instala, una sola vez.

**En la venta** (`sale_unit_cost_snapshots`):
- Al registrar el ítem de venta de un computador, un disparador congela su costo actualizado y el desglose: histórico, retirado, instalado, gastos directos y si es provisional.
- Los movimientos físicos posteriores **no** cambian una venta cerrada.
- Para corregir (por ejemplo, un costo pendiente que se conoció después) se usa **«Ajuste autorizado del costo de esta venta»**, en Rentabilidad → equipo. Solo el administrador, con motivo; queda en `sale_cost_adjustments` (solo agregar) y en `audit_events`, y no se duplica al reintentar. Puede marcar que los costos ya quedaron completos.
- Los costos de posventa (`after_sales`) posteriores a la venta se suman una vez.

**Utilidad después de costos directos** = precio de venta − costo actualizado (congelado + ajustes) − costos de comercialización (transporte, comisiones e Interrapidísimo).
- **No** es utilidad neta: no descuenta gastos generales ni impuestos.
- Cada venta se marca **definitiva** o **provisional**. Es provisional si:
  - falta el costo histórico;
  - hay piezas con costo pendiente;
  - el descuento de Interrapidísimo aún no se conoce;
  - el transporte está en revisión;
  - hay una diferencia de consignación sin revisar.
- Ejemplo obligatorio (probado en SQL y en pruebas unitarias): 200.000 − 75.000 + 110.000 + 20.000 + 15.000 = **270.000**. Con venta de 500.000, la utilidad es **230.000** con entrega personal y **195.000** con Interrapidísimo (descuento real de 35.000).

**Qué reportes cambian y cuáles conservan su valor:**

| Reporte | Ventas nuevas (con costo congelado) | Ventas anteriores |
|---|---|---|
| Rentabilidad (lista y por venta) | Costo actualizado congelado + desglose + estado provisional o definitivo | Método anterior (compra + costos del equipo), marcado «método anterior»; **no se recalculan** |
| Rentabilidad por equipo | Desglose congelado + ajuste auditado | Método anterior; un equipo sin vender muestra su costo actualizado vigente |
| Envíos → estadísticas | Costo actualizado del equipo | Método anterior |
| Informe operativo (valor de inventario) | Sin cambios: es valor de adquisición del inventario | Igual |

## 13. Interrapidísimo y entrega personal

Ya existía en Envíos (doc `envios.md` y `transporte-rentabilidad.md`): el concepto de transporte con responsable y forma de pago, el descuento del recaudo, el valor esperado y el recibido, las consignaciones agrupadas de varias guías y las diferencias. No se duplicó. Solo se completó su lectura en la rentabilidad.

- **Entrega personal**: venta sin envío, sin descuento de transportadora.
- **Interrapidísimo**:
  - el valor total descontado (envío + contraentrega + otros, sin separar si no hace falta) se registra en la guía como concepto «descontado del recaudo»;
  - mientras el envío esté **sin clasificar**, el descuento es **desconocido** (no 0) y la rentabilidad queda provisional;
  - la rentabilidad muestra precio, cobros adicionales, recaudado, descuento real, esperado, consignado y pendiente.

## 14. Ranuras de RAM y conexiones de almacenamiento

En la pestaña Fase 2 de la ficha, «Ficha técnica: ranuras de RAM y conexiones de almacenamiento». Todo es opcional (vacío = desconocido):
- **RAM**: tecnología, soldada, ranuras extraíbles, máximo por ranura, máximo total, restricciones y estado de verificación;
- **almacenamiento**: conexiones (SATA 2,5", M.2 solo SATA, M.2 NVMe, M.2 SATA o NVMe, mSATA), tamaño, almacenamiento integrado y restricciones.

Las ranuras y conexiones ocupadas se deducen de las piezas instaladas. «Guardar y compartir como referencia del modelo» publica solo las secciones verificadas. En otro equipo de la misma marca, modelo y variante, aparece como **sugerencia**: rellena el formulario, pero no se guarda ni sobrescribe nada hasta que el técnico lo confirme.

El planificador:
- **4 GB soldada y una ranura**, objetivo 8 GB: pide un módulo de 4 GB.
- **Ranuras ocupadas**: prefiere llenar todas las ranuras con módulos iguales (por ejemplo, 4 + 4 en 2 ranuras para 16 GB se convierte en 2 × 8, y retira los actuales).
- **Sin ranuras extraíbles**: no recomienda comprar.
- **Objetivo mayor al máximo verificado**: bloqueado.
- **Almacenamiento**:
  - M.2 SATA no recibe NVMe;
  - un disco M.2 SATA no cubre una bahía de 2,5";
  - el almacenamiento integrado no se reemplaza.

Un plan con objetivos imposibles **no se aprueba** (`fase2_plan_infeasible`). Una solicitud con compatibilidad sin verificar **no se aprueba**, salvo que el administrador lo acepte explícitamente con motivo (queda registrado en la solicitud).

## 15. Precio de referencia de componentes

Para un grupo (tipo · tecnología · formato o interfaz · capacidad):
- **Cotización** o **precio manual**: el que se escribe en el plan.
- **Último costo de compra**: la pieza comparable más reciente comprada suelta.
- **Costo promedio histórico**: promedio de **todas** las compras reales comparables. Son piezas del inventario con costo de adquisición propio mayor que 0, es decir, compradas sueltas. Las que vinieron dentro de un equipo tienen costo 0 y no cuentan. Deben tener el mismo tipo, tecnología o generación, la misma interfaz y formato en discos, y la misma capacidad. Se muestran la cantidad y el rango de fechas.

Se muestran la fuente y la fecha, y los **proveedores anteriores** tomados del lote o de la compra de esas piezas. Sin información, el precio queda «pendiente de cotizar». Es una referencia para comprar: **no** cambia el costo contable de ninguna pieza existente.

## 16. Fotos opcionales

Se pueden adjuntar a una prueba, a una avería, a un correctivo y a una verificación. Usan la misma compresión y el mismo almacenamiento privado de la FASE 1 (`erp_unit_photos`, contexto y referencia). Nunca son obligatorias, no bloquean nada y no generan pendientes.
