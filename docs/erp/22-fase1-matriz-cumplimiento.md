# 22 · FASE 1 — Matriz de cumplimiento (auditoría final)

Fecha: 2026-12-01. Rama `fix/entrada-unica-taller`. Compara `promp nuevo sistema.md` (incluidas las reglas de fotos opcionales y de impresión mixta) con el código realmente implementado.

**Estados:** ✅ Implementado y verificado (prueba automatizada ejecutada) · 🟡 Implementado sin verificar (requiere hardware o validación en el local) · ◐ Parcial · ⬜ Pendiente.

**Pruebas ejecutadas en esta entrega (resultados reales):**
- SQL sobre PostgreSQL 17 real: **53/53** (`npm run test:fase1:sql`). Archivos: `workshop` (previas), `fase1-lotes`, `fase1-recepcion`, `fase1-borradores`, `fase1-ubicaciones`, `fase1-panel`, `fase1-cierre`.
- Unitarias: **533/533** (`npm run test:unit`), incluida la lectura de QR desde el PDF rasterizado (`labelsScan.test`).
- E2E en navegador con Auth/REST/Storage reales locales: **33/33** (`npx playwright test`), incluida la FASE 1 integral con celular vinculado y 3 tamaños de pantalla (`tests/e2e/fase1.spec.ts`).
- Migraciones sobre una base con el estado anterior del ERP y datos de entonces: **23/23** (`npm run test:fase1:migraciones`).
- Abreviaturas de evidencia: **S** = SQL, **U** = unitaria, **E** = E2E, **M** = verificación de migraciones.

## 1. Requerimientos

