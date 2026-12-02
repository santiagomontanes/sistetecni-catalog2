# 25 · FASE 2 — Auditoría del ERP y diseño técnico

Fecha: 2026-12-02 · Rama `feat/fase2-diagnostico`, creada desde `origin/main` = `1987e19` (FASE 1 + «buscar por número»; 83 migraciones en producción, última `20261204010000`).

## 1. Auditoría (estado antes de la FASE 2)

Clasificación: **1** existente y funcional · **2** necesita ampliación · **3** parcial · **4** inexistente · **5** duplicado o inconsistente.

| Funcionalidad | Dónde | Clase | Decisión para la FASE 2 |
|---|---|---|---|
| Equipos y componentes físicos | `product_units` (`asset_kind`, `installed_in_unit_id`, `component_attributes`, `component_condition`) | 1 | Se reutiliza. Las herramientas de prueba son `product_units` con `operational_use='diagnostic_tool'`. |
| QR / identidad | `workshop_qr_labels`, prefijos STU/STUM/STUD…, `UBI:` | 1 | Sin cambios. Las herramientas usan su STUM/STUD. |
| Comandos transaccionales del Taller | `erp_workshop_command` (idempotencia en `workshop_operations`, `row_version`) | 1 | No se redefine. La FASE 2 usa un comando hermano `erp_fase2_command` con la misma tabla de idempotencia. |
| Historial | `workshop_events` (solo agregar, estación y sesión por disparador) | 1 | Se reutiliza (`fase2.*`). Tablas nuevas de solo agregar para resultados y averías. |
| Estación / sesión validadas | `erp_current_station()` + `erp_stamp_station()` | 1 | Se reutiliza en todas las tablas nuevas: nunca se confía en la estación enviada por el cliente. |
| Ubicaciones | `workshop_locations` (+ `allowed_kinds`) | 2 | Se agrega `purposes` (pendiente FASE 2, correctivos, bodega, listo para alistamiento…): configurable por el administrador, nada fijo en el código. |
| Fases del equipo | `product_units.workshop_phase` (reception, diagnosis, technical, aesthetic, final_check, ready, repair) | 2 | Se conserva. El estado detallado de la FASE 2 se **deriva** (diagnóstico, averías, plan, reservas, cierre), sin un único campo. |
| Reparación | pestaña «Reparación»: `part_review` (cambio de pieza con código de repuesto), `repair_send` / `repair_return`, `extra_work` (gasto `repair`), `component_move` | 2 | Se reutiliza para piezas, instalación y gastos. Las averías nuevas aparecen también en Reparación. |
| Controles finales | `workshop_check_definitions` / `workshop_checks` (bloquean «lista para venta») | 1 | No se tocan (son del cierre comercial). El catálogo de pruebas técnicas es aparte y administrable. |
| Diagnóstico técnico | Solo `powersOn`/`video` de recepción y verificación de configuración | 3 | Nuevo: catálogo, diagnósticos, resultados (manual/importado/automatizado en un solo modelo). |
| Averías | `faults` en texto libre de recepción, `pendingWork` | 3 | Nuevo registro individual con estados, historial y verificación obligatoria. |
| Herramientas de diagnóstico | — (`workshop_usb_tools` son USB de software) | 4 | Nuevo uso operativo sobre `product_units` + asignaciones temporales. |
| Localizador general | `erp_workshop_read` busca por código/serial | 3 | Nueva búsqueda con filtros combinables. |
| Planificación de configuraciones | — | 4 | Nuevo (individual y por lote). |
| Reservas de piezas | `part_review.replacement_code` (repuesto por comprar) | 3 | Nueva reserva por plan/equipo, única por pieza. |
| Compras | `purchases` (solo `received`, para equipos) | 2 | Las solicitudes de compra de piezas son nuevas y se vinculan; la entrada física sigue siendo `component_receive`. |
| Capital | `cash_movements` (manual_in/out), sin aportes | 3 | Seguimiento operativo del requerimiento (presupuesto, aprobación, aporte registrado), sin asientos contables nuevos. |
| Costos | `acquisition_cost_cop`, `cost_entries`, `unit_cost_allocations` (doc 23) | 1 | Sin segunda fuente: el costo actualizado se calcula de esas tres. |
| Envíos / Interrapidísimo | `erp_shipments`, `erp_shipping_*`, `sale_fee` | 1 | No se reconstruye. Su descuento es de la venta, nunca del costo físico. |
| Duplicados detectados | — | 5 | Ninguno nuevo. Se evita crear un segundo inventario, QR o Reparación. |

