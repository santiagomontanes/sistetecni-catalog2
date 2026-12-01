# 19 · FASE 1 (Recepción, identificación y trazabilidad) — diagnóstico y plan

Origen: `promp nuevo sistema.md` (encargo de rediseño de la FASE 1).
Fecha: 2026-12-01. Rama: `fix/entrada-unica-taller`. Nada aplicado a producción.

## 1. Conclusión del diagnóstico

La FASE 1 **no parte de cero**: el módulo Taller (`/admin/taller`, migraciones `20261023…` a `20261119…`) ya cubre la mayor parte del encargo con un modelo sólido (una sola fila por pieza física, idempotencia, `row_version`, eventos inmutables, RLS y permisos). El trabajo correcto es **ampliar** ese módulo, no crear otro.

Leyenda: ✅ existe y funciona · 🛠 existe, requiere cambios · ◐ parcial · ✖ no existe · ⚠ duplicado/inconsistente.

| Área del encargo | Estado | Dónde está hoy |
|---|---|---|
| Identidad permanente de equipo y pieza | ✅ | `product_units` (`asset_kind`, `installed_in_unit_id`) |
| Códigos por tipo (STU, STUM, STUD, STUC, STUB…) | ✅ | `erp_kind_prefix()`, `erp_kind_code_counters`, `partKinds.ts` |
| Generación anticipada de QR (solo admin) | ✅ | `workshop_qr_labels`, acción `qr_batch` |
| Ciclo del código: libre / asignado / anulado | ✅ | `workshop_qr_labels.status`; asignar dos veces revierte (prueba SQL) |
| Reimpresión sin consumir consecutivos | ✅ | «Reimprimir etiquetas» (solo lectura) |
| Hoja mixta (varios tipos, nuevos + reimpresiones, un PDF) | 🛠 | `LabelsJob.tsx`, `buildLabelsPdfGroups`: cada grupo **empieza en hoja nueva** (desperdicia espacios) |
| Reutilizar hoja parcialmente usada (marcar celdas usadas) | ✖ | — |
| Márgenes / filas / columnas / separación configurables | ◐ | tamaño y disposición libres; margen y separación fijos |
| Reserva de QR durante un borrador | ✖ | el QR se asigna solo al guardar la recepción completa |
| Escanear QR: libre → recepción, asignado → ficha, anulado → bloqueo | ✅ | `/admin/taller?qr=` |
| Vínculo celular ↔ estación (código 5 dígitos, lector remoto, fotos) | ✅ | `erp_station_link`, `StationLink.tsx` (sondeo, aislado por sesión) |
| Lote de compra / remate | ◐ | `auction_lots` (REM-…) reserva QR y guarda precio total; **las unidades no quedan enlazadas al lote** («Procedencia / lote» es texto libre) |
| Costos del lote: manual, reparto, pendiente, diferencia | ✖ | costo por unidad obligatorio al recibir; no hay comparación con el total del lote |
| Recepción rápida: copiar datos del equipo anterior | ✅ | `ReceptionTemplate` (commit 631e8a9) |
| Borradores con autoguardado y continuar después | ✖ | — |
| Paso Procesador (fabricante → familia → modelo → generación) | ◐ | CPU solo en «Configuración verificada» (Fase 2), texto libre |
| Diagnóstico básico (prende, video/pantalla, fallas, pendientes) | ◐ | prende/video sí; fallas = observaciones; trabajos pendientes no estructurados en recepción |
| Necesidad de skin | ✖ | — |
| RAM / disco por pieza con listas | ✅ | `presets.ts`, `ReceptionForm.tsx` |
| Instalación soldada / extraíble / integrada | ✖ | — |
| Estado funcional por pieza al recibir | ◐ | `component_condition` existe, no se pide en recepción |
| Conservar o **retirar** pieza durante la recepción | ◐ | retiro existe, pero solo después (Fase 2) |
| Batería sí / no / pendiente | ◐ | «Batería aparente» texto libre + fila de pieza opcional |
| Configuración inicial vs actual | ✅ | `workshop_receipts` (snapshot inmutable) vs componentes instalados + verificada |
| Correcciones con historial | ✅ | `UnitCorrection.tsx` (solo admin, con motivo) |
| Ubicaciones jerárquicas configurables | ✅ | `workshop_locations` (padre/hijo, activa/inactiva, no se borran ocupadas) |
| QR de ubicación y mover escaneando | ✖ | ubicación se elige de lista; código interno oculto |
| Ubicación heredada por piezas instaladas | ✅ | la pieza instalada no tiene ubicación propia |
| Consultar contenido de una ubicación | ◐ | reporte agrupa por fase y ubicación; no hay vista «qué hay aquí» |
| Fotos opcionales (celular o PC), privadas | ✅ | `UnitPhotos`, almacenamiento existente, no obligatorias |
| Asociación comercial opcional / sin producto | ✅ | Fase 3 (producto nulo permitido); no publica ni cambia stock solo |
| Crear producto durante la recepción | ◐ | se hace en Fase 3, no dentro del formulario de recepción |
| Estados separados (recepción, técnico, ubicación, comercial, fase) | ◐ | `status`, `workshop_phase`, `preliminary_condition`, `location_id` existen; no hay «estado de recepción» |
| Historial por equipo y pieza | ✅ | `workshop_events` (antes/después, motivo, actor, reverso) |
| Panel de indicadores FASE 1 | ◐ | `OperationalReport` (fases, detenidos, componentes); faltan recibidos hoy/semana, lotes, QR libres, sin ubicación, etc. |
| Seguridad: permisos, RLS, transacciones, idempotencia | ✅ | `erp_workshop_command` + `workshop_operations` |
| Pruebas | ✅ | `tests/sql/workshop.test.mjs` (PostgreSQL real), `tests/e2e/workshop.spec.ts`, unitarias |
| Puertas viejas de ingreso | ⚠ | código ya usa solo Taller; la BD aún acepta `erp_receive_product_unit` (ver doc 18, paso 5) |

