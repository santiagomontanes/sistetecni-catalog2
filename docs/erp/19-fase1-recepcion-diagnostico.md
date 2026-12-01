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

## 2. Plan de intervención (incremental, una migración aditiva por paso)

Cada paso: migración aditiva → prueba SQL que intenta romper la regla → interfaz → prueba unitaria/E2E → commit.

1. **Etiquetas**: hoja mixta continua (sin hoja nueva por tipo cuando el tamaño coincide), celdas ya usadas seleccionables, márgenes y separación configurables, QR de ubicaciones (`LOC`).
2. **Lote enlazado**: `product_units.auction_lot_id` (nullable); recibir «dentro del lote», cantidad recibida/pendiente, total del lote vs. costos asignados y diferencia; corrección de cantidad esperada con motivo.
3. **Recepción ampliada**: paso Procesador (listas dependientes desde un catálogo administrable), diagnóstico básico estructurado (prende, pantalla, fallas, trabajos pendientes, skin), batería sí/no/pendiente, por pieza: instalación (extraíble/soldada/integrada/pendiente), estado funcional y acción conservar/retirar (retiro con QR de pieza y ubicación propia, transaccional en el mismo comando).
4. **Borradores**: tabla `workshop_reception_drafts` (autoguardado, reserva del QR con dueño y vencimiento, cancelar libera la reserva conservando el evento).
5. **Ubicaciones por escaneo** y vista «qué hay en esta ubicación».
6. **Panel FASE 1** con indicadores reales y filtros, consultas agregadas indexadas.
7. **Documentación y guía operativa** para recepción.

Fuera de alcance (según el encargo): diagnóstico avanzado, estaciones de reparación/limpieza/skin/ensamble, publicación automática, facturación.

## 3. Conflictos con decisiones ya tomadas (requieren al dueño)

- **Costo al recibir**: el encargo pide permitir «costo pendiente/desconocido»; hoy es obligatorio (commit 5e756d7).
- **«Malo → bodega»**: el doc 18 propone que Malo no mande a bodega; sigue pendiente de aprobación.
- **Reparto del costo del lote**: el encargo dice no imponer reparto equitativo; el doc 18 deja abierto el reparto al despiezar.