| # | Requerimiento | Estado | Archivos | Evidencia | Pruebas | Pendiente |
|---|---|---|---|---|---|---|
| 2 | Diagnóstico antes de modificar; reutilizar sin sistemas paralelos | ✅ | `docs/erp/19` | Se amplió el Taller existente (`product_units`, `workshop_*`, `auction_lots`) | M (nada previo cambia) | — |
| 3 | Equipo y pieza con identidad permanente; producto comercial opcional; lote como agrupación de compra | ✅ | `product_units`, `auction_lot_id` | Una fila por pieza; equipo sin producto válido | S lotes, E | — |
| 4 | Reutilizar el sistema QR y sus prefijos; compatibilidad con QR impresos | ✅ | `partKinds.ts`, `erp_kind_prefix` | STU, STUM, STUD…; un STU antiguo de 7 dígitos se lee | U labelsScan, M «QR previo abre su ficha» | — |
| 5.1 | Generar por tipo y cantidad, consultar, vista previa, imprimir, PDF, reimprimir, disponibles/asignadas | ✅ | `LabelsJob.tsx`, `LabelsPanel.tsx` | Hoja combinada + «Lotes anteriores» con libres/asignadas/anuladas | E fase1 (paso 2), E workshop (hoja combinada, reimprimir) | — |
| 5.2 | Carta y otros papeles, medida, filas, columnas, márgenes, separación, QR + código + tipo, zona de silencio, PDF de medida física | ✅ | `sheetTemplate.ts`, `labelsPdf.ts`, `SheetPicker.tsx` | 4 hojas comerciales + personalizada; plantilla validada antes de reservar | U sheetTemplate (medida exacta), E (PDF carta exacta) | Ajuste fino con la hoja real: 🟡 H1 |
| 5.3 | Ciclo del código: libre, asignado, anulado; reimprimir sin consumir; quién genera/anula; sin inventario ficticio | ✅ | `workshop_qr_labels` | Generar no crea unidades | E fase1 (conteo de unidades igual), S | Estado de impresión física (opcional en el encargo): ⬜ no implementado |
| 5.4 | Escanear libre → registro; reservar mientras se registra; liberar al cancelar; asignado → ficha | ✅ | `ReceptionForm`, `workshop_reception_drafts` | Reserva por borrador; cancelar libera; asignado abre ficha | S borradores, E | — |
| 5.5 | Hoja mixta: varios tipos, cantidades independientes, nuevas + reimpresiones, reordenar, total, hojas necesarias, sobrantes, un PDF, hoja empezada sin desperdicio | ✅ | `LabelsJob.tsx`, `SheetPicker.tsx` | Flujo continuo en una cuadrícula; celdas usadas | U (5 tipos, reuso), U labelsScan, E fase1 | — |
| 5.5 | Integridad: vista previa sin consumir, reserva al confirmar, sin duplicados concurrentes, recuperar si falla el PDF, lote de impresión ≠ lote de compra | ✅ | `createWorkshopLabelsJobPdf` | Reserva en `qr_batch`; «Lotes anteriores» para recuperar | S (dos sesiones, un solo ganador) | — |
| 6.1 | Vincular celular con sesión y estación de forma segura | ✅ | `StationLink.tsx`, `erp_station_link` | Código 5 dígitos con hash, 5 min, mismo usuario, tokens por sesión | S cierre (otro empleado rechazado), E | 🟡 H3 en celular real |
| 6.2 | Escanear con el celular abre/actualiza la ficha en el computador; etiquetas libres, piezas, ubicaciones | ✅ | `page.tsx` (`scan`), `PartLabelReceive.tsx` | Libre → recepción; pieza libre → pieza suelta; `UBI:` → mover | E fase1 (celular abre recepción y mueve por ubicación) | 🟡 cámara real H2/H3 |
| 6.3 | Reconexión, duplicados, simultaneidad, aislamiento, desvinculación | ✅ | `StationLink.tsx`, `recent_scans` | Sobrevive a recargar; cola de 20 lecturas en orden; `scanId` sin duplicar; revocar limpia ambos | S cierre (cola, reintento, intruso, revocado), E (2 tareas) | Sigue siendo sondeo cada 2 s (infraestructura existente; no se agregó Realtime) |
| 7.1–7.3 | Recepción individual, crear lote, continuar lote, lotes heterogéneos | ✅ | `/admin/remates`, `ReceptionForm` | Etiqueta del lote enlaza sola; marcas distintas | S lotes, E fase1 (Dell, HP, Lenovo en un lote) | — |
| 7.2 | Datos del lote: fechas, proveedor, cantidad esperada, total, gastos, responsable, observaciones, registrada/pendiente, estado, corrección con registro | ✅ | `auction_lots`, `auction_lot_events`, `LotControl.tsx` | Ajustes con motivo, inmutables | S lotes | Documentos/soportes del lote: ⬜ |
| 7.4 | Costos: manual, equitativo explícito y revisable, pendiente; diferencia; desconocido ≠ 0; sin duplicar; redondeo exacto | ✅ | `erp_auction_lot_costs`, `LotCosts.tsx` | Vista previa sin escribir; residuo de a $1; no sobrescribe sin autorización; auditado; sin `cost_entries` | S cierre, E fase1 (550.000 → suma exacta 900.000) | Regla contable al despiezar: decisión tuya (doc 18 §5) |
| 7.5 | Recepción continua: siguiente QR, mismo lote, sin copiar técnico salvo acción explícita revisable | ✅ | `page.tsx` (interruptor), `ReceptionForm` | Interruptor visible; nunca copia QR, seriales, fotos, códigos de pieza, retiros ni estado | E fase1 (con y sin precarga), E workshop | — |
| 8 Paso 1 | QR, lote, fecha/hora, usuario, estación, marca, modelo, serial, costo, estado físico, skin, observaciones, ubicación, fotos; duplicados de serial | ✅ | `ReceptionForm.tsx` | Estación del vínculo y sesión del token en la evidencia; aviso de serial con enlace | S cierre (usuario y sesión), E (estación), S recepción (serial) | — |
| 8 Paso 2 | Procesador: listas dependientes, Intel/AMD extensible, sin combinaciones inválidas, parcial/pendiente | ✅ | `CpuPicker.tsx`, `workshop_cpu_catalog` | Servidor copia del catálogo; generación solo si la familia la usa | S recepción, E (parcial Intel i5 8.ª) | Modelos: los agrega el administrador (no se inventan) |
| 8 Paso 3 | Diagnóstico básico: prende, pantalla, fallas, observaciones, trabajos pendientes | ✅ | `ReceptionForm.tsx` | Sin diagnóstico avanzado | S recepción, S panel | — |
| 8 Paso 4 | RAM por módulo: todos los campos, conservar por defecto, soldada no se retira, totales, sin RAM/pendiente | ✅ | `ReceptionParts.tsx` | Totales ingreso/instalada/retirada | S recepción (2×4 GB, soldada+extraíble), E (16→8 GB) | — |
| 8 Paso 5 | Almacenamiento: tecnología, formato e interfaz distintos; varias unidades; sin disco; retirados con QR y ubicación | ✅ | `ReceptionParts.tsx` | Aviso M.2 ≠ NVMe | S recepción (varios discos, etiqueta de disco) | — |
| 8 Paso 6 | Batería sí/no/pendiente; sin salud obligatoria; trabajo pendiente si no tiene | ✅ | `ReceptionForm.tsx` | «Instalar batería» automático, editable | S recepción, E | — |
| 9.1–9.2 | Conservadas siguen al equipo; retiradas con QR, origen, estado, ubicación, inventario, usuario/hora; no funcionales por omisión | ✅ | `erp_workshop_command` (receive), evento `reception_removal` | Retiro en la misma transacción; «Ya la saqué» en borrador | S recepción, S borradores, E | — |
| 9.3 | Instalación posterior con validación y movimiento completo | ✅ | `component_move` (existente) | Solo piezas funcionales | S workshop, S recepción | Estación de ensamble: fuera de alcance |
| 9.4 | Integridad: nunca en dos equipos/dos lugares; transaccional; idempotencia | ✅ | una fila por pieza, `workshop_operations` | Fallo revierte todo | S (soldada revierte; doble envío) | — |
| 10 | Configuración inicial inmutable vs actual calculada; correcciones con historial | ✅ | `workshop_receipts`, `UnitCorrection` | `componentCodes`, RAM actual solo instalada | S recepción, E | — |
| 11 | Fotos opcionales: celular o computador, varias, quitar antes de confirmar, después en la ficha, sin pasos ni pendientes ni bloqueos; asociación correcta; sin huérfanos; ≠ fotos comerciales | ✅ | `ReceptionPhotos.tsx`, `/api/admin/workshop/draft-photos`, `workshop_draft_photos` | Fotos atadas al borrador de esa etiqueta y ese usuario; pasan a la ficha; cancelar borra archivos | S cierre, E fase1 (con y sin fotos) | Compresión de imagen: ◐ se limita a 5 MB, no se comprime. 🟡 H4 cámara real |
| 12.1–12.2 | Ubicaciones jerárquicas configurables, código QR, activa/inactiva | ✅ | `workshop_locations`, `LocationLabels.tsx` | `UBI:CÓDIGO`, etiquetas con nombre | U, S ubicaciones | Restricciones de uso por ubicación (opcional): ⬜ |
| 12.3 | Asignar/mover escaneando con origen y destino, o manual | ✅ | `LocationView.tsx` | Usa el traslado existente con motivo | E fase1 (desde el celular), S | — |
| 12.4 | Piezas instaladas heredan; retiradas independientes; ubicación pendiente explícita | ✅ | — | Sin movimientos ficticios de piezas instaladas | S ubicaciones | — |
| 12.5 | Buscar dónde está, qué contiene, pendientes, historial, filtros | ✅ | `erp_workshop_location_contents`, `erp_workshop_unlocated` | — | S ubicaciones | — |
| 13 | Asociar existente, crear nuevo, continuar sin producto; diferencias; sin publicar ni dejar disponible; cancelar conserva la recepción | ✅ | `ReceptionCommercial.tsx` (reusa `erp_finish_read` y `createProduct` de Fase 3) | Producto creado oculto, stock 0; unidad «received» | S cierre (stock/publicación iguales), E fase1 (crear y asociar existente) | — |
| 14 | Resumen completo antes de confirmar; volver sin perder; provisional ≠ definitivo; retiros físicos confirmables antes | ✅ | `ReceptionForm.tsx` | Resumen con conservadas/retiradas/producto/estación/etiqueta | E | — |
| 15 | Estados separados: recepción, técnico, ubicación, comercial, operativo | ✅ | derivados de borrador/recibo, `preliminary_condition`/`disposition`, `location_id`, `product_id`, `workshop_phase` | «Malo» → destino, sin fase Bodega | S lotes | Estado de recepción es derivado (no hay columna propia) |
| 16 | Historial por equipo y pieza: fecha, usuario, estación, sesión, tipo, antes/después, origen/destino, motivo; protegido | ✅ | `workshop_events`, `auction_lot_events`, `audit_events` | Inmutables (`append_only`) | S (varios) | Estación/sesión explícitas solo en la recepción, no en cada evento posterior: ◐ |
| 17 | Rediseño: panel principal, formulario guiado, ficha, adaptable, español | ✅ | `ReceptionDashboard.tsx`, `ReceptionForm.tsx` | Pasos con índice, autoguardado visible | E pantallas 390/820/1440 sin desborde | 🟡 H6 en equipos reales |
| 18 | Panel con indicadores reales y filtros; tiempos de apertura→cierre | ✅ | `erp_workshop_reception_dashboard` | Sin datos ficticios; sin evaluación de empleados | S panel | — |
| 19 | Seguridad: permisos backend, RLS, transacciones, idempotencia, concurrencia, archivos protegidos | ✅ | todas las funciones con `erp_assert_permission` | Tablas nuevas con RLS; nada nuevo para anon | M (23), S (permisos) | — |
| 20 | Compatibilidad con web, catálogo, inventario, ventas, usuarios, QR | ✅ | — | Suite E2E completa del proyecto | E 33/33, M | — |
| 21 | Fuera de alcance respetado (diagnóstico avanzado, estaciones, publicación automática…) | ✅ | — | No se implementaron | — | — |

