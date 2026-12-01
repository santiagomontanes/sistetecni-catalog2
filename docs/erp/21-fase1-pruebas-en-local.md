# 21 · FASE 1 — Pruebas que requieren el hardware del local

Estas pruebas **no se pudieron ejecutar** en el entorno de desarrollo (no hay cámara, celular físico ni impresora). Todo lo demás está automatizado (ver `22-fase1-matriz-cumplimiento.md`). Anote el resultado de cada una (✔/✘ y observaciones) y envíelo.

Preparación: STAGING con las migraciones y el código de la FASE 1; un computador de estación, un celular con la misma cuenta, la impresora del local y una hoja adhesiva.

## H1. Impresión en hoja adhesiva real
1. Taller → Preparar taller → Hoja combinada → «Hoja adhesiva». Elija la plantilla que más se parezca a su hoja, o mida con regla: márgenes, ancho/alto de la etiqueta y separación.
2. Marque «Dibujar bordes guía» y genere una hoja de **reimpresión** (no consume números) en papel común.
3. Imprima a **tamaño real / 100 %** (no «ajustar a la página»). Superponga el papel sobre la hoja adhesiva a contraluz.
   - ✔ si cada cuadro cae dentro de su etiqueta con menos de 1 mm de corrimiento.
   - Si se corre parejo, ajuste márgenes; si se corre más hacia abajo, ajuste separación vertical. La plantilla queda guardada en ese navegador.
4. Sin bordes guía, imprima una hoja mixta en la adhesiva: equipos, RAM, discos, baterías.
5. Hoja empezada: con una hoja a la que le faltan etiquetas, marque esas celdas como usadas y genere; ✔ si solo imprime en las libres.

## H2. Lectura de los QR impresos
1. Con la cámara del celular (Taller → «Escanear con cámara») lea: una etiqueta de equipo, una de RAM de 0,8 cm, una de pieza y una de ubicación.
2. Repita con el lector físico USB (si tienen): enfocar el campo «Código QR» y leer; ✔ si escribe el código y abre lo correcto.
3. Anote distancia y luz con que cada tamaño se lee bien. La RAM de 0,8 cm es la más exigente.

## H3. Vincular celular y estación
1. Computador: «Celular y estación» → «Generar código». Celular (misma cuenta): escribir el código → «Vincular este celular». ✔ ambos muestran «Conectado · sincronizado».
2. Con el celular escanee una etiqueta **libre** de equipo: ✔ el computador abre su recepción en menos de 3 s.
3. Escanee una etiqueta de **equipo ya registrado**: ✔ el computador abre su ficha.
4. Escanee una etiqueta libre de **pieza** (RAM): ✔ el computador abre «Pieza suelta».
5. Con una ficha abierta, escanee la etiqueta de una **ubicación**: ✔ el computador ofrece «Mover … De: … → A: …»; confirme y verifique la ficha.
6. Escanee rápido dos etiquetas seguidas (equipo y ubicación): ✔ el computador procesa las dos en orden.
7. Recargue la pestaña del computador: ✔ sigue vinculado. Apague el wifi del celular 30 s y vuelva: ✔ se recupera solo («Sin conexión · reintentando…» y luego «Conectado»).
8. Otra persona, con **otra** cuenta, intenta usar el mismo código: ✔ lo rechaza.
9. «Revocar vínculo» en el computador: ✔ el celular muestra «Vínculo terminado».

## H4. Fotos desde el celular
1. En una recepción en borrador, en el celular: «📷 Agregar fotografías (opcional)» → tomar foto. ✔ «Foto guardada».
2. Confirme la recepción en el computador. ✔ La foto aparece en la ficha de **ese** equipo.
3. Abra otra recepción, tome una foto y luego «Descartar borrador». ✔ La foto no aparece en ningún equipo.
4. Complete una recepción **sin** fotos. ✔ Se confirma sin avisos ni pendientes de fotos.

## H5. Recepción completa de un lote real (recomendado con 3 equipos distintos)
1. Lotes y remates: registre el lote; imprima sus etiquetas.
2. Pegue las etiquetas; para cada equipo marque «Ya pegué esta etiqueta en el equipo».
3. En uno, saque físicamente una RAM, pegue una etiqueta STUM y pulse «Ya la saqué: registrar ahora» antes de terminar.
4. Termine las recepciones. En Lotes: «Costos de los equipos» → asigne o calcule el reparto, revíselo y confirme.
5. Panel de recepción: ✔ cifras coinciden con lo hecho.

## H6. Pantallas
Recorra recepción, panel y lotes en el celular (vertical), una tableta y el computador de la estación: ✔ nada se corta ni obliga a desplazarse de lado. (Automatizado a 390, 820 y 1440 px; falta validar en los equipos reales.)
