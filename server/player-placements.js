import { standings } from "./competitions.js";
import { assert, json } from "./db.js";
import { isBracketFixture } from "../static/js/bracket-picks.js";

function knockoutPlacement(c, fixtures, entry) {
  if (c.champion === entry) return { place: 1 };
  const doubleElimination = c.settings.elimination === "double";
  const final = fixtures.findLast(
    (f) =>
      f.stage === "final" &&
      (f.pool || "W") === (doubleElimination ? "G" : "W") &&
      f.status !== "cancelled",
  );
  if (final?.status === "completed") {
    if (final.winner === entry) return { place: 1 };
    if (final.loser === entry) return { place: 2 };
  }
  const third = fixtures.find((f) => f.pool === "P");
  if (third?.status === "completed") {
    if (third.winner === entry) return { place: 3 };
    if (third.loser === entry) return { place: 4 };
  }
  const path = fixtures.filter(
    (f) => f.a === entry || f.b === entry || f.winner === entry,
  );
  if (!path.length) return { state: "not_qualified" };
  if (path.some((f) => ["waiting", "ready"].includes(f.status)))
    return { state: "in_progress" };
  const lane = doubleElimination ? "L" : "W";
  const last = path.at(-1);
  const loss = path.findLast(
    (f) =>
      (f.pool || "W") === lane &&
      (f.loser === entry || (f === last && f.no_contest && f.winner !== entry)),
  );
  if (!loss)
    return { state: c.state === "completed" ? "unplaced" : "in_progress" };

  if (doubleElimination) {
    const remaining =
      2 +
      fixtures.filter(
        (f) =>
          f.pool === "L" &&
          f.round >= loss.round &&
          f.status !== "bye" &&
          f.status !== "cancelled",
      ).length;
    return remaining === 3 ? { place: 3 } : { best: remaining };
  }
  return {
    best:
      2 *
      fixtures.filter((f) => (f.pool || "W") === "W" && f.round === loss.round)
        .length,
  };
}

function tablePlacement(db, c, prelim, entry) {
  const pool = prelim.find((f) => f.a === entry || f.b === entry)?.pool;
  if (pool === undefined) return null;
  const rows = standings(db, c, pool);
  const row = rows.find((r) => r.entry === entry);
  if (!row) return null;
  let place = row.position;
  while (rows[place - 1]?.tiedWithPrevious) place--;
  const complete = prelim.every((f) => f.status === "completed");
  if (c.kind === "league" && c.state === "completed" && !c.settings.playoffs) {
    if (c.champion === entry) place = 1;
    else if (place === 1) place = 2;
  }
  return { pool, place, complete };
}

export function playerPlacements(db, player) {
  assert(
    db.prepare("SELECT 1 FROM players WHERE id=?").get(player),
    "Player not found.",
    404,
  );
  const competitions = db
    .prepare(
      `
    WITH membership AS (
      SELECT entry_id,0 former FROM entrant_players WHERE player_id=@player
      UNION ALL
      SELECT entry_id,1 former FROM roster_changes WHERE outgoing=@player
    )
    SELECT c.*,e.id entry,e.withdrawn,m.former
    FROM (SELECT entry_id,MIN(former) former FROM membership GROUP BY entry_id) m
    JOIN entrants e ON e.id=m.entry_id JOIN competitions c ON c.id=e.competition_id
    ORDER BY c.created DESC,c.id DESC
  `,
    )
    .all({ player });
  const fixtures = db.prepare(
    "SELECT * FROM fixtures WHERE competition_id=? ORDER BY id",
  );
  return competitions.map(({ settings, entry, ...record }) => {
    const c = { ...record, settings: json(settings) };
    const all = fixtures.all(c.id);
    const prelim = all.filter(
      (f) => f.stage === "league" || f.stage === "group",
    );
    const bracket = all.filter(isBracketFixture);
    const hasKnockout = c.kind !== "league" || c.settings.playoffs;
    return {
      id: c.id,
      name: c.name,
      game: c.game,
      format: c.format,
      kind: c.kind,
      state: c.state,
      withdrawn: !!c.withdrawn,
      former: !!c.former,
      table: tablePlacement(db, c, prelim, entry),
      knockout: hasKnockout
        ? bracket.length
          ? knockoutPlacement(c, bracket, entry)
          : { state: "pending" }
        : null,
    };
  });
}
