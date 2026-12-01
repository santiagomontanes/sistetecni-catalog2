# 20 · FASE 1 — Despliegue, respaldo, verificación y recuperación

Estado: **preparado, NO aplicado en STAGING ni en PRODUCCIÓN.** No se hizo push. Cada paso remoto requiere tu autorización explícita.

## 1. Qué se despliega

| Orden | Migración | Qué agrega | Reemplaza funciones |
|---|---|---|---|
| 1 | `20261201010000_fase1_lotes_destino.sql` | lote en cada unidad, estado y gastos del lote, `auction_lot_events`, `disposition` | `erp_workshop_command`, `erp_workshop_guard_unit` |
| 2 | `20261201020000_fase1_recepcion_ampliada.sql` | `workshop_cpu_catalog` (+16 familias públicas), búsqueda de seriales | `erp_workshop_command` |
| 3 | `20261201030000_fase1_borradores.sql` | `workshop_reception_drafts` y sus funciones | `erp_workshop_command` |
| 4 | `20261201040000_fase1_ubicaciones.sql` | contenido de ubicación y pendientes de ubicación (solo lectura) | — |
| 5 | `20261201050000_fase1_panel.sql` | panel de recepción (solo lectura) e índices parciales | — |
| 6 | `20261202010000_fase1_cierre.sql` | etiqueta física, `workshop_draft_photos`, costos del lote, cola de lecturas del celular | `erp_workshop_command`, `erp_station_link`, `erp_workshop_read`, `erp_auction_lot_stats`, `erp_reception_draft_cancel` |
| 7 | `20261203010000_fase1_ajustes.sql` | estación/sesión en eventos, restricciones de ubicación, soportes del lote (bucket `lot-documents`), costos de despiece | — (triggers nuevos) |
| 8 | `20261203020000_fase1_impresion.sql` | trabajos de impresión de etiquetas y su estado | — |

Todas son **aditivas**: columnas nulas, tablas nuevas con RLS, `create or replace`. Ninguna borra ni reescribe filas. Las unidades antiguas en la fase `warehouse` se conservan (la interfaz ya no envía nuevas a esa fase).

Prerrequisitos en el remoto (ya existentes desde migraciones anteriores, verificar; el bucket `lot-documents` lo crea la 7): `20261023…` a `20261119010000` aplicadas; bucket privado `workshop-private`; `erp_workshop_settings.enabled`.

Aplicación: aplicar **en este orden y una sola vez** cada archivo. Cada uno es idempotente: si un despliegue se corta, se reaplica el mismo archivo sin daño (probado). **No** reaplicar un archivo antiguo después de uno posterior (el 6 cambia el tipo de retorno de `erp_auction_lot_stats`).

## 2. Antes de tocar nada

1. Confirmar que nadie está recibiendo equipos (ventana corta, idealmente fuera de horario).
2. Respaldo completo y recuperable de la base (esquema + datos), por ejemplo `pg_dump --format=custom` del proyecto, guardado fuera del servidor. Verificar que el archivo abre con `pg_restore --list`.
3. Guardar la definición actual de las funciones que se reemplazan (para revertir sin restaurar todo):
   ```sql
   select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('erp_workshop_command','erp_workshop_guard_unit','erp_station_link','erp_workshop_read','erp_auction_lot_stats','erp_reception_draft_cancel');
   ```
4. Conteos de referencia (solo lectura):
   ```sql
   select (select count(*) from product_units) unidades, (select count(*) from workshop_qr_labels) etiquetas,
          (select count(*) from workshop_receipts) recibos, (select count(*) from auction_lots) lotes,
          (select sum(stock) from products) stock_web, (select count(*) from product_units where workshop_phase='warehouse') en_bodega_fase;
   ```

## 3. Ensayo obligatorio (local, ya automatizado)

```bash
docker start sistetecni-operational-test
npm run test:fase1:migraciones   # base con el estado anterior + datos; 8 migraciones en orden con reintento; 27 comprobaciones
npm run test:fase1:sql           # 59 pruebas SQL sobre PostgreSQL real
npm run test:unit                # unitarias (incluye QR legibles desde el PDF)
# Navegador (Auth/REST/Storage reales locales):
node scripts/operational/browser-services.mjs && node scripts/operational/build-local.mjs && node scripts/operational/browser-app.mjs start
npx playwright test               # 36 E2E, incluida la FASE 1 integral y los ajustes
```
Resultados de esta entrega: ver `19-fase1-recepcion-diagnostico.md` §4 y `22-fase1-matriz-cumplimiento.md`.

