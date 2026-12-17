import { createSign } from "node:crypto";

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  createdTime?: string;
}

const PENDING_FOLDER_ID = process.env.PENDING_FOLDER_ID ?? "1eLWE5P_DujBPEU_Ql5rmkeE1RBRl1gQ8";
// Carpeta "_Archivo (para borrar)". Solo se usa si no se puede mandar a la papelera.
const PUBLISHED_FOLDER_ID = process.env.PUBLISHED_FOLDER_ID ?? "1o5VcnT4vi-ZliSt9AibpuD8wBB2rS4XM";
// "trash" (por defecto): lo publicado va a la papelera de Drive (se recupera hasta 30 dias).
// "archive": se mueve a la carpeta de archivo.
const CLEANUP_MODE = (process.env.CLEANUP_MODE ?? "trash").trim().toLowerCase();
const INSTAGRAM_PAGE_ID = process.env.INSTAGRAM_PAGE_ID ?? "17841442370988386";
const FACEBOOK_PAGE_ID = process.env.FACEBOOK_PAGE_ID ?? "1557016144156183";
const BUFFER_TIKTOK_PROFILE_ID = process.env.BUFFER_TIKTOK_PROFILE_ID?.trim();
const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

// Lineas que son notas para Gabriel (encabezados, instrucciones), nunca texto para el publico.
const INTERNAL_HEADER =
  /^(?:copy|caption|descripci[oó]n|texto|hashtags?|pieza|formato|cuenta|reel|gui[oó]n|notas?)(?:\s+(?:para|de|del|en|listos?|s\d+)\b.*|\s*[:(—–-].*|\s*\(\d+\)\s*|\s*)$/i;
const INTERNAL_PHRASE =
  /copiar\s+y\s+pegar|listos?\s+para\s+(?:copiar|pegar)|notas?\s+internas?|primer\s+comentario\s+fijado/i;

function isInternalLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (/^[=\-_*|.·•]{3,}$/.test(t)) return true; // separadores
  if (/^#{1,6}\s/.test(t)) return true; // titulos tipo "# Descripcion lista..."
  if (/^\(.*\)$|^\[.*\]$/.test(t)) return true; // linea entera entre parentesis o corchetes
  if (t.length <= 90 && INTERNAL_HEADER.test(t)) return true;
  if (t.length <= 120 && INTERNAL_PHRASE.test(t)) return true;
  return false;
}

function extractCaptionAndHashtags(rawText: string, fallbackTitle: string): string {
  // Google Docs exporta los saltos suaves como \v: si no se convierten, el
  // encabezado queda pegado al texto en la misma linea y no se puede filtrar.
  const normalized = rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?|[\v\f\u2028\u2029]/g, "\n")
    .trim();
  if (!normalized) return fallbackTitle;

  const endMarker =
    /(?:Primer comentario fijado|Checklist r[aá]pido antes de publicar|Notas internas|Notas para (?:vos|Gabriel))\b/i;
  const endMatch = endMarker.exec(normalized);
  let sliced = (endMatch ? normalized.slice(0, endMatch.index) : normalized).trim();

  // Encabezado pegado al principio del texto, p. ej.
  // "COPY PARA INSTAGRAM REELS (LISTO PARA COPIAR Y PEGAR) Si tenes un..."
  sliced = sliced.replace(/^[^\n.!?¿¡]{0,100}?copiar\s+y\s+pegar\s*\)?\s*[:.\-—–]?\s*/i, "");

  const cleaned = sliced
    .split("\n")
    .filter((line) => !isInternalLine(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Ultimo control: si todavia queda una nota interna, no se publica ese video.
  // La corrida falla (llega el mail de GitHub) y el video queda en la carpeta.
  const leftover = INTERNAL_PHRASE.exec(cleaned);
  if (leftover) {
    throw new Error(`El texto todavia tiene una nota interna ("${leftover[0]}"). No se publica: corregir el copy_hashtags.`);
  }

  return (cleaned || fallbackTitle).slice(0, 2200);
}

// Acceso a Drive. Dos formas:
// 1) Cuenta de servicio (GOOGLE_SERVICE_ACCOUNT_JSON): no vence nunca. Es la recomendada.
//    La carpeta "Listo para Publicar HOY" (y "_Archivo (para borrar)") tiene que estar
//    compartida como Editor con el mail de la cuenta de servicio.
// 2) Clave de usuario (GOOGLE_REFRESH_TOKEN): mientras la app de Google Cloud siga en
//    modo "Prueba", Google la vence a los 7 dias.
async function getGoogleAccessToken(): Promise<string> {
  const serviceAccount = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceAccount) return getServiceAccountToken(serviceAccount);

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: requireEnv("GOOGLE_CLIENT_ID"),
      client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
      refresh_token: requireEnv("GOOGLE_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!res.ok || !data.access_token) {
    const hint =
      data.error === "invalid_grant"
        ? " -> La clave de Google (GOOGLE_REFRESH_TOKEN) vencio o fue revocada. Cargar una nueva, o mejor usar GOOGLE_SERVICE_ACCOUNT_JSON, que no vence."
        : "";
    throw new Error(`Google OAuth refresh failed: ${JSON.stringify(data)}${hint}`);
  }
  return data.access_token;
}

