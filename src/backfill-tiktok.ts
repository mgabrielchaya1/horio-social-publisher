const INSTAGRAM_PAGE_ID = process.env.INSTAGRAM_PAGE_ID ?? "17841442370988386";
const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

async function resolveBufferTikTokProfileId(bufferToken: string): Promise<string> {
  const res = await fetch("https://api.bufferapp.com/1/profiles.json", {
    headers: { Authorization: `Bearer ${bufferToken}` },
  });
  const profiles = await res.json();
  if (!res.ok || !Array.isArray(profiles)) {
    throw new Error(`Buffer profiles lookup failed: ${JSON.stringify(profiles)}`);
  }
  const tiktok = profiles.find((p: { service?: string }) => p.service === "tiktok");
  if (!tiktok?.id) {
    throw new Error("No TikTok profile found in Buffer account");
  }
  return tiktok.id;
}

async function main(): Promise<void> {
  const metaToken = requireEnv("META_ACCESS_TOKEN");
  const bufferToken = requireEnv("BUFFER_ACCESS_TOKEN");

  const profileId = await resolveBufferTikTokProfileId(bufferToken);
  console.log(`Resolved Buffer TikTok profile ID: ${profileId}`);

  const mediaUrl = `${GRAPH_API_BASE}/${INSTAGRAM_PAGE_ID}/media?fields=id,media_type,media_url,caption,timestamp&limit=12&access_token=${encodeURIComponent(metaToken)}`;
  const igRes = await fetch(mediaUrl);
  const igData = (await igRes.json()) as {
    data?: Array<{ id: string; media_type?: string; media_url?: string; caption?: string }>;
    error?: unknown;
  };
  if (!igRes.ok || !igData.data) {
    throw new Error(`Instagram media fetch failed: ${JSON.stringify(igData)}`);
  }

  const videos = igData.data.filter((m) => m.media_type === "VIDEO" && m.media_url).slice(0, 10);
  console.log(`Found ${videos.length} Instagram Reels to send to TikTok.`);

  let queued = 0;
  for (let i = 0; i < videos.length; i++) {
    const item = videos[i];
    const params = new URLSearchParams();
    params.append("profile_ids[]", profileId);
    params.append("text", item.caption ?? "");
    params.append("media[video]", item.media_url!);
    if (i === 0) params.append("now", "true");

    const res = await fetch("https://api.bufferapp.com/1/updates/create.json", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bufferToken}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params,
    });
    const data = await res.json();
    if (!res.ok) {
      console.error(`Failed on IG media ${item.id}: ${JSON.stringify(data)}`);
      break;
    }
    queued++;
    console.log(`Queued ${queued}/${videos.length} (IG ${item.id})`);
  }

  console.log(`Done. Total queued to Buffer TikTok: ${queued}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
