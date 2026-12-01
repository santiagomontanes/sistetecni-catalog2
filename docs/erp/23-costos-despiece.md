# 23 · Costos de despiece — compatibilidad y diseño

Fecha: 2026-12-01. Escrito **antes** de cambiar la lógica, como se pidió.

## 1. Lo que ya existe (no se cambia)

| Regla vigente | Dónde |
|---|---|
| `product_units.acquisition_cost_cop` es el **costo de adquisición congelado**; los costos posteriores se agregan, nunca reescriben el de compra. | Fase 1H (`20260829023000`), doc 08 |
| La rentabilidad se calcula con ese costo + asientos de `cost_entries` (inmutables, se corrigen con reversos). | Fase 1H |
| Una pieza que llega dentro de un equipo nace con costo incremental 0 y `costIncludedInParent`: su valor está en el equipo. | Taller (`taller.md`, «límites de valoración») |
| Instalar una pieza con costo > 0 crea un asiento `spare_part` en el equipo destino; con costo 0 no crea nada. | `component_move` |

## 2. Contradicciones encontradas

1. **Doc 18 §5 vs. tu regla nueva.** El doc 18 proponía registrar el despiece con asientos `reversal` (equipo origen) y `parts_transfer` (pieza) en `cost_entries`. Tu instrucción actual es **no generar asientos contables sin una política contable definida**. → No se agregan categorías ni asientos.
2. **«Costo pendiente» de la pieza vs. el 0 actual.** Hoy la pieza recuperada tiene `acquisition_cost_cop = 0` («incluido en el equipo»). Si se cambiara a nulo, la rentabilidad y el panel la contarían como costo de compra faltante, que no lo es: nunca se compró sola. → `acquisition_cost_cop` de la pieza **no se toca**; el «pendiente de asignación» vive en una capa aparte.
3. **Cambiar el costo del equipo después de repartir.** Si el administrador corrige el costo de adquisición del equipo por debajo de lo ya transferido, el residual sería negativo. → Se bloquea en la base.

## 3. Diseño aplicado (capa de valoración, sin contabilidad)

- **Costo histórico:** `acquisition_cost_cop`, igual que hoy, sin cambios.
- **Costo asignado / residual:** columna nueva `product_units.allocated_cost_cop`:
  - en una **pieza recuperada**: el valor transferido; **nulo = pendiente de asignación** (lo normal al retirarla; quien recibe no tiene que definirlo);
  - en el **equipo origen**: el residual (histórico − transferido); nulo mientras no se haya transferido nada.
- **Libro de transferencias** `unit_cost_allocations` (solo se agregan filas): origen, pieza, monto, motivo, usuario, fecha, estación/sesión, residual antes/después y asignado antes/después. Una corrección es un **reverso** (fila nueva que anula la anterior) seguida, si hace falta, de una nueva transferencia.
- **Reglas en la base (no solo en la pantalla):**
  - solo el administrador; motivo obligatorio; idempotente por clave;
  - la pieza debe haber salido de ese equipo (estaba instalada, se retiró en la recepción o se retiró después);
  - una pieza tiene como máximo una transferencia vigente: el mismo valor no se transfiere dos veces;
  - la suma vigente nunca supera el costo histórico del equipo (ejemplo: 200.000 → RAM 35.000 + SSD 40.000 + batería 25.000 → residual 100.000, suma 200.000);
  - el equipo necesita costo conocido; piezas con costo de compra propio, vendidas o retiradas no participan;
  - corregir el costo de compra del equipo por debajo de lo transferido se rechaza.
- **Rentabilidad:** no cambia. Hasta que definas la política contable, los reportes siguen usando el costo histórico completo del equipo, y la pieza instalada en otro equipo no le suma costo (igual que hoy: no se duplica). La capa de valoración permite convertir después cada transferencia en asientos cuando exista la política, sin rehacer datos.

## 4. Decisión que sigue pendiente (tuya)

Cuándo y cómo las transferencias pasan a la contabilidad y a la rentabilidad, por ejemplo: al vender el equipo residual, ¿su costo es el residual o el histórico? ¿Y la pieza instalada en otro equipo suma su costo asignado? Hasta decidirlo, nada de esto mueve dinero en los reportes.
