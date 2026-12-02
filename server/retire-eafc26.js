import { mkdtempSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { rebuild } from "./matches.js";

const retired = "eafc26";
const current = "eafc27";

function moveClubs(db) {
  const clubs = db.prepare("SELECT id,code,gender FROM teams WHERE game=? ORDER BY id").all(retired);
  const sameCode = db.prepare("SELECT code,gender FROM teams WHERE game=? AND code=? COLLATE NOCASE");
  const move = db.prepare("UPDATE teams SET game=?,code=? WHERE id=?");
  const keepBadge = db.prepare(`INSERT OR IGNORE INTO team_badge_links(code,gender,badge_id)
    SELECT ?,?,badge_id FROM team_badge_links WHERE code=? AND gender=?
    ORDER BY badge_id`);
  for (const club of clubs) {
    const occupied = sameCode.all(current, club.code);
    const existing = occupied.find((team) => team.gender.toLowerCase() === club.gender.toLowerCase());
    if (existing) {
      keepBadge.run(existing.code, existing.gender, club.code, club.gender);
      continue;
    }
    let code = club.code;
    if (occupied.length) {
      let copy = 1;
      do {
        const suffix = copy === 1 ? "-26" : "-26-" + copy;
        code = club.code.slice(0, 40 - suffix.length) + suffix;
        copy++;
      } while (sameCode.get(current, code));
      keepBadge.run(code, club.gender, club.code, club.gender);
    }
    move.run(current, code, club.id);
  }
}

export function retireEafc26(db) {
  const edition = db.prepare("SELECT 1 FROM games WHERE slug=?");
  if (!edition.get(retired)) return;
  if (!db.memory) {
    const recoveryDir = mkdtempSync(join(dirname(resolve(db.name)), ".before-eafc26-retirement-"));
    db.prepare("VACUUM INTO ?").run(join(recoveryDir, "book.sqlite"));
  }
  db.transaction(() => {
    if (!edition.get(retired)) return;
    moveClubs(db);
    const matches = "SELECT id FROM matches WHERE game=@retired";
    const competitions = "SELECT id FROM competitions WHERE game=@retired";
    const fixtures = `SELECT id FROM fixtures WHERE competition_id IN (${competitions})`;
    const params = { retired };
    db.prepare(`DELETE FROM notifications WHERE instr(href || '&', '?game=' || @retired || '&')
      OR instr(href || '&', '&game=' || @retired || '&')`).run(params);
    db.prepare(`DELETE FROM audit WHERE subject=@retired
      OR (json_valid(detail) AND json_extract(detail,'$.game')=@retired)
      OR ((action GLOB 'match.*' OR action='forfeit.void') AND subject IN (${matches}))
      OR (action GLOB 'competition.*' AND subject IN (${competitions}))
      OR (action GLOB 'fixture.*' AND subject IN (${fixtures}))`).run(params);
    for (const table of ["ledger", "confirmations", "revisions", "match_players"])
      db.prepare(`DELETE FROM ${table} WHERE match_id IN (${matches})`).run(params);
    const { changes: removedMatches } = db.prepare("DELETE FROM matches WHERE game=?").run(retired);
    db.prepare(`DELETE FROM qualifications WHERE competition_id IN (${competitions})`).run(params);
    db.prepare(`DELETE FROM fixtures WHERE id IN (${fixtures})`).run(params);
    for (const table of ["competitions", "ratings", "game_admins", "teams", "catalog_images"])
      db.prepare(`DELETE FROM ${table} WHERE game=?`).run(retired);
    db.prepare("DELETE FROM games WHERE slug=?").run(retired);

    // Cross-game timing overlaps can affect the order used to replay surviving Elo pools.
    if (removedMatches) {
      const pool = db.prepare("SELECT game,format FROM matches WHERE elo_checked IS NOT NULL LIMIT 1").get();
      if (pool) rebuild(db, pool.game, pool.format);
    }
  }).immediate();
}