const base64url = (input: string | Buffer) => Buffer.from(input).toString("base64url");

async function getServiceAccountToken(rawJson: string): Promise<string> {
  let key: { client_email?: string; private_key?: string; token_uri?: string };
  try {
    key = JSON.parse(rawJson);
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON no es un JSON valido: pegar el archivo .json completo, tal cual se descargo.");
  }
  if (!key.client_email || !key.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON no tiene client_email o private_key: no es la clave de una cuenta de servicio.");
  }
  const tokenUri = key.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: key.client_email,
      scope: "https://www.googleapis.com/auth/drive",
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(key.private_key).toString("base64url");

  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  const data = (await res.json()) as { access_token?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`Google service account login failed: ${JSON.stringify(data)}`);
  }
  console.log(`Drive: entrando con la cuenta de servicio ${key.client_email}`);
  return data.access_token;
}

async function listDriveChildren(token: string, parentId: string): Promise<DriveFile[]> {
  const q = `'${parentId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=createdTime&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name,mimeType,createdTime)`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Drive list failed (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { files?: DriveFile[] };
  return (data.files ?? []).filter((f) => !f.name.startsWith("[PUBLICADO]"));
}

async function sharePublicly(token: string, fileId: string): Promise<void> {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}/permissions?supportsAllDrives=true`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ role: "reader", type: "anyone" }),
  });
  if (!res.ok) throw new Error(`Drive share failed (${res.status}): ${await res.text()}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function publishToInstagram(
  metaToken: string,
  videoUrl: string,
  coverUrl: string | undefined,
  caption: string,
): Promise<string> {
  const createRes = await fetch(`${GRAPH_API_BASE}/${INSTAGRAM_PAGE_ID}/media`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${metaToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      media_type: "REELS",
      video_url: videoUrl,
      ...(coverUrl ? { cover_url: coverUrl } : {}),
      caption,
    }),
  });
  const createData = (await createRes.json()) as { id?: string };
  if (!createRes.ok || !createData.id) {
    throw new Error(`IG container failed: ${JSON.stringify(createData)}`);
  }

  for (let i = 0; i < 8; i++) {
    await sleep(15_000);
    const stRes = await fetch(
      `${GRAPH_API_BASE}/${createData.id}?fields=status_code,status`,
      { headers: { Authorization: `Bearer ${metaToken}` } },
    );
    const st = (await stRes.json()) as { status_code?: string; status?: string };
    if (st.status_code === "FINISHED") break;
    if (st.status_code === "ERROR") throw new Error(`IG processing error: ${st.status}`);
  }

  const pubRes = await fetch(`${GRAPH_API_BASE}/${INSTAGRAM_PAGE_ID}/media_publish`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${metaToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ creation_id: createData.id }),
  });
  const pubData = (await pubRes.json()) as { id?: string };
  if (!pubRes.ok || !pubData.id) {
    throw new Error(`IG media_publish failed: ${JSON.stringify(pubData)}`);
  }
  return pubData.id;
}

async function publishToFacebook(
  metaToken: string,
  videoUrl: string,
  title: string,
  description: string,
): Promise<string> {
  const res = await fetch(`${GRAPH_API_BASE}/${FACEBOOK_PAGE_ID}/videos`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${metaToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file_url: videoUrl, title, description }),
  });
  const data = (await res.json()) as { id?: string };
  if (!res.ok || !data.id) {
    throw new Error(`FB Page video failed: ${JSON.stringify(data)}`);
  }
  return data.id;
}