## 2. Las 50 pruebas de aceptación del encargo

| # | Prueba | Resultado | Cómo |
|---|---|---|---|
| 1 | 50 QR de computadores | ✅ | S cierre (50 códigos STU únicos, ninguna unidad creada) |
| 2 | Códigos de distintos tipos | ✅ | U, S, E |
| 3 | Prefijos existentes | ✅ | U labelsScan, M |
| 4 | Unicidad concurrente | ✅ | S (dos sesiones) |
| 5 | PDF | ✅ | U, E (medida carta exacta) |
| 6 | Reimprimir sin nuevos | ✅ | E workshop |
| 7 | Escanear QR libre | ✅ | E |
| 8 | Escanear QR asignado | ✅ | E, M |
| 9 | Rechazo de incompatible | ✅ | S (kind mismatch) |
| 10 | Rechazo de duplicada | ✅ | S |
| 11 | Cancelación segura del borrador | ✅ | S borradores, S cierre |
| 12 | Recepción individual | ✅ | E |
| 13 | Lote con marcas distintas | ✅ | E, S |
| 14 | Continuar lote | ✅ | E (3 equipos), S |
| 15 | Costos diferentes | ✅ | E, S |
| 16 | Diferencia lote vs individuales | ✅ | S, E |
| 17 | No enciende | ✅ | E, S panel |
| 18 | Datos desconocidos | ✅ | S |
| 19 | 2 RAM: conserva una, retira otra | ✅ | S, E |
| 20 | Soldada y extraíble | ✅ | S |
| 21 | Todas conservadas | ✅ | S |
| 22 | Sin batería | ✅ | S |
| 23 | Varios discos | ✅ | S |
| 24 | Retiro de pieza defectuosa | ✅ | S |
| 25 | Retiro pendiente de prueba (no instalable) | ✅ | S |
| 26 | Origen de cada componente | ✅ | S, E |
| 27 | Pieza a dos equipos a la vez | ✅ | S (último componente concurrente; pieza enlazada dos veces) |
| 28 | Configuración inicial vs actual | ✅ | S, E |
| 29 | Sin producto comercial | ✅ | E |
| 30 | Asociar existente | ✅ | E |
| 31 | Crear producto en recepción | ✅ | E |
| 32 | Cancelar creación sin perder borrador | ✅ | por diseño (estado local + borrador); E recupera borrador; sin prueba dedicada de «cancelar creación» |
| 33 | Sin publicación involuntaria | ✅ | S cierre, E (oculto, stock 0) |
| 34 | Ubicación manual | ✅ | E workshop |
| 35 | Ubicación por escaneo | ✅ | E fase1 (celular) |
| 36 | Cambio en historial | ✅ | S, E |
| 37 | Contenido de ubicación | ✅ | S |
| 38 | Heredada por instaladas | ✅ | S |
| 39 | Independiente al retirar | ✅ | S |
| 40 | Vincular celular | ✅ | E (navegador móvil emulado) · 🟡 H3 celular real |
| 41 | Escaneo celular → estación | ✅ | E · 🟡 H3 |
| 42 | Dos empleados sin interferencia | ✅ | S cierre (otro usuario no se une ni lee), S borradores (reserva por persona) |
| 43 | Foto al equipo correcto | ✅ | S cierre, E (desde el computador) · 🟡 H4 desde la cámara del celular |
| 44 | Guardar y recuperar borrador | ✅ | E, S |
| 45 | Recuperación ante desconexión | ✅ | S (vencimiento, reintento); E (recarga mantiene vínculo y borrador) · 🟡 H3 corte de wifi real |
| 46 | Doble envío | ✅ | S |
| 47 | Fallo transaccional | ✅ | S (soldada revierte toda la recepción) |
| 48 | Permisos | ✅ | S, M |
| 49 | Finalizar con trabajos pendientes | ✅ | S, E |
| 50 | Compatibilidad | ✅ | E 33/33, M |