## 4. Aplicación (cuando lo autorices)

1. STAGING primero, en el orden de la tabla, y `notify pgrst, 'reload schema';` (cada archivo ya lo incluye).
2. Desplegar el código de esta rama en STAGING. Recorrer `21-fase1-pruebas-en-local.md` con un celular y la impresora.
3. Solo después, PRODUCCIÓN: mismo orden, mismo procedimiento, y desplegar el código.

## 5. Verificación posterior (solo lectura)

```sql
-- Tablas nuevas con RLS
select relname, relrowsecurity from pg_class where relname in ('auction_lot_events','workshop_cpu_catalog','workshop_reception_drafts','workshop_draft_photos');
-- Conteos: deben ser idénticos a los de §2.4 (salvo workshop_cpu_catalog, que nace con 16 familias)
-- Ninguna función nueva ejecutable por anon
select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
  and (p.proname like 'erp_reception%' or p.proname like 'erp_draft%' or p.proname like 'erp_auction%') and has_function_privilege('anon',p.oid,'execute');
-- Un QR antiguo asignado sigue resolviendo (como un usuario del ERP, desde la app): abrir /admin/taller?qr=STU-xxxxxx
```
En la aplicación: abrir Taller → Fase 1 (panel visible), escanear una etiqueta antigua (abre su ficha), abrir Lotes y remates (resumen de costos visible).

## 6. Si algo falla

| Situación | Acción |
|---|---|
| Error al aplicar un archivo | Cada archivo va en una transacción (`begin … commit`): no queda a medias. Corregir y reaplicar el mismo archivo. |
| La app nueva falla pero la base está bien | Volver a desplegar el código anterior. Las columnas y tablas nuevas no molestan al código viejo. |
| Hay que volver a las funciones anteriores | Restaurar con las definiciones guardadas en §2.3 (cada migración documenta en su encabezado cuál restaurar). No borrar columnas ni tablas: no hace falta y se perdería historial. |
| Detener la recepción sin perder nada | `erp_workshop_command('configure','{"enabled":false}',…)` como administrador: bloquea comandos y conserva lecturas. |
| Pérdida o corrupción de datos | Restaurar el respaldo de §2.2 (último recurso; implica perder lo registrado después). |

Las fotos de borradores cancelados se borran al cancelar; si alguna quedara (fallo de red), `erp_draft_photos_to_purge()` las lista y la próxima cancelación las limpia.

## 7. Registro del despliegue a PRODUCCIÓN (2026-12-01, autorizado por el dueño)

| Paso | Resultado |
|---|---|
| Estado previo | 74 migraciones, última `20261119010000` (igual al estado validado) |
| Respaldo | `~/respaldos-fase1/prod-antes-fase1-20261201-181121.dump` (pg_dump 17, esquemas public, storage, auth, supabase_migrations; 103 tablas con datos; `pg_restore --list` correcto) |
| Ensayo | Respaldo restaurado en local + 8 migraciones: sin errores; 0 de 65 tablas previas cambiaron; RLS en las 7 nuevas; nada nuevo para anon. Copia borrada después. |
| Aplicación | 8 migraciones en orden por el pooler IPv4 (`aws-1-us-east-1`), cada una en su transacción, registradas en `supabase_migrations.schema_migrations` → 82, última `20261203020000` |
| Verificación | 0 tablas previas con conteo distinto; RLS en las nuevas; 0 funciones nuevas ejecutables por anon; buckets privados; taller activo; API REST expone las tablas nuevas |
| Código | `main` → `4753721` (árbol idéntico a `fb3ac97`, probado); Vercel Production **Ready**, alias `https://sistetecni.com` |
| Humo | /, /catalog, /admin/login, /admin/taller, /admin/remates → 200; APIs nuevas sin sesión → 403 |

Recuperación: §6 (redeploy del commit anterior en Vercel, o restaurar `pg_restore` del respaldo como último recurso).