function formatCaptionForTikTok(text: string): string {
  const withoutHashtags = text.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/\n{3,}/g, "\n\n").trim();
  const tiktokHashtags = "#horio #salta #turnosonline #negocioslocales #emprendedores";
  return withoutHashtags ? `${withoutHashtags}\n\n${tiktokHashtags}` : tiktokHashtags;
}

async function publishToTikTokViaBuffer(
  bufferToken: string,
  videoUrl: string,
  text: string,
): Promise<void> {
  const channelId = BUFFER_TIKTOK_PROFILE_ID || "6b196dd55ead0a865d6e8704";
  const tiktokText = formatCaptionForTikTok(text);
  const res = await fetch("https://api.buffer.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bufferToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query: `mutation CreatePost($input: CreatePostInput!) {
        createPost(input: $input) {
          ... on PostActionSuccess { post { id } }
          ... on MutationError { message }
        }
      }`,
      variables: {
        input: {
          channelId,
          text: tiktokText,
          schedulingType: "automatic",
          mode: "shareNow",
          assets: { video: { url: videoUrl } },
        },
      },
    }),
  });
  const data = (await res.json()) as {
    data?: { createPost?: { post?: { id: string }; message?: string } };
    errors?: unknown[];
  };
  if (!res.ok || data.errors || data.data?.createPost?.message) {
    throw new Error(`Buffer TikTok publish failed: ${JSON.stringify(data)}`);
  }
}

// Facebook pide una clave de la Pagina para publicar en ella. Con la clave del usuario
// del sistema se pide la de la Pagina; si no se puede, se usa la misma clave.
async function getFacebookPageToken(metaToken: string): Promise<string> {
  try {
    const res = await fetch(`${GRAPH_API_BASE}/${FACEBOOK_PAGE_ID}?fields=access_token`, {
      headers: { Authorization: `Bearer ${metaToken}` },
    });
    const data = (await res.json()) as { access_token?: string };
    if (res.ok && data.access_token) return data.access_token;
    console.warn("No se obtuvo la clave de la Pagina de Facebook; se usa la del usuario del sistema.");
  } catch {
    console.warn("No se pudo pedir la clave de la Pagina de Facebook; se usa la del usuario del sistema.");
  }
  return metaToken;
}

const isVideo = (f: DriveFile) => f.mimeType.startsWith("video/") || /\.(mp4|mov|m4v|mkv|webm)$/i.test(f.name);
const isImage = (f: DriveFile) => f.mimeType.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name);
const isDoc = (f: DriveFile) =>
  f.mimeType === "application/vnd.google-apps.document" || f.mimeType === "text/plain" || /\.(txt|md)$/i.test(f.name);

// Cada video viene con su portada y su texto, subidos al mismo tiempo. Se busca el
// archivo creado mas cerca del video (dentro de 10 minutos) que nadie haya tomado ya.
function closestTo(video: DriveFile, pool: DriveFile[], taken: Set<string>): DriveFile | undefined {
  const t = Date.parse(video.createdTime ?? "");
  let best: DriveFile | undefined;
  let bestDiff = Infinity;
  for (const f of pool) {
    if (taken.has(f.id)) continue;
    const diff = Math.abs(Date.parse(f.createdTime ?? "") - t);
    if (Number.isFinite(diff) && diff < bestDiff) {
      best = f;
      bestDiff = diff;
    }
  }
  return best && bestDiff <= 10 * 60_000 ? best : undefined;
}

interface PendingSet {
  video: DriveFile;
  cover?: DriveFile;
  doc?: DriveFile;
  folder?: DriveFile;
}

async function collectPending(googleToken: string): Promise<PendingSet[]> {
  const rootItems = await listDriveChildren(googleToken, PENDING_FOLDER_ID);
  const sets: PendingSet[] = [];

  for (const folder of rootItems.filter((f) => f.mimeType === "application/vnd.google-apps.folder")) {
    const items = await listDriveChildren(googleToken, folder.id);
    const video = items.find(isVideo);
    if (video) sets.push({ video, cover: items.find(isImage), doc: items.find(isDoc), folder });
  }

  const videos = rootItems.filter(isVideo);
  const images = rootItems.filter(isImage);
  const docs = rootItems.filter(isDoc);
  const taken = new Set<string>();
  for (const video of videos) {
    const cover = closestTo(video, images, taken);
    const doc = closestTo(video, docs, taken);
    if (cover) taken.add(cover.id);
    if (doc) taken.add(doc.id);
    sets.push({ video, cover, doc });
  }
  return sets;
}

async function readCaption(googleToken: string, doc: DriveFile | undefined, fallbackTitle: string): Promise<string> {
  if (!doc) return fallbackTitle;
  const docUrl =
    doc.mimeType === "application/vnd.google-apps.document"
      ? `https://www.googleapis.com/drive/v3/files/${doc.id}/export?mimeType=text/plain`
      : `https://www.googleapis.com/drive/v3/files/${doc.id}?alt=media&supportsAllDrives=true`;
  const docRes = await fetch(docUrl, { headers: { Authorization: `Bearer ${googleToken}` } });
  return docRes.ok ? extractCaptionAndHashtags(await docRes.text(), fallbackTitle) : fallbackTitle;
}