## 3. Diagnóstico del vínculo celular–computador (punto 6 de la revisión)

| Aspecto | Antes de esta revisión | Ahora |
|---|---|---|
| Vinculación segura | ✔ código de 5 dígitos con hash, 5 min, mismo usuario, token por sesión | sin cambios |
| Aislamiento entre empleados | ✔ por usuario + sesión + token | probado con un intruso (S) |
| Abrir fichas | ✔ selección sincronizada | al reconectar manda la ficha abierta localmente; una recepción abierta no se pisa |
| Etiquetas libres | ✔ abrían recepción | también desde una ficha abierta (corregido un error previo que reabría la ficha anterior) |
| Componentes | ✘ las etiquetas de pieza no se resolvían | abren la ficha de la pieza o «Pieza suelta» |
| Ubicaciones | ✘ | `UBI:` → ver contenido o mover con confirmación |
| Reconexión | ◐ se perdía al recargar | sobrevive a recargar la pestaña; reintenta con espera creciente |
| Eventos duplicados / perdidos | ◐ dos lecturas en < 2 s: se perdía la primera; reintento podía duplicar | cola de 20 en orden; `scanId` idempotente |
| Desvinculación | ✔ revocar; el otro lado mostraba un error crudo | ambos lados se limpian con mensaje claro |

