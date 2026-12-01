# 24 · Arrancar el ERP de esta rama en el local para las pruebas físicas

Datos **sintéticos y locales** (no toca STAGING ni PRODUCCIÓN).

**Verificado en el desarrollo (2026-12-01):** con un certificado de prueba para la IP Wi‑Fi del computador (`https://192.168.2.17:3443`), la página carga por HTTPS, el navegador la trata como **contexto seguro**, el inicio de sesión pasa por el proxy, la cámara (simulada) se abre en el Taller con pantalla de celular y no hay desborde. Solo el puerto 3443 queda en la red; PostgreSQL, Auth, REST y Storage siguen en 127.0.0.1. Sin la CA instalada, el certificado se rechaza (como debe). Repetible con `ERP_PILOT_ORIGIN=https://IP:3443 npm run test:fase1:celular-red` mientras corre `pilot:start`. Falta lo que solo existe en el local: celular físico con la CA instalada, cámara real, lector USB e impresora.

## 1. Computador de la estación (una vez)
```bash
cd sistetecni-catalog2 && git checkout fix/entrada-unica-taller && npm ci
docker start sistetecni-operational-test            # PostgreSQL de pruebas (si no existe: npm run test:operational:db)
node scripts/operational/browser-services.mjs        # Auth, REST, Storage locales + migraciones pendientes
npm run pilot:seed                                   # cuentas piloto, ubicaciones y QR de ejemplo
```
Comprobar antes que no haya un servidor viejo: `ss -ltnp | grep -E ":3100|:3443|:55436"` (si aparece, detenerlo).

## 2. Solo el computador (sin celular)
```bash
node scripts/operational/build-local.mjs && node scripts/operational/browser-app.mjs start
```
Abrir `http://127.0.0.1:3100/admin/login`. En `localhost` la cámara del computador funciona sin HTTPS.

## 3. Computador + celular en la misma red (HTTPS obligatorio para la cámara)
El navegador del celular **solo permite la cámara en un contexto seguro**: `http://192.168.x.x` NO sirve. Se usa el proxy HTTPS ya incluido (`pilot:start`).

1. IP del computador: `ip -4 addr` (ej. `192.168.1.50`).
2. Certificado confiable con [mkcert](https://github.com/FiloSottile/mkcert):
   ```bash
   mkcert -install
   mkdir -p ~/certs-taller && cd ~/certs-taller && mkcert 192.168.1.50
   ```
3. Instalar la CA en el celular: copiar el archivo `rootCA.pem` (ruta: `mkcert -CAROOT`) al teléfono.
   - Android: Ajustes → Seguridad → Cifrado y credenciales → Instalar certificado → Certificado de CA.
   - iPhone: abrir el archivo → Ajustes → Perfil descargado → Instalar; luego Ajustes → General → Información → Confianza de certificados → activar.
4. Arrancar (terminal dedicada; detener antes el servidor del paso 2):
   ```bash
   export ERP_PILOT_ORIGIN=https://192.168.1.50:3443
   export ERP_PILOT_TLS_CERT=~/certs-taller/192.168.1.50.pem
   export ERP_PILOT_TLS_KEY=~/certs-taller/192.168.1.50-key.pem
   export NODE_EXTRA_CA_CERTS="$(mkcert -CAROOT)/rootCA.pem"
   npm run pilot:build && npm run pilot:start
   ```
5. Permitir el puerto 3443 solo en la red del local (ej. `sudo ufw allow from 192.168.1.0/24 to any port 3443`). No exponer 55432–55436.
6. Abrir `https://192.168.1.50:3443/admin/login` en **computador y celular** (misma cuenta). Debe verse el candado **sin advertencias**; con una excepción manual la cámara puede quedar bloqueada.

## 4. Cámara del celular
Taller → «Escanear con cámara» → permitir cámara cuando lo pida. Si no aparece el permiso: comprobar candado HTTPS válido y permisos del navegador para el sitio.

## 5. Lector USB de QR
Funciona como teclado: conectar, hacer clic en el campo «Código QR» y leer la etiqueta. Configurar el lector para que envíe **Enter** al final (sufijo CR, ver manual del lector): así se abre solo. Teclado del lector en distribución US/latino igual que el sistema para que el guion salga bien (`STU-000123`).

## 6. Impresora de etiquetas, a tamaño real
- Hoja carta adhesiva: Taller → Preparar taller → Hoja combinada → «Hoja adhesiva» → plantilla o medidas → Generar → **Descargar PDF** y abrirlo en Chrome/Edge o Acrobat.
- Diálogo de impresión: Papel **Carta**; Escala **Real / 100 %** («Tamaño real»), **desactivar «Ajustar a la página / al área imprimible»**; Márgenes **Ninguno**; en Preferencias del controlador también sin «Ajustar». Primero en papel común con «Dibujar bordes guía» y superponer a contraluz.
- Impresora de **rollo** (una etiqueta por vez): en «Hoja adhesiva» elegir Papel «Otro tamaño» = medida de la etiqueta, 1 fila × 1 columna, márgenes y separación 0; en la impresora, tamaño de papel igual a la etiqueta y escala 100 %.

## 7. Estado de impresión
Tras generar una hoja aparece «Estado: PDF generado». Al pulsar **Imprimir** pasa a «Enviado a imprimir». Cuando vea el papel: **Salió bien** o **Salió mal** (con motivo; se reimprime con los mismos códigos, sin gastar números). «Trabajos de impresión recientes» muestra quién imprimió qué.

## 8. Qué probar
Seguir `21-fase1-pruebas-en-local.md` (H1–H6). Anotar ✔/✘ y enviarlo.