## 2. Decisiones del dueño (2026-12-01)

- Costo al recibir: se permite **«pendiente»** de forma explícita (nulo ≠ 0; 0 = donación). Revierte la obligatoriedad de 5e756d7.
- **«Malo» ya no manda a la fase Bodega**: queda en recepción con aviso «defina destino». Bodega es una ubicación.
- Orden de trabajo: etiquetas → lotes → recepción → borradores → ubicaciones → panel → documentación.

## 3. Qué se hizo (commits en `fix/entrada-unica-taller`)

| Paso | Commit | Migración | Qué cambia |
|---|---|---|---|
| 1 Etiquetas | `c465b4c` | — | Hoja adhesiva configurable (papel, filas, columnas, medida, márgenes, separación, 4 hojas comerciales). Todas las líneas fluyen seguidas, se marcan celdas ya usadas, calcula hojas y sobrantes, tipo de elemento en cada etiqueta. La plantilla se valida **antes** de reservar números. |
| 2 Lotes y destino | `dda5512` | `20261201010000_fase1_lotes_destino` | `product_units.auction_lot_id` (la etiqueta del lote enlaza sola), estado abierto/cerrado, gastos, fecha de recepción, ajustes con motivo en `auction_lot_events`; resumen asignado/pendiente/diferencia; costo pendiente; `disposition` con motivo; Bodega deja de ser fase. |
| 3 Recepción ampliada | `1bdda1b` | `20261201020000_fase1_recepcion_ampliada` | Catálogo de procesadores (`workshop_cpu_catalog`), diagnóstico básico, skin, trabajos pendientes, batería sí/no/pendiente, y por pieza: instalación, estado y **conservar/retirar** en la misma transacción. Aviso de serial repetido. Resumen antes de confirmar. |
| 4 Borradores | `062cc30` | `20261201030000_fase1_borradores` | `workshop_reception_drafts`: autoguardado, reserva de la etiqueta (vence a las 8 h sin actividad), cancelar con motivo, pieza retirada confirmada durante el borrador y enlazada al cerrar. |
| 5 Ubicaciones | `56b54f4` | `20261201040000_fase1_ubicaciones` | QR de ubicación `UBI:CÓDIGO`, escanear para ver contenido o mover el equipo abierto (origen → destino), pendientes de ubicación, etiquetas de ubicaciones. |
| 6 Panel | `cb5052c` | `20261201050000_fase1_panel` | Indicadores reales con filtros (fecha, usuario, lote, ubicación, marca, estado). |

