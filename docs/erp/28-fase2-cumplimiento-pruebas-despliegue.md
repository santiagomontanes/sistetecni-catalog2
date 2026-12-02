# 28 · FASE 2 — Matriz de cumplimiento, pruebas, despliegue, riesgos y limitaciones

Rama `feat/fase2-diagnostico`. **No desplegada.** No se ha hecho push ni se ha aplicado ninguna migración en STAGING ni en PRODUCCIÓN.

## 1. Pruebas ejecutadas (resultados reales, entorno local desechable)

| Suite | Resultado |
|---|---|
| `tests/sql/fase2-diagnostico.test.mjs` | 12/12 |
| `tests/sql/fase2-planificacion.test.mjs` | 13/13 |
| Suite SQL completa (`tests/sql/*.test.mjs`, 12 archivos, FASE 1, taller, lotes, etc.) | 85/85 *(ver nota)* |
| Unitarias (`npm run test:unit`) | 534/534 |
| `tsc --noEmit` y `next lint` | sin errores (solo los avisos previos de `<img>`) |
| E2E `tests/e2e/fase2.spec.ts` (navegador real, build de producción) | 2/2 |
| E2E completa (regresión, 42 pruebas) | 41/42 a la primera; la falla se corrigió y su archivo pasa 7/7 (ver §1.1) |

Nota: la prueba de la FASE 1 «el pasado no se inventa» revisaba todo el historial de la base compartida y fallaba por datos de corridas anteriores. Ahora compara el antes y el después de sus propias acciones.

### 1.1 Regresión E2E
Suite completa con el build de producción local: **41 pasaron y 1 falló** (10,6 min). La falla venía del cambio de nombre de la pestaña «Fase 2 · Revisión» a «Fase 2 · Diagnóstico»: `fase1-ajustes.spec.ts` buscaba el nombre viejo. Se actualizó el selector y ese archivo pasa **7/7**; `fase2.spec.ts` pasa **2/2**.

### 1.2 Pruebas que requieren hardware físico (pendientes, las hace el propietario)
- **F2‑H1**: escanear con el celular un equipo, una herramienta (STUM/STUD) y una ubicación en la estación vinculada.
- **F2‑H2**: instalar físicamente una RAM de pruebas, registrar y devolver.
- **F2‑H3**: retirar el disco propio, probar con un SSD de pruebas y reinstalarlo.
- **F2‑H4**: un equipo real que no enciende → avería → Bodega.
- **F2‑H5**: dos empleados con dos celulares en dos equipos a la vez.
- **F2‑H6**: instalar una RAM comprada, verificación final y cierre.

## 2. Matriz de cumplimiento (casos 1–90 del requerimiento)

Leyenda:
- **SQL**: prueba SQL automatizada.
- **E2E**: navegador.
- **UI**: implementado en la interfaz sin prueba E2E específica.
- **Físico**: requiere hardware.

| Casos | Estado | Evidencia |
|---|---|---|
| 1–2 Registrar 5 herramientas y agregar más | ✔ SQL | fase2-diagnostico «1-2» |
| 3–5 Asignar, impedir doble uso, devolver | ✔ SQL + E2E | «3-4», «5, 9», e2e diagnóstico |
| 6 Sesión interrumpida conserva la herramienta | ✔ SQL | «6» |
| 7–8 No es inventario comercial ni transfiere costo | ✔ SQL + E2E | «7-8», «3-4», e2e buscador |
| 9 Impedir finalizar con herramientas | ✔ SQL + E2E | «19-23», «78-79» |
| 10–11 Iniciar FASE 2 y recuperar datos de FASE 1 | ✔ SQL + UI | «10-11»; la ficha del Taller muestra todo |
| 12–13 RAM original / sin RAM con herramienta | ✔ SQL | «3-4» |
| 14 RAM soldada | ✔ SQL | «15» (no se retira), plan «42-48» (cuenta en la capacidad) |
| 15–16 Retiro temporal y reinstalación sin despiece | ✔ SQL | «15», «19-23» |
| 17 Equipo sin batería | ✔ UI | pruebas de batería «No aplica» con justificación; la batería requerida por el plan genera necesidad |
| 18 No enciende | ✔ SQL | «17-18, 33» |
| 19–23 Resultados, recuperación, estados, sin fotos, obligatorias | ✔ SQL + E2E | «19-23» |
| 24 Contrato futuro | ✔ SQL | planificación «24», doc 27 |
| 25–27 Varias averías, alertas, sin solución | ✔ SQL + E2E | «25-32», e2e |
| 28–32 Correctivo con y sin repuesto/gasto, repetir prueba, sin cerrar sin verificación | ✔ SQL + E2E | «25-32» |
| 33–34 Bodega y recuperación | ✔ SQL / UI | rechazo + ubicación (traslado existente); reabrir diagnóstico |
| 35–41 Buscador | ✔ SQL + E2E | planificación «35-41», e2e |
| 42–48 Planificación individual y por lote, RAM soldada, separación de tecnologías | ✔ SQL + E2E | «42-48», e2e plan |
| 49–54 Exclusiones, faltantes, cotización pendiente, capital | ✔ SQL | «49-54» |
| 55–58 Solicitud, aprobación sin inventario, compra parcial | ✔ SQL + E2E | «55-58» |
| 59 Completar algunos sin esperar el lote | ✔ SQL | «59…» |
| 60–61 Recalcular y liberar reservas; una pieza para un equipo | ✔ SQL | «60», «61, 51» |
| 62–70 Instalación, retiro, costos, reinstalación | ✔ SQL | «59, 62-66, 68-70…» |
| 67 Pieza recuperada de otro equipo | ✔ por diseño | su costo asignado (doc 23) suma en el destino; sin prueba dedicada |
| 71–72 Correctivos con gasto; costos pendientes | ✔ SQL | «25-32» (gasto `repair`), costo provisional |
| 73–74 Costo proyectado del lote; capital frente a inventario existente | ✔ SQL + UI | capital, panel del plan |
| 75 Transferencias duplicadas | ✔ existente | `unit_cost_allocations` (FASE 1) + idempotencia |
| 76 Interrapidísimo fuera del costo físico | ✔ SQL | «…77, 80-81» |
| 77–81 Finalizar, bloqueos, destino, sin publicar | ✔ SQL | «59…», «78-79» |
| 82 Celular‑computador | ↻ Reutiliza la FASE 1 | estación y sesión validadas en todas las tablas nuevas; prueba física F2‑H1 |
| 83 Dos empleados | ✔ SQL | diagnóstico retenido por responsable; herramienta única; F2‑H5 físico |
| 84 Permisos | ✔ SQL | vendedor rechazado, técnico sin costos, solo el administrador aprueba |
| 85 Reintentos | ✔ SQL | misma clave → sin duplicar |
| 86 Fallo transaccional | ✔ por diseño | un comando = una transacción; las pruebas de rechazo verifican que no queda nada a medias |
| 87–90 Regresión FASE 1, Reparación, productos, ventas | ✔ SQL completa + unitarias; E2E en §1.1 | |