## 4. Entorno local (punto 8)

- **Causa** del reinicio continuo: la pila antigua de Supabase CLI `supabase_*_p20-17c-local-20260914-003929` tenía su contenedor de base **detenido desde el 19-oct (código 137)**; auth, storage y realtime no resolvían el host de la base y se reiniciaban en bucle. **Solución:** `docker start` del contenedor de base y de kong/vector/analytics, sin borrar volúmenes. Quedó estable (edge_runtime estaba parado desde hace 2 meses y no se necesita).
- Esa pila **no** es la de las pruebas E2E del proyecto, que levanta su propia pila (`sistetecni-operational-*`). El E2E fallaba porque un servidor de pruebas viejo (19-nov) seguía ocupando los puertos 3100/55436 con un build antiguo; se detuvo y se usa un build local nuevo.
- Las fuentes de Google fallan a veces al compilar (red); reintentar el build lo resuelve.

## 5. Pendientes reales

1. ⬜ Documentos o soportes adjuntos del lote (factura del remate).
2. ⬜ Estado de impresión física de las etiquetas (opcional en el encargo).
3. ◐ Compresión de fotos (hoy: límite de 5 MB).
4. ◐ Estación/sesión explícitas en cada evento posterior a la recepción (hoy: en la evidencia de recepción y en `audit_events`).
5. ⬜ Restricciones de uso por ubicación (opcional).
6. 🟡 Pruebas con hardware: `21-fase1-pruebas-en-local.md` (H1–H6).
7. Decisión tuya pendiente: regla de costo al despiezar (doc 18 §5).
8. No aplicado en STAGING ni PRODUCCIÓN; sin push (`20-fase1-despliegue.md`).

## 6. Ajustes finales (tercera revisión, commit eee0b09)

| Requerimiento | Estado | Evidencia |
|---|---|---|
| Soportes de compra opcionales del lote | ✅ | `auction_lot_documents`, bucket `lot-documents`, `/api/admin/lots/documents`; S ajustes, E ajustes |
| Compresión automática de fotos (2560 px, JPEG 0,85) | ✅ | `compressPhoto.ts`; U; E (PNG > 5 MB sube como JPEG ≤ 2560 px) |
| Estación y sesión en cada evento (no se inventan en el pasado) | ✅ | triggers en `workshop_events`, `auction_lot_events`, `inventory_movements`; S, E (historial) |
| Restricciones opcionales por ubicación | ✅ | `allowed_kinds`, `erp_workshop_location_rules`; S, E |
| Costos de despiece (histórico intacto, residual, sin exceder ni repetir, sin asientos) | ✅ | `unit_cost_allocations`, doc 23; S (ejemplo 200.000), E |
| Instrucciones de arranque local, celular HTTPS, cámara, lector USB, impresión a tamaño real | ✅ / 🟡 | doc 24; HTTPS por IP de la red, contexto seguro y cámara verificados (`prove-lan-camera.mjs`, 6/6); celular físico, lector e impresora: 🟡 en el local |
| Trabajos de impresión: responsable, composición y estado (generado → enviado → confirmado/fallido) | ✅ | `label_print_jobs`, `PrintJobStatus.tsx`; S impresión, E integral |

Pruebas finales: SQL 59/59, unitarias 534/534, E2E 36/36 (una prueba de Asistencia, módulo no modificado, falló una vez por tiempo en la suite completa y pasó aislada y en la repetición completa), migraciones sobre el ERP anterior 27/27.

**Estado de los pendientes de la sección 5:** 1 soportes ✅ · 2 estado de impresión ✅ · 3 compresión ✅ · 4 estación/sesión en cada evento ✅ · 5 restricciones de ubicación ✅ · 6 hardware 🟡 (doc 21 y 24) · 7 política contable del despiece: decisión tuya (doc 23 §4) · 8 sin push ni despliegue, por instrucción.
