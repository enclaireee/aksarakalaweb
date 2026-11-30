import { cacheLife } from "next/cache";
import type { ReleaseInfo } from "@/lib/site";

const LATEST_RELEASE_API =
  "https://api.github.com/repos/enclaireee/AksaraKala/releases/latest";

const EMPTY_RELEASE: ReleaseInfo = {
  version: null,
  windowsSizeMb: null,
  macArmSizeMb: null,
};

interface GitHubAsset {
  name?: unknown;
  size?: unknown;
}

interface GitHubReleaseResponse {
  tag_name?: unknown;
  assets?: GitHubAsset[];
}

function findAssetSizeMb(assets: GitHubAsset[] | undefined, filename: string): number | null {
  if (!Array.isArray(assets)) return null;
  const asset = assets.find((a) => a?.name === filename);
  if (typeof asset?.size !== "number" || asset.size <= 0) return null;
  return Math.round(asset.size / (1024 * 1024));
}

export async function getLatestRelease(): Promise<ReleaseInfo> {
  "use cache";
  cacheLife({ stale: 300, revalidate: 600, expire: 86400 });

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "aksarakalaweb",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  try {
    const res = await fetch(LATEST_RELEASE_API, {
      headers,
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return EMPTY_RELEASE;

    const data = (await res.json()) as GitHubReleaseResponse;
    const version =
      typeof data.tag_name === "string" && data.tag_name.trim().length > 0
        ? data.tag_name.trim()
        : null;

    return {
      version,
      windowsSizeMb: findAssetSizeMb(data.assets, "AksaraKala.exe"),
      macArmSizeMb: findAssetSizeMb(data.assets, "AksaraKala-arm64.dmg"),
    };
  } catch {
    return EMPTY_RELEASE;
  }
}
