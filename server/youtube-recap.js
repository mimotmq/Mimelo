import { assert } from "./db.js";

export function youtubeVideoId(url) {
  assert(typeof url === "string" && url.length <= 2048, "Enter a YouTube video link.");
  if (!url.trim()) return null;
  let videoId;
  const link = URL.parse(url.trim());
  if (link?.protocol === "https:" && !link.username && !link.password && !link.port) {
    const path = link.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/);
    if (link.hostname === "youtu.be")
      videoId = link.pathname.match(/^\/([^/]+)\/?$/)?.[1];
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(link.hostname))
      videoId = link.pathname === "/watch" ? link.searchParams.get("v") : path?.[1];
    else if (link.hostname === "www.youtube-nocookie.com" && link.pathname.startsWith("/embed/"))
      videoId = path?.[1];
  }
  assert(videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId), "Enter a link to a specific YouTube video.");
  return videoId;
}
