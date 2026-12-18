# whatsapp-claude

Servicio Node.js que vincula **Claude** con tu **cuenta personal de WhatsApp**.

Se conecta como un *dispositivo vinculado* (igual que WhatsApp Web) usando
[Baileys](https://github.com/WhiskeySockets/Baileys), guarda chats, contactos y
mensajes en una base SQLite local, y los expone a Claude como **servidor MCP**
(Model Context Protocol) por HTTP. Así Claude Code o Claude Desktop pueden leer,
buscar y enviar mensajes de tu WhatsApp.

```
 Teléfono (WhatsApp) ──vinculado──▶ whatsapp-claude (systemd, Fedora)
                                       │  SQLite: /var/lib/whatsapp-claude
                                       ▼
                         http://127.0.0.1:3100/mcp  (Bearer token)
                                       ▲
                      Claude Code  /  Claude Desktop (vía mcp-remote)
```

> ⚠️ **Aviso importante.** WhatsApp no ofrece una API oficial para cuentas
> personales; este proyecto usa el protocolo de WhatsApp Web, lo que va contra
> los Términos de Servicio de WhatsApp y **puede provocar la suspensión del
> número**. Úsalo con moderación (sin envíos masivos ni automatizados a
> desconocidos), bajo tu propia responsabilidad. Los mensajes que Claude lee
> pasan por el modelo: no lo conectes a chats con información que no quieras
> compartir.

## Herramientas MCP

| Herramienta | Qué hace |
|---|---|
| `whatsapp_status` | Estado de la vinculación y tamaño del almacén local |
| `list_chats` | Chats recientes (personas y grupos), filtro por nombre, solo grupos o solo no leídos |
| `get_messages` | Mensajes de un chat (por número, JID o nombre), con paginación por fecha |
| `search_messages` | Búsqueda de texto en todos los mensajes o en un chat |
| `search_contacts` | Buscar contactos por nombre o número |
| `send_message` | Enviar un mensaje de texto (opcionalmente como respuesta a otro) |
| `mark_as_read` | Marcar un chat como leído |

`send_message` y `mark_as_read` se desactivan con `WA_READ_ONLY=true`, y los envíos
pueden limitarse a ciertos números con `WA_SEND_ALLOWLIST`.

---

## 1. Instalación en Fedora 44 (RPM)

### Opción A — RPM de la página de Releases

```bash
# Con GitHub CLI (funciona también si el repositorio es privado):
gh release download --repo juancarloslin/whatsapp-claude --pattern 'whatsapp-claude-*.noarch.rpm'
sudo dnf install ./whatsapp-claude-*.noarch.rpm
```

El RPM depende de `nodejs >= 22.13` (Fedora 44 lo trae en sus repositorios;
`dnf` lo instala automáticamente). Todas las dependencias de Node van incluidas
en el paquete; no hay módulos nativos, por eso es `noarch`.

### Opción B — Construir el RPM tú mismo

```bash
sudo dnf install -y git nodejs npm rpm-build
git clone https://github.com/juancarloslin/whatsapp-claude.git
cd whatsapp-claude
bash packaging/build-rpm.sh
sudo dnf install ./dist/whatsapp-claude-*.noarch.rpm
```

`build-rpm.sh` genera en `dist/` el RPM binario y el `.src.rpm`.

### Qué instala el paquete

| Ruta | Contenido |
|---|---|
| `/usr/bin/whatsapp-claude` | CLI de administración |
| `/usr/lib/whatsapp-claude/` | Aplicación y dependencias |
| `/usr/lib/systemd/system/whatsapp-claude.service` | Servicio systemd (endurecido) |
| `/etc/whatsapp-claude/config.env` | Configuración (`root:whatsapp-claude`, 0640) |
| `/var/lib/whatsapp-claude/` | Sesión de WhatsApp y base SQLite (0700) |

Se crea el usuario de sistema `whatsapp-claude` y, al instalar, se genera un
token aleatorio en `WA_MCP_TOKEN`.

## 2. Arrancar y vincular el teléfono

```bash
sudo systemctl enable --now whatsapp-claude
sudo whatsapp-claude qr
```

En el teléfono: **WhatsApp → Ajustes → Dispositivos vinculados → Vincular un
dispositivo** y escanea el QR de la terminal. El comando termina solo cuando
queda vinculado.

Alternativas:

- **Código en lugar de QR** (útil por SSH sin buena terminal):
  ```bash
  sudo whatsapp-claude pair 595981123456   # tu número con código de país
  ```
  En el teléfono elige *Vincular con el número de teléfono* e ingresa el código.
- **Página web**: `http://127.0.0.1:3100/link?token=TU_TOKEN` muestra el QR en el navegador.

Comprobar:

```bash
sudo whatsapp-claude status
journalctl -u whatsapp-claude -f
```

Tras vincular, WhatsApp envía el historial reciente; puede tardar unos minutos
en aparecer todo (`historySyncedAt` en `status`).

## 3. Conectar Claude

Imprime la configuración con tu token ya puesto:

```bash
sudo whatsapp-claude claude-config
```

### Claude Code

```bash
claude mcp add --transport http whatsapp http://127.0.0.1:3100/mcp \
  --header "Authorization: Bearer TU_TOKEN"
```

### Claude Desktop

En `claude_desktop_config.json` (Ajustes → Desarrollador → Editar configuración):

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:3100/mcp",
               "--header", "Authorization: Bearer TU_TOKEN"]
    }
  }
}
```

Reinicia Claude Desktop. Ejemplos de uso:

- «¿Qué mensajes sin leer tengo en WhatsApp?»
- «Resume el grupo *Sistemas* de las últimas 24 horas.»
- «Busca en WhatsApp quién me pasó la IP del servidor de backup.»
- «Responde a Ana que mañana a las 9 está bien.» (Claude debe confirmarte antes de enviar.)

### Claude en otra máquina

Por defecto el servicio escucha solo en `127.0.0.1`. Si Claude corre en otro
equipo:

1. Recomendado: túnel SSH desde ese equipo
   `ssh -N -L 3100:127.0.0.1:3100 usuario@servidor` y usa `http://127.0.0.1:3100/mcp`.
