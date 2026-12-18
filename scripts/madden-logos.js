// Refreshes the bundled Madden NFL 27 team logos in static/assets/madden/ from
// ESPN's public team-logo CDN, as 256px WebP. The app seeds the team catalog
// itself on startup (server/madden-catalog.js); an uploaded badge under
// Manage images overrides a bundled logo.
//
//   npm run madden-logos
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const root = resolve(import.meta.dirname, "..");
const folder = resolve(root, "static/assets/madden");
const seed = JSON.parse(
  readFileSync(resolve(root, "static/catalogs/madden27.json"), "utf8"),
);
const logoUrl = (abbr) => `https://a.espncdn.com/i/teamlogos/nfl/500/${abbr}.png`;
const logos = [...new Set([...seed.franchises, ...seed.proBowl].map((team) => team.logo))];

mkdirSync(folder, { recursive: true });
const missing = [];
for (const abbr of logos) {
  try {
    const response = await fetch(logoUrl(abbr), {
      headers: { "user-agent": "mimelo-catalog-script" },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    await sharp(Buffer.from(await response.arrayBuffer()))
      .resize(256, 256, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .webp({ quality: 88 })
      .toFile(resolve(folder, abbr + ".webp"));
  } catch (error) {
    missing.push(`${abbr} (${error.message})`);
  }
}
console.log(`Wrote ${logos.length - missing.length} of ${logos.length} logos to ${folder}`);
if (missing.length) {
  console.warn("No logo downloaded for: " + missing.join(", "));
  process.exitCode = 1;
}
