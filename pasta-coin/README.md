# Pasta Coin — app real

Servidor Node.js sin dependencias (Node 18+). Cada cliente tiene cuenta con teléfono + clave; los datos
viven en el servidor, así que se ven igual desde cualquier celular.

## Probar en tu computadora
    ADMIN_PASSWORD=unaClaveLarga node server.js     # abre http://localhost:3000
Si no definís ADMIN_PASSWORD, se genera una y se imprime en la consola la primera vez.

## Publicarla (para que los clientes entren desde su teléfono)
Necesita un hosting con Node y **disco persistente** (si no, se pierden las cuentas en cada reinicio).
Opciones simples: Render, Railway o Fly.io (con "volume"), o un VPS barato.
Variables de entorno:
- `ADMIN_PASSWORD`  clave inicial del administrador (mín. 8 caracteres; luego se cambia en el panel)
- `DATA_DIR`        carpeta del disco persistente donde se guarda data.json (ej. `/var/data`)
- `PORT`            lo define el hosting
Comando de inicio: `node server.js`. Usá HTTPS (los hostings lo dan solo).
Hacé copia de seguridad de `DATA_DIR/data.json` periódicamente.

## Instalar en el teléfono
Abrir la dirección en Chrome/Safari → menú → "Agregar a pantalla de inicio".

## Cambiar premios, productos y reglas
Editá `catalog.json` (se aplica sin reiniciar): puntos por compra, vigencia, recompensas y productos.

## Uso diario
- Cliente: se registra con nombre, teléfono y clave. Si olvida la clave, el local se la restablece en el panel.
- Local: "Acceso del local" (pie de página) → registrar compras, validar cupones, restablecer claves.
