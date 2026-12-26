# 27 · Contrato futuro: software de diagnóstico de SISTETECNI → ERP

Estado: **preparado y probado solo con archivos de ejemplo; desactivado** (`erp_fase2_settings.import_enabled=false`). Decisión del propietario (2026-12-02): no se habilita el botón de importación hasta que exista el software real. El diagnóstico manual funciona con independencia de esta integración. No existe todavía el software, ni ejecutables, scripts de detección o pruebas automáticas.

## 1. Un solo modelo técnico

Los resultados manuales, importados y (en el futuro) automatizados viven en la misma tabla `workshop_test_results`. La columna `source` vale `manual`, `imported` o `automated`. Cada resultado conserva además `software_version`, `import_id` y `reviewed_by`. No hay un segundo historial técnico. El ERP toma como vigente el **último** resultado por prueba dentro del diagnóstico.

## 2. Formato `sistetecni.diagnostic/1` (JSON)

```json
{
  "schema": "sistetecni.diagnostic/1",
  "unit": { "code": "STU-000123", "serial": "PF1ABCDE" },
  "software": { "name": "SISTETECNI Diag", "version": "1.0.0" },
  "executedAt": "2026-12-02T10:00:00-05:00",
  "results": [
    { "test": "ram_detect", "result": "passed", "value": 8, "unit": "GB", "method": "SMBIOS", "note": "2 módulos" },
    { "test": "storage_function", "result": "failed", "value": 61, "unit": "%", "note": "Salud SMART baja" }
  ]
}
```

- `test`: un código del catálogo `workshop_test_definitions` (ver Ajustes → Catálogo de pruebas).
- `result`: `passed` | `failed` | `pending` | `not_applicable` | `unable`.
- Campos opcionales: `value` (número), `unit`, `method`, `note`.
- Versionado: un cambio incompatible exige `sistetecni.diagnostic/2`. El ERP rechaza esquemas que no conoce.

## 3. Flujo (ya implementado en `erp_plan_command`)

1. **`import_preview`** `{ unitId, report }`. El ERP:
   - valida la estructura;
   - calcula la huella SHA‑256 y rechaza duplicados (`fase2_import_duplicate`);
   - guarda el informe original **sin tocar el diagnóstico**;
   - devuelve las discrepancias: `unit_mismatch`, `serial_mismatch`, `unknown_test`, `invalid_result`.
2. Una persona revisa la vista previa.
3. **`import_decide`** `{ importId, decision: "apply" | "reject", reason? }`.
   - `apply` exige un diagnóstico abierto del mismo equipo.
   - Inserta solo las pruebas conocidas, con `source='imported'`, la versión del software y quién revisó.
   - Un informe de **otro equipo** (o con resultados inválidos) solo lo aplica el administrador, con motivo.
   - **Nunca aprueba el diagnóstico**: la aprobación sigue exigiendo las reglas normales (encendido, obligatorias, averías y herramientas).
4. El informe original queda en `workshop_diagnostic_imports.report`, junto con su estado y quién decidió.

## 4. Cómo conectará el software real

- Opción recomendada: el programa genera el JSON y el técnico lo sube desde la ficha del equipo. Falta construir el botón «Subir informe», que llama a `import_preview` y `import_decide`.
- Opción posterior: un servicio con token propio, que se autentica como un usuario técnico y llama a las mismas funciones. **No** debe usar la clave de servicio de Supabase.
- Para activar: Taller → 2 · Diagnóstico → Ajustes → «Importación de informes» → Activar. Solo el administrador.

## 5. Pruebas existentes

`tests/sql/fase2-planificacion.test.mjs` («24 · contrato de importación») comprueba:
- desactivado por defecto;
- vista previa con discrepancias;
- informe de otro equipo rechazado;
- archivo duplicado rechazado;
- aplicación con `source='imported'` y versión del software;
- el diagnóstico sigue abierto (no se aprueba automáticamente).