async function publishSet(
  googleToken: string,
  metaToken: string,
  pageToken: string,
  bufferToken: string,
  set: PendingSet,
): Promise<string[]> {
  const { video, cover, doc, folder } = set;
  console.log(`\n=== ${video.name} (portada: ${cover?.name ?? "sin portada"}, texto: ${doc ? "si" : "no"}) ===`);
  const fallbackTitle = video.name.replace(/\.[^.]+$/, "");
  const caption = await readCaption(googleToken, doc, fallbackTitle);

  await sharePublicly(googleToken, video.id);
  if (cover) await sharePublicly(googleToken, cover.id);

  const videoUrl = `https://drive.google.com/uc?export=download&id=${video.id}`;
  const coverUrl = cover ? `https://drive.google.com/uc?export=download&id=${cover.id}` : undefined;

  // Cada red se publica por separado: si una falla, las otras salen igual.
  // Lo que ya salio queda anotado en el video (Drive appProperties), asi la proxima
  // corrida solo reintenta la red que fallo y no duplica en las demas.
  const done = await getPublishedNetworks(googleToken, video.id);
  const fbTitle = (caption.split("\n").find((l) => l.trim()) ?? fallbackTitle).trim().slice(0, 100);
  const networks: { key: Network; label: string; run: () => Promise<string | void> }[] = [
    { key: "instagram", label: "Instagram", run: () => publishToInstagram(metaToken, videoUrl, coverUrl, caption) },
    { key: "facebook", label: "Facebook Page", run: () => publishToFacebook(pageToken, videoUrl, fbTitle, caption) },
    { key: "tiktok", label: "TikTok via Buffer", run: () => publishToTikTokViaBuffer(bufferToken, videoUrl, caption) },
  ];

  const failures: string[] = [];
  for (const net of networks) {
    if (done.has(net.key)) {
      console.log(`Ya estaba publicado en ${net.label}, se saltea.`);
      continue;
    }
    try {
      const id = await net.run();
      console.log(`Published to ${net.label}:`, id ?? "ok");
      done.add(net.key);
      await savePublishedNetworks(googleToken, video.id, done);
    } catch (err) {
      console.error(`Fallo ${net.label}:`, err instanceof Error ? err.message : err);
      failures.push(net.label);
    }
  }

  if (failures.length > 0) {
    // No se limpia: el video queda para reintentar solo lo que fallo.
    return failures.map((f) => `${video.name}: ${f}`);
  }

  const targets = folder ? [folder] : [video, cover, doc].filter((x): x is DriveFile => Boolean(x));
  for (const item of targets) {
    await cleanUpPublished(googleToken, item);
  }
  return [];
}

async function main(): Promise<void> {
  const googleToken = await getGoogleAccessToken();
  const metaToken = requireEnv("META_ACCESS_TOKEN");
  const bufferToken = requireEnv("BUFFER_ACCESS_TOKEN");

  await trashLeftovers(googleToken);

  const sets = await collectPending(googleToken);
  if (sets.length === 0) {
    console.log("No pending videos found. Exiting cleanly.");
    return;
  }
  console.log(`Videos pendientes: ${sets.length}`);

  const pageToken = await getFacebookPageToken(metaToken);
  const failures: string[] = [];
  for (const set of sets) {
    try {
      failures.push(...(await publishSet(googleToken, metaToken, pageToken, bufferToken, set)));
    } catch (err) {
      console.error(`Fallo ${set.video.name}:`, err instanceof Error ? err.message : err);
      failures.push(`${set.video.name}: error general`);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `No se pudo publicar en: ${failures.join("; ")}. Esos videos quedan en la carpeta y la proxima corrida reintenta solo esas redes.`,
    );
  }
}

