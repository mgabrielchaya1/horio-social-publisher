const INSTAGRAM_PAGE_ID = process.env.INSTAGRAM_PAGE_ID ?? "17841442370988386";
const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";
const BUFFER_GRAPHQL_URL = "https://api.buffer.com/graphql";

function requireEnv(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

async function bufferGraphQL<T>(
  bufferToken: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(BUFFER_GRAPHQL_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bufferToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = (await res.json()) as { data?: T; errors?: unknown[] };
  if (!res.ok || json.errors) {
    throw new Error(`Buffer GraphQL error: ${JSON.stringify(json)}`);
  }
  return json.data as T;
}

async function resolveBufferTikTokChannelId(bufferToken: string): Promise<string> {
  const data = await bufferGraphQL<{
    account?: {
      organizations?: Array<{
        channels?: Array<{ id: string; service: string; name?: string }>;
      }>;
    };
  }>(
    bufferToken,
    `query GetChannels {
      account {
        organizations {
          channels {
            id
            service
            name
          }
        }
      }
    }`,
  );
  const channels = data.account?.organizations?.flatMap((o) => o.channels ?? []) ?? [];
  const tiktok = channels.find((c) => c.service.toLowerCase() === "tiktok");
  if (!tiktok?.id) {
    throw new Error(`No TikTok channel found in Buffer. Found: ${JSON.stringify(channels)}`);
  }
  return tiktok.id;
}

const BUFFER_TIKTOK_CHANNEL_ID = process.env.BUFFER_TIKTOK_PROFILE_ID?.trim() || "6b196dd55ead0a865d6e8704";

async function main(): Promise<void> {
  const metaToken = requireEnv("META_ACCESS_TOKEN");
  const bufferToken = requireEnv("BUFFER_ACCESS_TOKEN");

  const channelId = BUFFER_TIKTOK_CHANNEL_ID;
  console.log(`Using Buffer TikTok channel ID: ${channelId}`);

  const mediaUrl = `${GRAPH_API_BASE}/${INSTAGRAM_PAGE_ID}/media?fields=id,media_type,media_url,caption,timestamp&limit=12&access_token=${encodeURIComponent(metaToken)}`;
  const igRes = await fetch(mediaUrl);
  const igData = (await igRes.json()) as {
    data?: Array<{ id: string; media_type?: string; media_url?: string; caption?: string }>;
  };
  if (!igRes.ok || !igData.data) {
    throw new Error(`Instagram media fetch failed: ${JSON.stringify(igData)}`);
  }

  const videos = igData.data.filter((m) => m.media_type === "VIDEO" && m.media_url).slice(0, 10);
  console.log(`Found ${videos.length} Instagram Reels to send to TikTok.`);

  const mutation = `mutation CreatePost($input: CreatePostInput!) {
    createPost(input: $input) {
      ... on PostActionSuccess {
        post { id }
      }
      ... on MutationError {
        message
      }
    }
  }`;

  let queued = 0;
  for (let i = 0; i < videos.length; i++) {
    const item = videos[i];
    const result = await bufferGraphQL<{
      createPost?: { post?: { id: string }; message?: string };
    }>(bufferToken, mutation, {
      input: {
        channelId,
        text: item.caption ?? "",
        schedulingType: "automatic",
        mode: i === 0 ? "shareNow" : "addToQueue",
        assets: {
          videos: [{ url: item.media_url! }],
        },
      },
    });
    if (result.createPost?.message) {
      console.error(`Failed on IG media ${item.id}: ${result.createPost.message}`);
      break;
    }
    queued++;
    console.log(`Queued ${queued}/${videos.length} (IG ${item.id} -> Buffer ${result.createPost?.post?.id})`);
  }

  console.log(`Done. Total queued to Buffer TikTok: ${queued}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
