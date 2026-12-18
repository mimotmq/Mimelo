import { readFileSync } from "node:fs";

// The Madden NFL 27 team catalog ships with the app, like the Smash roster:
// every franchise as a Current and an All-Time team plus the two Pro Bowl
// sides, each with a bundled logo. See static/catalogs/madden27.json.
export const MADDEN_GAME = "madden27";
const seed = JSON.parse(
  readFileSync(new URL("../static/catalogs/madden27.json", import.meta.url)),
);
const row = (team, code, name, gender, overall = null) => ({
  code, name, gender, overall,
  nation: team.conference, league: team.division, logo: team.logo,
});
export const maddenTeams = [
  ...seed.franchises.flatMap((team) => [
    row(team, team.code, team.name, "current", team.overall ?? null),
    row(team, team.code + "-AT", team.name + " (All-Time)", "all-time"),
  ]),
  ...seed.proBowl.map((team) => row(team, team.code, team.name, "pro-bowl")),
];
const logos = new Map(maddenTeams.map((team) => [team.code, team.logo]));

// Bundled logo for a catalog code. Classic teams added later (e.g. CHI-85)
// fall back to their franchise logo.
export function maddenLogo(code) {
  const key = String(code || "");
  const logo = logos.get(key) || logos.get(key.split("-")[0]);
  return logo ? `/assets/madden/${logo}.webp` : null;
}

// Adds missing catalog teams on every start; never changes a stored team.
// Overalls are filled into blank rows once, so a team imported earlier
// without one gets the launch rating, and a value an admin clears stays clear.
export function seedMaddenCatalog(db) {
  if (!db.prepare("SELECT 1 FROM games WHERE slug=?").get(MADDEN_GAME)) return;
  const now = Date.now();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO teams(game,code,name,overall,nation,league,gender,updated) VALUES(?,?,?,?,?,?,?,?)",
  );
  db.transaction(() => {
    // Early builds stored a placeholder logo for the game.
    db.prepare("UPDATE games SET logo='madden-27.webp' WHERE slug=?").run(MADDEN_GAME);
    for (const t of maddenTeams)
      insert.run(MADDEN_GAME, t.code, t.name, t.overall, t.nation, t.league, t.gender, now);
    if (db.prepare("SELECT 1 FROM migrations WHERE version=17").get()) return;
    const fill = db.prepare(
      "UPDATE teams SET overall=?,updated=? WHERE game=? AND code=? AND overall IS NULL",
    );
    for (const t of maddenTeams)
      if (t.overall != null) fill.run(t.overall, now, MADDEN_GAME, t.code);
    db.prepare("INSERT INTO migrations VALUES(17)").run();
  })();
}