## 2. Diseño

- **Herramientas**: `operational_use` en `product_units`. Un disparador impide instalarlas (`installed_in_unit_id`) o venderlas. La instalación temporal vive en `workshop_temp_changes` (también los retiros temporales de piezas propias), con una fila abierta como máximo por pieza: así nunca está en dos equipos, y una sesión caída no la libera.
- **Tres configuraciones**: inicial (`workshop_receipts`), permanente (`installed_in_unit_id`), temporal (permanente + cambios abiertos).
- **Diagnóstico**: `workshop_diagnoses` (uno activo por equipo, con responsable; tomarlo exige motivo), `workshop_test_definitions` (catálogo administrable por tipo de equipo), `workshop_test_results` (solo agregar; vale el último por prueba).
- **Importación futura**: `workshop_diagnostic_imports` (huella SHA‑256 única, vista previa, aplicar o rechazar). Desactivada por ajuste hasta que exista el software.
- **Averías**: `workshop_faults` + `workshop_fault_events`. «Solucionada» solo con verificación.
- **Planificación y compras** (doc 26): planes, objetivos, equipos, reservas, solicitudes de compra y capital.
- **Permisos**: técnico (`inventory.manage`) diagnostica, usa herramientas, reporta y corrige; supervisor/bodega (`purchases.manage`) planifica y solicita; el **administrador** aprueba compras y registra capital; los costos solo con `profitability.view`.

## 3. Auditoría del cierre funcional y financiero (2026-12-02)

| Funcionalidad | Dónde | Clase | Decisión |
|---|---|---|---|
| Rentabilidad por venta | `src/lib/repositories/profitability.repository.ts` (TypeScript, en vivo): compra + todos los `cost_entries` del equipo + costos de la venta | 2 | Ventas nuevas: **costo actualizado congelado al vender** (`sale_unit_cost_snapshots`). Ventas anteriores: se conserva su método («legacy») sin recalcular. |
| Rentabilidad por equipo | `/admin/rentabilidad/unidad/[id]` | 2 | Muestra el desglose del costo actualizado (congelado o vigente) y permite el ajuste auditado. |
| Rentabilidad en Envíos | `ShippingStats` («Utilidad neta») | 5 | Renombrada a «Utilidad después de costos directos». Usa el costo actualizado. No era utilidad neta. |
| Informe operativo | `erp_business_report` (valor de inventario por adquisición) | 1 | No cambia: es valor de inventario, no rentabilidad. |
| Interrapidísimo | `erp_shipments`, `erp_shipping_transport`, consignaciones agrupadas (`erp_shipping_deposits`/`allocations`), `erp_shipping_differences` | 1 | Ya existía: descuento retenido, valor esperado, consignado y diferencias. Se completó solo la lectura para la rentabilidad. Sin clasificar = descuento desconocido = provisional. |
| Entrega personal | Venta sin envío | 1 | Sin descuento de transportadora. |
| Ranuras y conexiones | — | 4 | Nuevo: `unit_hardware_profiles` + referencias por modelo, solo sugeridas. |
| Precio promedio y proveedores | — | 4 | Nuevo: compras comparables reales (`acquisition_cost_cop>0`). |
| Fotos por prueba o avería | `erp_unit_photos.context` | 2 | Se agregan contextos y referencia; misma subida, compresión y almacenamiento privado. |
