# Horio Social Publisher (GitHub Actions)

Publica automáticamente todos los días a las **8:00 AM** y **4:00 PM (16:00)** hora Argentina desde Google Drive (`Horio - Listo para Publicar HOY`) hacia:
- **Instagram (`@horioapp`)** con portada personalizada
- **Página de Facebook (`Horio App`)**
- **TikTok (`@horioapp`)** vía Buffer

## 1. Subir este proyecto a GitHub
1. Creá un repositorio **privado** nuevo en GitHub (ej. `horio-social-publisher`).
2. Subí esta carpeta al repositorio (`git init`, `git add .`, `git commit -m "init"`, `git push`).

## 2. Configurar Secrets en GitHub
En tu repositorio de GitHub → **Settings → Secrets and variables → Actions → New repository secret**, agregá estos 5 secrets:

- `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`: desde [Google Cloud Console](https://console.cloud.google.com) (habilitar **Google Drive API** y crear credenciales OAuth de tipo Web/Desktop).
- `GOOGLE_REFRESH_TOKEN`: generado con [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) usando tus credenciales y el scope `https://www.googleapis.com/auth/drive`.
- `META_ACCESS_TOKEN`: token de larga duración desde [Meta for Developers → Graph API Explorer](https://developers.facebook.com/tools/explorer/) con permisos `instagram_basic`, `instagram_content_publish`, `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`.
- `BUFFER_ACCESS_TOKEN`: token de acceso desde [Buffer Developers](https://buffer.com/developers/api).

### Acceso a Drive que no vence (recomendado)
Mientras la app de Google Cloud siga en modo **Prueba**, Google vence `GOOGLE_REFRESH_TOKEN` a los 7 días y el publicador deja de andar. Para que no venza:
1. Google Cloud (proyecto Horio Drive Sync) → **IAM y administración → Cuentas de servicio → Crear cuenta de servicio** (sin roles).
2. En la cuenta nueva → **Claves → Agregar clave → JSON**. Se descarga un archivo `.json`.
3. GitHub → secret nuevo `GOOGLE_SERVICE_ACCOUNT_JSON` con el contenido completo de ese archivo. Después borrá el archivo de la compu.
4. Drive → compartí la carpeta "Horio - Listo para Publicar HOY" y "_Archivo (para borrar)" como **Editor** con el mail de la cuenta de servicio (termina en `iam.gserviceaccount.com`).

Si `GOOGLE_SERVICE_ACCOUNT_JSON` existe, el publicador usa eso y no la clave de usuario. Como la cuenta de servicio no es dueña de los archivos, lo publicado se mueve a "_Archivo (para borrar)" (o queda renombrado `[PUBLICADO]`) en vez de ir a la papelera.

## 3. Probar manualmente
En GitHub → pestaña **Actions** → **Horio Social Publisher (8 AM & 4 PM ART)** → **Run workflow**.