## 3. Despliegue (cuando el propietario lo autorice)

1. **Respaldo** de producción con `pg_dump` 17 (imagen `postgres:17`, pooler IPv4), y comprobar `pg_restore --list`. Procedimiento del doc 20.
2. **Ensayo**: restaurar el respaldo en local, aplicar las dos migraciones en orden y correr `tests/sql/fase2-*.test.mjs` contra una copia.
3. **Aplicar en producción**, cada migración en su transacción:
   - `20261210010000_fase2_diagnostico.sql`
   - `20261210020000_fase2_planificacion.sql`
   - Registrar ambas en `supabase_migrations.schema_migrations`.
4. **Verificar**:
   - RLS en las tablas nuevas y ninguna función nueva ejecutable por `anon`;
   - `erp_fase2_settings.import_enabled=false`;
   - las tablas previas con el mismo conteo.
5. **Código**: merge a `main`; Vercel publica. Pruebas de humo: `/admin/fase2` y `/admin/taller`.
6. **Configurar**:
   - asignar propósitos a las ubicaciones (Fase 2 → Ajustes);
   - registrar las herramientas (2 SSD SATA, 1 NVMe, 2 RAM) con sus etiquetas STUM/STUD.

**Recuperación**: volver a desplegar en Vercel el commit anterior. Las migraciones son aditivas: se pueden dejar o hacer `drop` de las funciones nuevas y de los disparadores `product_units_tool_guard` y `product_units_reservation_guard`. Restaurar el respaldo es el último recurso.

## 4. Riesgos

- Los disparadores nuevos sobre `product_units` (herramienta y reserva) afectan a toda escritura de piezas. La suite SQL completa pasa, pero hay que vigilar errores `fase2_component_reserved_other` en Reparación si se instala una pieza reservada para otro equipo (es el comportamiento buscado).
- El localizador y el panel calculan el perfil de cada equipo al vuelo: funciona para cientos de equipos. Para miles, convendría una vista materializada.
- La coincidencia de piezas depende de atributos registrados (tecnología, formato, capacidad, interfaz). Si faltan, la pieza se cuenta igual cuando el dato es desconocido, o se marca «compatibilidad por verificar».

## 5. Limitaciones y pendientes reales

- **Ranuras de RAM**: el ERP no las conoce. Si la diferencia no es un módulo estándar, se proponen módulos de reemplazo y se marca «verificar compatibilidad».
- **Precio «promedio histórico»**: no se calcula; las fuentes son cotización, precio manual y último costo de compra.
- **Proveedor sugerido** por línea: el campo existe, pero la interfaz no lo propone.
- **Evidencia fotográfica** por resultado o avería: se usan las fotos opcionales del equipo (FASE 1), sin vínculo a una prueba específica.
- **Botón «Subir informe»** del software de diagnóstico: el contrato y las funciones están listos; falta el botón (doc 27).
- **Regla contable de despiece** (doc 23 §4): el costo actualizado ya aplica la fórmula de este requerimiento. Los reportes de rentabilidad existentes **no** se cambiaron: siguen con el costo histórico hasta que el propietario lo autorice.
- **Interrapidísimo**: ya existe (`erp_shipping_*`, `sale_fee`). No se modificó.
