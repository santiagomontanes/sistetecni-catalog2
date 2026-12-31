# Guía rápida · Taller: diagnóstico y configuración final para empleados

El Taller tiene 5 pasos: **1 · Recepción**, **2 · Diagnóstico**, **3 · Reparación** (solo si hace falta), **4 · Configuración final** y **5 · Diseño y acabado**.
- Si el diagnóstico pasa, el equipo va directo del paso 2 al 4.
- Si necesita arreglo, va al paso 3.
- Si solo falta un repuesto de quitar y poner (batería, pantalla, teclado), puede seguir configurando en el paso 4 mientras llega.

## 00. Recepción: datos que cambiaron (2026-12-30)
- **RAM o disco soldado / integrado (2026-12-31):** la capacidad se elige en «Capacidad GB» / «Capacidad disco» y es obligatoria. Lo escrito en «Observación» no cuenta como capacidad. Si un equipo ya quedó mal, el administrador lo corrige en «Corregir datos de la recepción» → casilla «Capacidad GB» de la pieza, con motivo.
- **Tipo de equipo:** Portátil o Torre / escritorio (obligatorio). En una torre no se piden pantalla, pulgadas ni batería.
- **Marca y modelo:** se eligen del menú. Si no están, elija «Otra/Otro» y escríbalos.
  - Solo el administrador ve la casilla **«Añadir a la lista»**.
  - Lo que se escriba fuera de la lista le aparece al administrador en Taller → Diagnóstico → Ajustes → «Marcas y modelos», para agregarlo o corregirlo.
- **Modelo ya registrado:** al elegirlo aparece **«¿Rellenar esos datos?»**.
  - Rellena el tipo de equipo y la pantalla.
  - El procesador, la RAM, el disco y el estado de esa máquina se llenan siempre a mano.
- **Estado físico:** Nuevo, Bueno, Regular o Malo (obligatorio).
- **Batería:** Sí o No (obligatorio en portátiles).
- **Disco soldado o integrado:** es una sola opción. Queda como SSD y solo pide la capacidad (incluye 32 y 64 GB).
- **Producto nuevo:** al crearlo se escriben la **RAM con la que se ofrece** (física + virtual) y el **disco con el que se vende**. Con eso queda su configuración final.
- **Hoja de vida:** en la ficha del equipo («Hoja de vida») y en Inventario («Ver hoja de vida») está quién lo recibió, cuándo, desde qué estación y todo lo que le ha pasado.

## 0. Configuración final (desde la recepción)
- Al asociar o crear el **producto comercial** en la recepción, llene **«Configuración final con la que se vende este producto»**:
  - RAM física;
  - RAM virtual (solo comercial: se configura en Windows y no cuenta para compras);
  - disco y su conexión;
  - si debe tener batería.
- Esta configuración también se puede ver y cambiar en **Productos → Editar** el producto.
- Con eso, el sistema calcula solo qué piezas le faltan a cada equipo de ese producto. Lo muestra en la ficha del equipo («Configuración final de este equipo») y en **Taller → 2 · Diagnóstico → Planificación y compras** («Piezas que faltan»), con lo que hay libre en bodega y lo que falta comprar. Ahí mismo está el botón **«Crear solicitud de compra con lo que falta comprar»**: crea la solicitud en borrador, se envía a aprobación, el administrador la aprueba y, cuando llegan las piezas, se registran en «Registrar repuesto suelto» y se vinculan con «vincular recibida».
- **Pedido del cliente:** en la ficha del equipo, «Personalizar para este equipo», escriba lo que pide y el motivo. Solo se cambia RAM, disco y batería; el procesador y la gráfica de un portátil no.
- Las fotos del producto no se suben en la recepción: van en el paso 5 o en Productos.
- **Repuestos que llegan:** Taller → «Registrar repuesto suelto». Elija el tipo, ponga la **cantidad**, el costo de cada una y márquelas **Funcional** si ya se probaron. Cada una queda con su propio código (STUM-…, STUD-…, STUB-…). Solo las piezas «Funcional» cuentan como disponibles en «Piezas que faltan».
  - **RAM y discos** (por ejemplo, un lote de 10 DDR3L de 8 GB): no van atados a ningún equipo. Se cuentan por sus características y se instalan en el que las necesite.
  - **Batería, pantalla y teclado** son de un modelo. Para ellos aparece **«Para qué equipo»**: escriba la marca y el modelo (escójalo de la lista para que coincida).

**Antes de empezar:** vincule el celular con el computador de su estación (Taller → «Celular y estación»). Así cada acción queda con su estación.

## 1. Tomar un equipo
1. Entre a **Taller** y elija el paso **2 · Diagnóstico**. Sin ningún equipo abierto verá el Panel con los equipos pendientes y dónde están.
2. Escanee el QR del equipo (celular, lector USB o escribiendo el número). Se abre su ficha con todo lo de la recepción. Para volver al panel, pulse **Cerrar ficha**.
3. Si arriba aparece una **alerta roja**, el equipo tiene averías activas: léalas primero.
4. En la ficha, con el paso **2 · Diagnóstico**, pulse **Iniciar diagnóstico**. Si otro compañero lo tiene abierto, no lo tome sin hablar con él; si hace falta, use «Tomar diagnóstico» con el motivo.