type Network = "instagram" | "facebook" | "tiktok";

// Videos que ya salieron en alguna red por fuera del publicador (por ejemplo, a mano por Buffer).
// El publicador los trata como ya publicados en esas redes y no los repite.
const PUBLISHED_OUTSIDE_PUBLISHER: Record<string, Network[]> = {
  "1XhMzJSE6JabpujY6GnmNNp9Wnip-3R4B": ["tiktok"], // mostrador_alta_rapida, TikTok 13-12
  "1liPV7VVycLNinSxt8V7LYzUri922-k0l": ["tiktok"], // salud_salina_clinica, TikTok 13-12
};

async function getPublishedNetworks(token: string, fileId: string): Promise<Set<Network>> {
  const manual = PUBLISHED_OUTSIDE_PUBLISHER[fileId] ?? [];
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?fields=appProperties&supportsAllDrives=true`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    console.warn(`No se pudo leer que redes ya tienen este video (${res.status}).`);
    return new Set(manual);
  }
  const data = (await res.json()) as { appProperties?: Record<string, string> };
  const raw = data.appProperties?.horio_published ?? "";
  return new Set([...(raw.split(",").filter(Boolean) as Network[]), ...manual]);
}

async function savePublishedNetworks(token: string, fileId: string, done: Set<Network>): Promise<void> {
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ appProperties: { horio_published: [...done].join(",") } }),
  });
  if (!res.ok) console.warn(`No se pudo anotar las redes publicadas (${res.status}): ${await res.text()}`);
}

// Manda a la papelera lo que quedo marcado como "[PUBLICADO]" en corridas viejas.
async function trashLeftovers(token: string): Promise<void> {
  const q = `'${PENDING_FOLDER_ID}' in parents and trashed = false and name contains '[PUBLICADO]'`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    console.warn(`No se pudieron listar los sobrantes (${res.status}): ${await res.text()}`);
    return;
  }
  const data = (await res.json()) as { files?: { id: string; name: string }[] };
  for (const f of (data.files ?? []).filter((x) => x.name.startsWith("[PUBLICADO]"))) {
    const del = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    if (del.ok) console.log(`Sobrante enviado a la papelera: ${f.name}`);
    else console.warn(`No se pudo mandar a la papelera ${f.name} (${del.status}): ${await del.text()}`);
  }
}

// Saca de "Listo para Publicar HOY" todo lo que ya se publico, para que la carpeta
// quede vacia y nadie tenga que moverlo a mano.
async function cleanUpPublished(token: string, item: { id: string; name: string }): Promise<void> {
  const base = `https://www.googleapis.com/drive/v3/files/${item.id}`;
  const json = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  if (CLEANUP_MODE !== "archive") {
    const trashRes = await fetch(`${base}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: json,
      body: JSON.stringify({ trashed: true }),
    });
    if (trashRes.ok) {
      console.log(`Enviado a la papelera: ${item.name}`);
      return;
    }
    console.warn(`No se pudo mandar a la papelera ${item.name} (${trashRes.status}): ${await trashRes.text()}`);
  }

  const moveRes = await fetch(
    `${base}?addParents=${PUBLISHED_FOLDER_ID}&removeParents=${PENDING_FOLDER_ID}&supportsAllDrives=true`,
    { method: "PATCH", headers: { Authorization: `Bearer ${token}` } },
  );
  if (moveRes.ok) {
    console.log(`Movido al archivo: ${item.name}`);
    return;
  }
  console.warn(`No se pudo mover ${item.name} (${moveRes.status}): ${await moveRes.text()}`);

  await fetch(`${base}?supportsAllDrives=true`, {
    method: "PATCH",
    headers: json,
    body: JSON.stringify({ name: `[PUBLICADO] ${item.name}` }),
  });
  console.warn(`Quedo renombrado como [PUBLICADO] ${item.name}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
