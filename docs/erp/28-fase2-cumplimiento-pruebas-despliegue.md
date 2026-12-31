# 28 · FASE 2 — Cumplimiento, pruebas, despliegue, pruebas físicas, riesgos y limitaciones

Rama `feat/fase2-diagnostico`, a partir de `origin/main` = `1987e19`. **No desplegada:** sin push y sin migraciones en STAGING ni en PRODUCCIÓN.

Migraciones nuevas, en orden:
1. `20261210010000_fase2_diagnostico.sql`
2. `20261210020000_fase2_planificacion.sql`
3. `20261211010000_fase2_cierre.sql`

## 1. Pruebas ejecutadas (resultados reales, entorno local desechable)

| Suite | Resultado |
|---|---|
| Suite SQL completa (`tests/sql/*.test.mjs`, 13 archivos: FASE 1, taller, lotes, impresión y FASE 2) | **95/95** |
| · `fase2-diagnostico` / `fase2-planificacion` / `fase2-cierre` | 12/12 · 13/13 · 9/9 |
| Unitarias (`npm run test:unit`), incluye `updatedCost.test.ts` | **541/541** |
| Verificación de migraciones (`npm run test:fase1:migraciones`): base del ERP anterior con datos representativos; todas las migraciones desde la FASE 1, dos veces | **35/35** |
| Compilación de producción (`next build`) · `tsc --noEmit` · `next lint` | sin errores (solo los avisos previos de `<img>`) |
| E2E `tests/e2e/fase2.spec.ts` (4 recorridos) | **4/4** |
| E2E completa (regresión, build de producción local, 11,4 min) | **44/44** |

Nota de corrección: la prueba de la FASE 1 que buscaba la pestaña «Revisión» se actualizó a «Diagnóstico». La suite completa se volvió a ejecutar después de esa corrección.

## 2. Matriz de cumplimiento

### 2.1 Requerimiento FASE 2 (casos 1–90)

| Casos | Estado | Evidencia |
|---|---|---|
| 1–9 Herramientas de prueba | ✔ SQL + E2E | fase2-diagnostico «1-2», «3-4», «5, 9», «6», «7-8»; e2e diagnóstico |
| 10–24 Preparación y diagnóstico | ✔ SQL + E2E | «10-11», «15», «17-18, 33», «19-23»; contrato «24» |
| 25–34 Averías y correctivos | ✔ SQL + E2E | «25-32», «17-18, 33»; e2e |
| 35–41 Buscador | ✔ SQL + E2E | planificación «35-41» |
| 42–61 Planificación y compras | ✔ SQL + E2E | planificación «42-48», «49-54», «55-58», «59…», «60», «61, 51»; e2e plan |
| 62–76 Instalación y costos | ✔ SQL | planificación «59, 62-66…»; cierre «ejemplo obligatorio» |
| 77–81 Cierre y no publicación | ✔ SQL | «59…», «78-79» |
| 82–83 Celular y dos empleados | ✔ SQL (concurrencia) · físico F2‑H1, F2‑H5 | |
| 84–86 Permisos, reintentos y transacciones | ✔ SQL | idempotencia y rechazos en las tres suites |
| 87–90 Regresión | ✔ SQL completa + unitarias + migraciones + E2E completa | §1 |

### 2.2 Cierre funcional y financiero