### Funcionalidad reutilizada (no se creó nada paralelo)
`product_units` (identidad de equipos y piezas), `workshop_qr_labels` y prefijos `STU`/`STUM`/`STUD`… (sin cambios), `erp_workshop_command` (idempotencia, `row_version`), `workshop_receipts` (configuración inicial inmutable), `workshop_events` / `inventory_movements` / `audit_events` (historial), `workshop_locations` (jerarquía), `auction_lots` (lote de compra), vínculo celular–estación existente (reenvía también lecturas `UBI:`), fotos de la ficha, `cost_entries`.

### Entidades y relaciones nuevas
- `product_units.auction_lot_id → auction_lots`, `product_units.disposition`.
- `auction_lots.status / extra_costs_cop / received_on`; `auction_lot_events` (append-only).
- `workshop_cpu_catalog` (familias con generaciones; modelos).
- `workshop_reception_drafts → workshop_qr_labels, profiles, product_units`.
- Piezas retiradas: `component_attributes.fromReceptionQr` (si se registraron en borrador) y evento `reception_removal` con `fromComputerId` (origen).
- La evidencia inicial guarda `componentCodes` (código de cada pieza en orden) y `removedAtReception`.

### Cómo funciona el QR
El QR contiene solo el código (sin URL ni datos personales). Equipo `STU-000123`; piezas con su prefijo (`STUM-0001` RAM, `STUD` disco, `STUB` batería, `STUC` cargador…); ubicación `UBI:CÓDIGO`. Generar reserva números (solo administrador); la vista previa y la reimpresión no consumen números. Estados: libre → (borrador: reservada) → asignada; anulada no se reutiliza. Escanear libre abre recepción; asignada abre la ficha; de otro tipo se rechaza; reservada por otra persona se bloquea.

### Configuración inicial y actual
Inicial = `workshop_receipts` (inmutable; correcciones como versión nueva con motivo). Actual = piezas con `installed_in_unit_id` del equipo + configuración verificada de Revisión. La RAM actual (`spec_overrides.ramGb`) cuenta solo lo instalado: 0 si llegó sin RAM o se retiró toda, vacío si falta identificar alguna.

## 4. Pruebas y resultados reales

| Tipo | Resultado |
|---|---|
| SQL sobre PostgreSQL 17 local real (`node --test tests/sql/*.test.mjs`) | **43/43 aprobadas** (16 previas + 27 nuevas en `fase1-*.test.mjs`) |
| Unitarias (`src/lib/workshop/*.test.ts`) | **20/20 aprobadas** |
| QR escaneables | 20/20 QR (5 tipos × 4 hojas comerciales) decodificados con jsQR desde el PDF rasterizado a 300 dpi |
| `tsc --noEmit`, `next lint`, `next build` | Aprobados |
| E2E con navegador (`tests/e2e/workshop.spec.ts`) | **No ejecutado**: los contenedores locales de Supabase (auth, storage, realtime) estaban reiniciándose en bucle. Los selectores que usa se conservaron. |
| Cámara, celular e impresora físicos | **No probados** (requiere el hardware del local). |