## 1b. Ficha técnica (opcional, pero ayuda mucho)
- En «Ficha técnica: ranuras de RAM y conexiones», anote lo que **vea**: cuántas ranuras de RAM extraíbles hay, si la RAM es soldada, y qué conexiones de disco tiene (SATA 2,5", M.2 solo SATA, M.2 NVMe…).
- Lo que no sepa, déjelo vacío. **No adivine**: que haya M.2 no significa que admita NVMe.
- Si aparece «Usar como sugerencia» (otro equipo igual ya se verificó), úsela, **compruebe en el equipo** y solo entonces marque «Verificado».
- Si verificó todo, «Guardar y compartir como referencia del modelo» ayuda a los compañeros con equipos iguales.

## 2. Herramientas de prueba
- Para ponerle al equipo una RAM o un SSD de pruebas: en «Herramientas de prueba y piezas propias», elija la herramienta y pulse **Instalar herramienta**.
- Para sacar el disco propio y probar con uno de pruebas: use **Retirar temporalmente** e indique **dónde queda guardado** el disco. No se borra ni se formatea nada.
- **Al terminar:** devuelva cada herramienta (o márquela defectuosa) y **reinstale** las piezas propias. El sistema no deja cerrar si queda algo puesto.
- La RAM soldada no se retira.

## 3. Pruebas
1. Marque primero si **enciende**.
2. Toque el resultado de cada prueba: **Aprobada**, **Falla**, **No se pudo comprobar** o **Pendiente**. Se guarda solo.
3. **No aplica** es para lo que el equipo no trae de fábrica (por ejemplo, sin lector de tarjetas) y pide una justificación corta. Si falta algo que **debería** estar (batería, teclado), no marque «No aplica»: márquelo como pieza de cambio (ver 4b) o repórtelo como avería.
4. Si quiere anotar un valor (GB detectados, temperatura, % de salud), abra «Valor medido, método u observación».
5. Las fotos son opcionales: dentro de cada prueba, avería, correctivo o verificación hay un botón «Foto (opcional)». Nunca bloquean nada.

## 4. Averías
Toda falla se reporta por separado; no hace falta saber la causa.
- **Sé solucionarla:** registre la causa, qué hizo, los minutos y el gasto (si hubo). Luego **repita la prueba** y pulse **Verificada: funciona**. Si sigue fallando, pulse **Sigue fallando**.
- Si necesitó un repuesto del inventario, instálelo en la pestaña **Reparación** (escaneando la pieza): así se descuenta y su costo pasa al equipo una sola vez.
- **No puedo solucionarla:** use «dejar para el encargado», escriba el motivo y lo que comprobó, y lleve el equipo a la ubicación de **Bodega** o de correctivos (Traslado). Luego siga con otro equipo.

## 4b. Piezas de cambio (batería, pantalla, teclado)
Si la pieza solo hay que **quitarla y poner otra**, no la reporte como avería bloqueante:
1. Marque la prueba con **Falla**. Al lado aparece **«Es solo cambiar la … : marcarla»**: púlselo. También puede usar el cuadro **«Piezas de cambio»** (elija la pieza; «Para qué equipo» vacío = este equipo).
2. Así el diagnóstico **se puede aprobar** aunque esa prueba tenga falla, y la configuración final (paso 4) **se puede terminar** mientras llega la pieza.
3. La pieza aparece en **Planificación y compras → Piezas que faltan** y como aviso amarillo en la ficha.
4. Cuando llegue, regístrela en «Registrar repuesto suelto» (con «Para qué equipo» y **Funcional**). Luego, en la ficha del equipo (paso 2, 3, 4 o 5), escanee su código en «Piezas de cambio» y pulse **Instalar pieza**. Su costo pasa al equipo en ese momento, una sola vez, y el equipo **no** vuelve a técnico.
5. Si la pieza es de otro modelo pero sabe que es compatible, escriba el motivo. Si al final no hace falta cambiarla, use «Ya no se cambia» con el motivo.
- Si el producto pide batería y el equipo no la tiene, al terminar el paso 4 queda sola como pieza de cambio pendiente.
- Si marca «cambiar» una batería, pantalla o teclado en **«Verificar las piezas de la recepción»**, también queda como pieza de cambio: es el mismo pendiente. Se puede resolver en **Reparación** o en **«Piezas de cambio»**, y queda resuelto en los dos lados. Al instalar desde «Piezas de cambio», la pieza vieja sale del equipo: indique dónde queda guardada.
- **Mientras haya una pieza de cambio pendiente, el equipo no se puede dejar disponible, reservar ni vender.** Instálela o, si al final no se cambia, use «Ya no se cambia» con el motivo.

## 5. Cerrar el diagnóstico
- **Aprobar diagnóstico**: el equipo debe encender, tener las pruebas obligatorias aprobadas, ninguna avería bloqueante y nada de pruebas puesto.
  Al aprobar, la ficha le indica el siguiente paso:
  - sin averías pendientes → **paso 4**;
  - con averías → **paso 3**.
- **Dejar pendiente de correctivo**: cuando no se pudo arreglar.

## 6. Paso 4 · Configuración final
Aquí ya **no se usan piezas de prueba**: se prueba el equipo tal como se va a vender.
1. En «Componentes instalados y repuestos», instale o retire las piezas definitivas (RAM, discos), escaneando la pieza reservada.
2. Anote el sistema y los programas instalados, y llene los controles finales.
3. Pulse **Iniciar verificación final**: un diagnóstico corto que prueba encendido, arranque, RAM, disco y estabilidad. Al terminar, pulse **Aprobar verificación final**.
4. Pulse **Terminar configuración final** y elija la ubicación de destino («Listos para alistamiento»). Se puede terminar con la configuración del producto, la personalizada del equipo o la de un plan: el equipo debe tener ya instalado lo que esa configuración pide (RAM y disco). Las piezas de cambio pendientes no lo impiden.

Esto **no** publica el equipo ni lo deja a la venta. Después sigue el **paso 5 · Diseño y acabado** (skin, limpieza y fotos si el producto no tiene).