| Requisito | Estado | Evidencia |
|---|---|---|
| Regla financiera (fórmula, una sola fuente) | ✔ | `erp_unit_updated_cost`; cierre «ejemplo obligatorio · entrega personal» (270.000) |
| Rentabilidad con costo actualizado y desglose | ✔ SQL + unitarias + E2E | `updatedCost.test.ts`; e2e «rentabilidad» |
| Costo congelado al vender; sin recálculo retroactivo | ✔ SQL | cierre «el costo de la venta queda congelado» |
| Ajuste autorizado, explícito y auditado | ✔ SQL | idem (solo administrador, auditoría, idempotente) |
| Ventas anteriores conservan su valor | ✔ SQL + unitarias | cierre «ventas anteriores conservan su método» |
| Provisional frente a definitiva; sin «utilidad neta» | ✔ unitarias + E2E | `updatedCost.test.ts`; e2e verifica que no aparece «Utilidad neta» |
| Entrega personal: 230.000 | ✔ SQL + unitarias | |
| Interrapidísimo: 195.000; descuento pendiente = provisional | ✔ SQL + unitarias | cierre «Interrapidísimo» |
| Consignación agrupada | ✔ ya existente | `scripts/operational/transport.integration.mjs`; la rentabilidad lee asignaciones y diferencias |
| Interrapidísimo fuera del costo físico | ✔ SQL | idem |
| Ranuras de RAM (soldada, ocupadas, sin ranuras, máximo) | ✔ SQL | cierre «ranuras de RAM» |
| Conexiones de almacenamiento (M.2 ≠ NVMe, integrado, 2,5" frente a M.2) | ✔ SQL | cierre «conexiones» |
| Referencia por modelo sugerida, sin sobrescribir | ✔ SQL | cierre «referencia por modelo» |
| Compras con restricciones; aprobación bloqueada si no se verifica | ✔ SQL + E2E | planificación «55-58»; e2e plan |
| Precio: manual, cotización, último y promedio; proveedores | ✔ SQL | cierre «precio de referencia» |
| Fotos opcionales en prueba, avería, correctivo y verificación | ✔ SQL + E2E | cierre «fotos»; e2e «ficha técnica y foto» |
| FASE 1 íntegra | ✔ | suite SQL completa, migraciones 35/35, E2E completa |

## 3. Procedimiento de despliegue (solo con autorización expresa del propietario)

### 3.1 Respaldo
```bash
mkdir -p ~/respaldos-fase2 && TS=$(date +%Y%m%d-%H%M%S)
export PGPASSWORD='<contraseña de producción>'   # solo en esa terminal; no escribirla en archivos
docker run --rm --network host -e PGPASSWORD -v "$HOME/respaldos-fase2:/r" postgres:17 pg_dump \
  "postgresql://postgres.fxbtubhhevbigflsyvqz@aws-1-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require" \
  --format=custom --schema=public --schema=storage --schema=auth --schema=supabase_migrations --file=/r/prod-antes-fase2-$TS.dump
docker run --rm -v "$HOME/respaldos-fase2:/r" postgres:17 pg_restore --list /r/prod-antes-fase2-$TS.dump | tail -3   # debe listar sin error
```
Copiar el `.dump` fuera del computador (disco externo o nube privada).

### 3.2 Ensayo de migraciones (sobre una copia, nunca en producción)
1. Restaurar el respaldo en un PostgreSQL 17 local desechable, por ejemplo una base nueva dentro de `sistetecni-operational-test`: `pg_restore --no-owner --dbname=...`.
2. Aplicar las 3 migraciones en orden con `psql -v ON_ERROR_STOP=1 -f`.
3. Comprobar en la copia:
   - mismos conteos de las tablas previas;
   - `select count(*) from sale_unit_cost_snapshots` = 0 (las ventas anteriores no se tocan);
   - ninguna función nueva ejecutable por `anon`;
   - RLS activo en las tablas nuevas.
4. Si algo falla, no se continúa.

### 3.3 Despliegue
1. Aplicar las 3 migraciones en producción, en orden y cada una en su transacción, con `psql` 17 por el pooler IPv4.
2. Registrarlas en `supabase_migrations.schema_migrations` (version, name).
3. Merge de `feat/fase2-diagnostico` a `main` y push: Vercel publica.
4. Primero la base y luego el código. El código tolera la falta de `erp_sale_cost_basis` (cae al método anterior), pero las pantallas de la FASE 2 necesitan sus funciones.

### 3.4 Verificación
- Pruebas de humo, responden 200: `/`, `/catalog`, `/admin/login`, `/admin/taller`, `/admin/fase2`, `/admin/rentabilidad`.
- Las APIs y funciones nuevas sin sesión deben rechazar.
- `erp_fase2_settings.import_enabled=false`.
- Rentabilidad: las ventas anteriores aparecen como «método anterior», con las mismas cifras que antes del despliegue (comparar 3 ventas).
- Configurar:
  - propósitos de las ubicaciones (Taller → 2 · Diagnóstico → Ajustes);
  - las 5 herramientas de prueba con sus etiquetas STUM/STUD.

### 3.5 Recuperación ante fallos
1. **Código**: en Vercel, «Promote» del despliegue anterior (`1987e19`). Es inmediato.
2. **Base**: las migraciones son aditivas. Con el código anterior, las tablas y funciones nuevas no se usan.
   - Si un disparador nuevo causa problemas, desactivarlo sin borrar datos: `alter table product_units disable trigger product_units_reservation_guard;` (también `product_units_tool_guard`, o `sale_items_cost_snapshot` en `sale_items`).
   - Luego volver a la versión anterior de las funciones redefinidas, aplicando de nuevo su definición desde `20261210020000`.
3. **Último recurso**: `pg_restore` del respaldo del paso 3.1. Se pierden los datos posteriores al respaldo: decisión del propietario.

## 4. Pruebas físicas F2‑H1 a F2‑H6 con la versión local (antes de desplegar)

Arranque (detalle en doc 24):
```bash
cd sistetecni-catalog2 && git checkout feat/fase2-diagnostico && npm ci
docker start sistetecni-operational-test
node scripts/operational/browser-services.mjs        # aplica las migraciones de la FASE 2 en la base local
npm run pilot:seed                                   # cuentas piloto, ubicaciones y QR de ejemplo
# Con celular (HTTPS obligatorio para la cámara): ver doc 24 §3 (mkcert, ERP_PILOT_ORIGIN…) y luego:
npm run pilot:build && npm run pilot:start           # https://IP-DEL-COMPUTADOR:3443/admin/login
```
Preparación, una vez, como administrador:
1. Activar el Taller.
2. Taller → 2 · Diagnóstico → Ajustes:
   - marcar una ubicación «Pendientes de FASE 2», una «Bodega», una «Listos para alistamiento» y una «Herramientas de prueba»;
   - Herramientas → registrar las 5 herramientas reales (2 SSD SATA, 1 NVMe, 2 RAM) con etiquetas STUM/STUD impresas.
3. Recibir en la FASE 1 al menos 3 equipos reales de un mismo lote, uno de ellos que no encienda.

| Prueba | Pasos | Resultado esperado |
|---|---|---|
| **F2‑H1** Celular | Vincular el celular a la estación. Escanear con el celular un equipo, una herramienta (STUM) y una ubicación (UBI). | El computador abre la ficha correcta; la herramienta y la ubicación se reconocen. |
| **F2‑H2** RAM de pruebas | Iniciar el diagnóstico de un equipo sin RAM. Instalar físicamente la RAM de pruebas y registrarla. Hacer las pruebas. Devolverla. | Mientras está puesta aparece la alerta; no se puede aprobar sin devolverla. Al devolverla, queda «Disponible». |
| **F2‑H3** Disco propio | Retirar el disco del equipo (indicando dónde queda guardado), probar con el SSD de pruebas y reinstalar el disco propio. | Sin despiece ni costo; el disco sigue en la configuración permanente. |
| **F2‑H4** No enciende | Marcar «No enciende» con lo comprobado, reportar la avería, «No puedo solucionarla» y trasladar a Bodega. | Alerta roja al escanear el equipo; aparece en el panel como pendiente de correctivo. |
| **F2‑H5** Dos empleados | Dos personas con dos celulares, cada una en un equipo distinto; luego intentar abrir el mismo equipo. | Cada estación ve solo lo suyo. En el mismo equipo, la segunda persona solo puede tomarlo escribiendo un motivo. |
| **F2‑H6** Instalación real | Llenar la ficha técnica (ranuras y conexiones verificadas). Planificar el lote, reservar e instalar una RAM o disco real comprado, verificación final, Finalizar FASE 2. | La configuración y el costo actualizado cambian una sola vez. El equipo queda «FASE 2 completada — Listo para alistamiento», sin publicarse. |

Anotar ✔ o ✘, con una foto de la pantalla si algo falla.

## 5. Riesgos

- Disparadores nuevos:
  - `sale_items_cost_snapshot` actúa en cada venta nueva, solo agregando filas;
  - `product_units_tool_guard` y `product_units_reservation_guard` afectan a toda escritura de piezas.
  - La suite completa pasa; si algo inesperado ocurre, se pueden desactivar sin perder datos (§3.5).
- El costo congelado depende de que los costos estén registrados **antes** de vender. Lo que llegue después va por ajuste auditado.
- El localizador, el panel y el plan calculan perfiles al vuelo: bien para cientos de equipos; para miles convendría materializar.
- La coincidencia de piezas depende de los atributos registrados. Sin ficha técnica, el plan marca «compatibilidad por verificar» y la compra definitiva exige verificar o aceptar explícitamente.

## 6. Limitaciones y pendientes reales

- **Botón «Subir informe»** del software de diagnóstico: no se habilita hasta que exista el software (decisión del propietario).
- **Evidencia fotográfica**: es por prueba (código), avería, correctivo y verificación. No por cada resultado individual repetido.
- **Proveedor sugerido**: se muestran los proveedores anteriores de piezas comparables; no se propone uno automáticamente.
- **Inventario valorizado** (informe operativo): sigue con el valor de adquisición.
- **Requieren intervención humana**: las pruebas físicas F2‑H1 a H6, la autorización de despliegue y cambiar la contraseña de la base de producción.

## 7. Registro del despliegue a PRODUCCIÓN (2026-12-02, autorizado por el propietario)

| Paso | Resultado |
|---|---|
| Respaldo | `~/respaldos-fase2/prod-antes-fase2-20261202-171832.dump` (pg_dump 17; public, storage, auth, supabase_migrations; 110 tablas con datos; `pg_restore --list` correcto) |
| Ensayo | Respaldo restaurado en una base local desechable. Las 3 migraciones aplicaron sin errores; 0 de 72 tablas previas cambiaron; 25 tablas nuevas, solo con el catálogo de pruebas (40) y el ajuste. Ninguna venta anterior recibió costo congelado. Ninguna función nueva para `anon`; todas las tablas con RLS. Copia borrada después. |
| Aplicación | 3 migraciones en orden por el pooler IPv4, cada una en su transacción, registradas en `supabase_migrations.schema_migrations`: 86 en total, última `20261211010000` |
| Verificación | 44 unidades y 48 ventas (sin cambios); costos congelados de ventas previas = 0; importación desactivada; taller activo; 0 funciones nuevas para `anon`; 0 tablas sin RLS |
| Código | `main` → `585b33f`; Vercel Production **Ready** en `https://sistetecni.com` |
| Humo | /, /catalog, /admin/login, /admin/taller, /admin/fase2, /admin/rentabilidad → 200; API de fotos sin sesión → 403 |

Pruebas físicas F2‑H1 a H6: pendientes. El propietario decidió desplegar antes de hacerlas; se harán sobre producción.

### 7.1 Unificación del Taller (2026-12-26)

- Commit `91ae658` en `main`, publicado por Vercel. Sin migraciones ni cambios de datos.
- La FASE 2 queda dentro de Taller → paso 2 · Diagnóstico. El menú tiene una sola entrada, «Taller», y las direcciones `/admin/fase2` y `/admin/fase2/plan/[id]` redirigen (307) a `/admin/taller?paso=2` y `/admin/taller/plan/[id]`.
- Pruebas: E2E completo con 41 aprobadas, 1 falla de Asistencia y 2 sin correr por depender de ella; Asistencia repetida sola, 4/4. tsc y lint sin errores.
- Humo en producción: /, /catalog, /admin/login, /admin/taller, /admin/taller?paso=2 y /admin/rentabilidad → 200; /admin/fase2 → redirección al Taller.

### 7.2 Resumen técnico en el panel de diagnóstico (2026-12-26)

- Migración `20261226010000_fase2_resumen_equipos.sql`: solo reemplaza `erp_fase2_dashboard`, que ahora agrega `profile` a cada equipo pendiente. No cambia tablas ni datos.
- Respaldo previo: `~/respaldos-fase2/prod-antes-resumen-20261226-163212.dump`. Se verificó que lista su contenido sin error.
- Ensayo en una copia restaurada: la migración se aplicó y la función devolvió el resumen real; `anon` no puede ejecutarla.
- Producción:
  - migración aplicada y registrada: 87 en total, la última es 20261226010000;
  - 52 equipos y 48 ventas, sin cambios;
  - código `5f3b6fe` publicado por Vercel;
  - humo: /, /catalog, /admin/login, /admin/taller, /admin/taller?paso=2 y /admin/rentabilidad → 200.
- Pruebas: SQL 95/95 y E2E de Taller y Fase 2 18/18.

### 7.3 Variante de la ficha técnica y retiro de referencias (2026-12-28)

- Migración `20261228010000_fase2_ficha_variante_referencias.sql`:
  - columna `unit_hardware_profiles.variant`, recuperada de `model_key` en las fichas existentes; antes la variante se perdía al recargar y un nuevo guardado la borraba;
  - la clave del modelo se calcula con la marca y el modelo vigentes de la recepción más la variante guardada;
  - `hardware_model_references` gana `retired_at`, `retired_by` y `retire_reason`. Las retiradas no se sugieren y volver a compartir las reactiva;
  - historial inmutable `hardware_model_reference_events`;
  - funciones `erp_hardware_references()` y `erp_hardware_reference_retire(jsonb,uuid)`, solo para el administrador (`users.manage`) y con motivo. No se borra nada.
- Pantalla: Taller → 2 · Diagnóstico → Ajustes → «Referencias de ficha técnica por modelo». También hay un botón «Retirar referencia» junto a la sugerencia en la ficha del equipo.
- Respaldo previo: `~/respaldos-fase2/prod-antes-referencias-20261228-184800.dump` (2031 líneas, lista sin error).
- Ensayo en una copia restaurada: aplicada sin errores; `anon` no ejecuta las funciones nuevas; RLS activo en la tabla nueva.
- Producción:
  - 88 migraciones registradas, la última es 20261228010000;
  - 54 equipos y 48 ventas, sin cambios;
  - código `887a0e7` publicado por Vercel;
  - humo: /, /catalog, /admin/login, /admin/taller, Ajustes y /admin/rentabilidad → 200.
- Pruebas: SQL 96/96, migraciones 39/39, E2E de Fase 2 4/4 y de Taller 15/15.

### 7.4 Taller en 5 pasos y configuración final en el producto (2026-12-29)

- **Etapa 1** (código `c81f73c`, sin migración): la configuración final (piezas definitivas, programas, controles y verificación final) pasa a su propio **paso 4**. Diseño y acabado es ahora el **paso 5**.
- **Etapa 2** (código `ef30ad9`), migración `20261229010000_taller_configuracion_final_producto.sql`:
  - tablas `product_target_configs`, `unit_target_overrides` e historial inmutable `target_config_events`, con RLS y sin acceso directo;
  - la configuración final se define en el producto comercial desde la recepción y se puede personalizar por equipo (RAM, disco, batería; con motivo). La RAM virtual es solo un dato comercial;
  - cálculo automático de piezas que faltan (`erp_needs_for_target`), con el mismo cuerpo que los planes;
  - las baterías coinciden por modelo normalizado (`erp_model_norm`) usando «Para qué equipo» (`forModel`) del repuesto suelto;
  - «Registrar repuesto suelto» acepta una cantidad (1–20), y cada pieza recibe su propio código;
  - `erp_fase2_stage` y «Terminar configuración final» usan la configuración vigente: plan manual, si no la personalización del equipo y si no la del producto.
- Respaldo previo: `~/respaldos-fase2/prod-antes-configuracion-final-20261229-172020.dump`.
- Ensayo en una copia restaurada:
  - aplicada sin errores;
  - `anon` no ejecuta ninguna función nueva y las internas tampoco son de `authenticated`;
  - la etapa de los 54 equipos no cambia (53 pendientes de diagnóstico y 1 de verificación final).
- Producción:
  - 89 migraciones registradas, la última es 20261229010000;
  - 54 equipos y 48 ventas, sin cambios;
  - Vercel publicó `ef30ad9`;
  - humo: /, /catalog, /admin/login, /admin/taller (pasos 2, 4 y 5) y /admin/fase2 → 200.
- Pruebas:
  - SQL 104/104 y migraciones 41/41;
  - E2E 31/31: la prueba «QR impreso…» falló una vez por tiempo y pasó 2/2 al repetirla.

### 7.5 Piezas de cambio: batería, pantalla, teclado (2026-12-29, etapa 3)

- Migración `20261230010000_taller_piezas_de_cambio.sql`:
  - tabla `unit_swap_parts`, con RLS, sin acceso directo y con una sola pendiente por equipo y tipo;
  - `erp_swap_command` con tres acciones:
    - `swap_add`: el modelo, por defecto, es el de la recepción;
    - `swap_cancel`: con motivo;
    - `swap_install`: la pieza debe ser del mismo tipo, Funcional y del mismo modelo (o llevar motivo). El costo pasa al equipo una sola vez; no repite controles ni devuelve el equipo a técnico;
  - una prueba obligatoria con falla cubierta por una pieza de cambio pendiente no impide aprobar el diagnóstico (`erp_fase2_missing_required`);
  - las piezas de cambio no cuentan para la etapa (`erp_fase2_stage`) ni bloquean «Terminar configuración final». Se guardan en la constancia (`pendingSwaps`). La batería que pide el producto y falta queda como pieza de cambio al terminar;
  - aparecen en «Piezas que faltan», también en equipos ya terminados, y en las alertas de la ficha. Pantallas y teclados coinciden por «Para qué equipo».
- Respaldo previo: `~/respaldos-fase2/prod-antes-piezas-cambio-20261229-184409.dump`.
- Ensayo en una copia restaurada:
  - aplicada sin errores;
  - la etapa de los 47 computadores no cambia;
  - `anon` no ejecuta nada nuevo;
  - las funciones internas no son de `authenticated`;
  - RLS activo.
- Producción:
  - 90 migraciones registradas, la última es 20261230010000;
  - 54 unidades y 48 ventas, sin cambios;
  - Vercel publicó `b142538`;
  - humo: /, /catalog, /admin/login, /admin/taller (pasos 2 a 5) y /admin/fase2 → 200.
- Pruebas:
  - SQL 111/111 y migraciones 43/43;
  - E2E 31/32: la prueba integral de FASE 1 falló una vez por un elemento encima y pasó 2/2 al repetirla.
  - La base local `erp_browser` había crecido a 3374 unidades por las corridas del día y hacía lentas las pruebas; se recreó.

### 7.6 «Para qué equipo» solo en piezas de un modelo (2026-12-29)

- Solo cambia la pantalla, sin migración. En «Registrar repuesto suelto», el campo «Para qué equipo» aparece solo para batería, pantalla y teclado.
- La RAM y los discos no van atados a un equipo: se cuentan por sus características y sirven a cualquier equipo compatible. Así ya funcionaba el cálculo.
- Vercel publicó `191a3da`. Humo: /, /catalog, /admin/login y /admin/taller (pasos 2 y 4) → 200.
- Pruebas: E2E de Taller y FASE 1 18/18. Hay una nueva comprobación: con RAM o disco el campo no aparece.

### 7.7 Un solo camino para las piezas de cambio, bloqueo de venta, compras desde faltantes y configuración en Productos (2026-12-29)

- Migración `20261231010000_taller_piezas_unificadas_venta.sql`:
  - **Un solo camino.** Al marcar «cambiar» una batería, pantalla o teclado en «Verificar las piezas de la recepción» se crea la pieza de cambio (disparador `erp_part_review_sync_swap`).
    - Resolverla en Reparación («cambiada») la deja instalada. «Ya no se cambia» deja la revisión confirmada.
    - Al instalarla desde «Piezas de cambio», la revisión queda «cambiada» y la pieza vieja registrada sale del equipo hacia la ubicación indicada, como defectuosa y con su costo revertido si lo tenía.
  - **Bloqueo de venta.** `erp_workshop_pending_parts` también cuenta las piezas de cambio pendientes, una sola vez si vienen de la revisión. El equipo no se puede dejar disponible, reservar ni vender. El paso 4 sigue sin bloquearse.
  - **Compras.** `erp_auto_needs` devuelve las solicitudes de compra sin plan.
- Pantallas:
  - botón «Crear solicitud de compra con lo que falta comprar» y su lista en «Piezas que faltan» (componente compartido con el plan);
  - configuración final editable en Productos → Editar;
  - al instalar una pieza de cambio se pide la ubicación de la pieza vieja.
- Respaldo previo: `~/respaldos-fase2/prod-antes-piezas-unificadas-20261229-194529.dump`.
- Ensayo en una copia restaurada:
  - aplicada sin errores;
  - no había revisiones «cambiar» que convertir ni equipos disponibles que quedaran bloqueados;
  - `anon` no ejecuta nada nuevo.
- Producción:
  - 91 migraciones registradas, la última es 20261231010000;
  - 54 unidades y 48 ventas, sin cambios; etapas sin cambios (46 pendientes de diagnóstico y 1 de verificación final);
  - Vercel publicó `d64cfc2`;
  - humo: /, /catalog, /admin/login, /admin/productos, /admin/taller (pasos 2 a 5 y Planificación) y /admin/fase2 → 200.
- Pruebas: SQL 117/117, migraciones 45/45 y E2E 33/33.

### 7.8 Correcciones de la recepción: tipo de equipo, estados, marcas y modelos, hoja de vida (2026-12-30)
- Migraciones:
  - `20270101010000_recepcion_tipo_equipo_hoja_vida`: tipo de equipo (portátil/torre) en la recepción y en la corrección; estado físico Nuevo/Bueno/Regular/Malo; `erp_unit_lifecycle` (hoja de vida; el costo solo con permiso de rentabilidad).
  - `20270101020000_catalogo_marcas_modelos`: tablas `equipment_brands`, `equipment_models` y `equipment_catalog_events` (inmutable); `erp_equipment_catalog` y `erp_equipment_catalog_command` (solo el administrador agrega, corrige o quita del menú); `erp_known_models` incluye los modelos de la lista.
- Pantallas:
  - recepción con menús de marca y modelo, autorrelleno de tipo y pantalla, tipo de equipo, batería Sí/No y disco soldado/integrado solo con capacidad (32 y 64 GB);
  - el producto creado en la recepción pide la RAM (física y virtual) y el disco de venta;
  - «Ver hoja de vida» en Inventario y en la ficha del Taller; «Marcas y modelos» en Taller → Diagnóstico → Ajustes.
- Respaldo previo: `~/respaldos-fase2/antes-recepcion-correcciones-20261230.dump`.
- Ensayo en una copia restaurada: aplicada sin errores; 21 marcas genéricas y 3 modelos tomados de las recepciones; la hoja de vida responde con quien recibió y 10 eventos en la unidad probada.
- Producción:
  - 93 migraciones registradas, la última es 20270101020000; 21 marcas;
  - Vercel publicó `39b0400`;
  - humo: /, /catalog, /admin/login, /admin/taller (y Ajustes), /admin/inventario y /admin/productos → 200.
- Pruebas: SQL 127/127, migraciones 49/49 y E2E 35/35.

### 7.9 Capacidad obligatoria en RAM y disco soldados/integrados; corrección de STU-000103 (2026-12-31)
- Caso: en STU-000103 el «4» de la RAM soldada quedó en «Observación»; la RAM del equipo quedó sin identificar y el paso 2 pedía instalar RAM.
- Corrección de datos (autorizada por el dueño): `correct_unit` con motivo, a nombre del administrador; STUM-0051 queda con 4 GB y STU-000103 con `ramGb` 4. `erp_unit_target` ya no pide piezas. Un intento previo de cambio directo lo bloqueó `workshop_use_command` y se deshizo.
- Migración `20270102010000_recepcion_capacidad_soldada`: `receive` rechaza RAM o disco soldado/integrado sin capacidad (`workshop_fixed_capacity_required`). La misma regla está en la pantalla y en zod.
- Respaldo previo: `~/respaldos-fase2/antes-capacidad-soldada-20261231.dump`. Ensayo en una copia restaurada: sin errores; `anon` sigue sin ejecutar el comando.
- Producción: 94 migraciones registradas; Vercel publicó `e55aa3f`; humo: /, /catalog, /admin/login, /admin/taller, /admin/inventario y /admin/productos → 200.
- Pruebas: SQL 128/128, migraciones 51/51 y E2E 35/35.