Cobertura frente a las 50 pruebas del encargo. **Automatizadas:** prefijos por tipo, QR asignado una sola vez ante dos sesiones, rechazo de etiqueta de otro tipo y ya usada, reimpresión sin números nuevos (previas); hoja mixta de 5 tipos, reuso de hoja empezada, medidas físicas del PDF; borrador cancelado, guardado/recuperado, vencido; lote con marcas distintas, continuación, costos distintos/pendientes y diferencia; equipo que no prende, datos desconocidos; 2 RAM conservar/retirar, soldada + extraíble, todas conservadas, sin batería, varios discos, pieza defectuosa y pendiente de prueba no instalable, origen de cada pieza; configuración inicial vs actual; ubicación manual y por escaneo, historial, contenido, heredada e independiente; doble envío; fallo que revierte todo; permisos; recepción con pendientes. **No automatizadas aún:** generación literal de 50 códigos (se prueba el mecanismo con lotes pequeños), asociación/creación comercial durante la recepción (no implementada aquí), celular–computador y fotos (E2E y hardware pendientes).

## 5. Compatibilidad
- Ninguna tabla se reemplaza ni se borran datos; todo es aditivo. Las unidades viejas en fase `warehouse` se conservan y se muestran como «Bodega (antigua)».
- Las piezas siguen sin poder ser comerciales; recibir no cambia stock público ni publica nada; el producto comercial sigue siendo opcional.
- Prueba antigua ajustada: «Malo» ahora queda en recepción (decisión del dueño).

## 6. Riesgos, límites y pendientes reales
- **Migraciones no aplicadas a producción.** Orden: `20261201010000` → `…020000` → `…030000` → `…040000` → `…050000`, con respaldo y `NOTIFY pgrst`. Cada una redefine `erp_workshop_command` sobre la anterior; aplicar en orden.
- Fotos: se agregan desde la ficha después de confirmar (no dentro del borrador). Nunca son obligatorias.
- Asociación comercial dentro del formulario de recepción: no se añadió; se hace en Fase 3 como antes («Sin producto» se muestra en el panel).
- La sincronización celular→computador sigue siendo por sondeo (infraestructura existente); no se agregó Realtime.
- Reparto de costo del lote: no se reparte automáticamente; el panel del lote muestra la diferencia y una referencia por partes iguales. La regla contable definitiva sigue **sin decidir** (ver doc 18 §5).
- Catálogo de CPU: solo familias públicas; los modelos los agrega el administrador.
- La copia de datos del equipo anterior (decisión previa del dueño) sigue siendo automática y revisable con «Empezar en blanco»; el encargo pedía acción explícita.

## 7. Preparación para la FASE 2
Destino (`disposition`) y fases separadas permiten enrutar a reparación, despiece o venta tal cual; `pendingWork` de la recepción y piezas `untested` alimentan la Revisión; la matriz de transiciones de fase (doc 18 §3) y el reparto de costos al despiezar (doc 18 §5) quedan como siguientes pasos.

Guía para empleados: [guia-recepcion-fase1.md](guia-recepcion-fase1.md).

## 8. Cierre de la FASE 1 (2026-12-01, segunda revisión)

Asociación comercial en la recepción, fotos opcionales en el borrador, costos del lote (manual, equitativo revisable, pendiente), interruptor de precarga, etiqueta física vs reserva temporal, vínculo celular robusto, estación y sesión en la evidencia, y correcciones de errores previos detectados por las pruebas en navegador. Migración adicional `20261202010000_fase1_cierre.sql`.

- Matriz de cumplimiento, diagnóstico del vínculo y del entorno local: [22-fase1-matriz-cumplimiento.md](22-fase1-matriz-cumplimiento.md)
- Despliegue, respaldo, verificación y recuperación: [20-fase1-despliegue.md](20-fase1-despliegue.md)
- Pruebas con el hardware del local: [21-fase1-pruebas-en-local.md](21-fase1-pruebas-en-local.md)

Las secciones 4 y 6 de este documento quedan superadas por esos tres documentos (resultados actuales: SQL 53/53, unitarias 533/533, E2E 33/33, migraciones 23/23).