2. O bien pon `WA_HOST=0.0.0.0`, abre el puerto
   (`sudo firewall-cmd --add-port=3100/tcp --permanent && sudo firewall-cmd --reload`)
   y, idealmente, publícalo detrás de un proxy inverso con HTTPS (nginx/caddy).
   Con HTTP sin cifrar, añade `--allow-http` a los argumentos de `mcp-remote`.

## 4. Configuración

`/etc/whatsapp-claude/config.env` (reinicia el servicio después de editar):

| Variable | Por defecto | Descripción |
|---|---|---|
| `WA_HOST` | `127.0.0.1` | Dirección de escucha |
| `WA_PORT` | `3100` | Puerto HTTP |
| `WA_MCP_TOKEN` | (generado) | Token Bearer para `/mcp` y la API |
| `WA_READ_ONLY` | `false` | `true` = Claude solo lee |
| `WA_SEND_ALLOWLIST` | vacío | Números/JID permitidos para enviar, separados por comas |
| `WA_FULL_HISTORY` | `true` | Pedir historial completo al vincular |
| `WA_LOG_LEVEL` | `info` | `fatal`/`error`/`warn`/`info`/`debug` |
| `WA_MAX_RESULTS` | `200` | Tope de resultados por herramienta |

Rotar el token: edítalo en `config.env`, `sudo systemctl restart whatsapp-claude`
y actualiza la configuración de Claude.

## 5. Operación

```bash
sudo whatsapp-claude status     # estado
sudo whatsapp-claude logout     # desvincular y borrar datos locales
sudo systemctl restart whatsapp-claude
journalctl -u whatsapp-claude --since today
```

- Si cierras la sesión desde el teléfono, el servicio lo detecta, borra la sesión
  y queda esperando un QR nuevo (`sudo whatsapp-claude qr`).
- Copia de seguridad: `/var/lib/whatsapp-claude/` (contiene las claves de la
  sesión: trátalo como una contraseña).
- Actualizar: `sudo dnf upgrade ./whatsapp-claude-NUEVA.noarch.rpm` (conserva la
  sesión y `config.env`).
- Desinstalar: `sudo dnf remove whatsapp-claude` y, si quieres borrar todo,
  `sudo rm -rf /var/lib/whatsapp-claude /etc/whatsapp-claude`.

## API HTTP

Todas las rutas (salvo `/health`) exigen `Authorization: Bearer TOKEN` o `?token=`.

| Método y ruta | Descripción |
|---|---|
| `GET /health` | Vida del servicio (sin autenticación) |
| `POST /mcp` | Endpoint MCP (Streamable HTTP, sin estado) |
| `GET /api/status` | Estado detallado |
| `GET /api/qr[?format=svg]` | QR actual de vinculación |
| `POST /api/pair` `{"phone":"595…"}` | Código de vinculación de 8 caracteres |
| `POST /api/logout` | Desvincular |
| `GET /link` | Página con el QR |

## Desarrollo

```bash
npm install
npm test
WA_STATE_DIR=./data node bin/whatsapp-claude.js serve
# en otra terminal:
WA_STATE_DIR=./data WA_CONFIG=/dev/null node bin/whatsapp-claude.js qr
```

Estructura: `src/wa.js` (conexión Baileys y normalización de mensajes/LID),
`src/store.js` (SQLite con `node:sqlite`), `src/mcp.js` (herramientas MCP),
`src/server.js` (HTTP), `bin/whatsapp-claude.js` (CLI), `packaging/` (RPM y systemd).

El workflow `.github/workflows/rpm.yml` compila y prueba en un contenedor
`fedora:44` en cada push a `main` y publica el RPM como Release `v<versión>`.

## Licencia

MIT
