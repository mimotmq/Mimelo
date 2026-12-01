import { finalQualificationChanges, standings } from "./competitions.js";
import { qualificationPlan } from "./competition-table.js";
import { assert, json } from "./db.js";
import { playerFor } from "./profile.js";
import { isBracketFixture } from "../static/js/bracket-picks.js";
import { conferenceStandings } from "../static/js/standings-scopes.js";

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

function tablePlacement(db, c, prelim, entry, replacement) {
  const pool = prelim.find((f) => f.a === entry || f.b === entry)?.pool;
  if (pool === undefined) return null;
  const rows = standings(db, c, pool, null, replacement && { played_at: replacement.changed });
  const row = rows.find((r) => r.entry === entry);
  if (!row || (replacement && !rows.some((r) => r.played))) return null;
  let place = row.position;
  while (rows[place - 1]?.tiedWithPrevious) place--;
  const complete = !replacement && prelim.every((f) => f.status === "completed");
  if (!replacement && c.kind === "league" && c.state === "completed" && !c.settings.playoffs) {
    if (c.champion === entry) place = 1;
    else if (place === 1) place = 2;
  }
  const layout = c.settings.conferenceLayout;
  if (!layout) return { pool, place, complete };
  const { conferences, divisions } = conferenceStandings(layout, rows);
  const scopes = [];
  for (const sections of [conferences, divisions]) {
    for (const section of sections) {
      const index = section.rows.findIndex((candidate) => candidate.entry === entry);
      if (index === -1 || scopes.some((scope) => scope.name === section.name)) continue;
      let rank = index;
      while (section.rows[rank].tiedWithPrevious) rank--;
      scopes.push({ name: section.name, place: rank + 1 });
    }
  }
  return { pool, place, complete, scopes };
}

export function playerPlacements(db, player, viewer) {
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
    SELECT c.*,e.id entry,e.withdrawn,e.placement_notes,m.former
    FROM (SELECT entry_id,MIN(former) former FROM membership GROUP BY entry_id) m
    JOIN entrants e ON e.id=m.entry_id JOIN competitions c ON c.id=e.competition_id
    ORDER BY c.created DESC,c.id DESC
  `,
    )
    .all({ player });
  const fixtures = db.prepare(
    "SELECT * FROM fixtures WHERE competition_id=? ORDER BY id",
  );
  const playedPartners = db.prepare(`
    SELECT DISTINCT p.id,p.name FROM matches m
    JOIN fixtures f ON f.id=m.fixture_id
    JOIN match_players own ON own.match_id=m.id AND own.player_id=@player
    JOIN match_players mate ON mate.match_id=m.id AND mate.side=own.side
    JOIN players p ON p.id=mate.player_id AND p.id<>@player
    WHERE m.competition_id=@competition AND m.status='accepted' AND m.forfeit=0
      AND CASE own.side WHEN 0 THEN f.a ELSE f.b END=@entry
    ORDER BY p.name,p.id
  `);
  const currentPartners = db.prepare(`
    SELECT p.id,p.name FROM entrant_players ep JOIN players p ON p.id=ep.player_id
    WHERE ep.entry_id=@entry AND p.id<>@player ORDER BY p.name,p.id
  `);
  const formerPartners = db.prepare(`
    SELECT DISTINCT p.id,p.name FROM fixture_rosters own
    JOIN fixture_rosters mate USING (fixture_id,entry_id)
    JOIN players p ON p.id=mate.player_id AND p.id<>@player
    WHERE own.entry_id=@entry AND own.player_id=@player ORDER BY p.name,p.id
  `);
  const replacements = db.prepare(`
    SELECT p.id,p.name,r.changed FROM roster_changes r JOIN players p ON p.id=r.incoming
    WHERE r.entry_id=@entry AND r.outgoing=@player ORDER BY r.id DESC LIMIT 1
  `);
  const predecessors = db.prepare(`
    SELECT p.id,p.name FROM roster_changes r JOIN players p ON p.id=r.outgoing
    WHERE r.entry_id=@entry AND r.incoming=@player ORDER BY r.id DESC LIMIT 1
  `);
  const qualifications = db.prepare("SELECT pool,entries FROM qualifications WHERE competition_id=?");
  const entrantNames = db.prepare(`
    SELECT p.name FROM entrant_players ep JOIN players p ON p.id=ep.player_id
    WHERE ep.entry_id=? ORDER BY p.id
  `);
  return competitions.map(({ settings, entry, ...record }) => {
    const c = { ...record, settings: json(settings) };
    const all = fixtures.all(c.id);
    const prelim = all.filter(
      (f) => f.stage === "league" || f.stage === "group",
    );
    const bracket = all.filter(isBracketFixture);
    const hasKnockout = c.kind !== "league" || c.settings.playoffs;
    const replacement = c.former ? replacements.get({ entry, player }) : null;
    const predecessor = predecessors.get({ entry, player });
    let qualification = null;
    if (!replacement && hasKnockout && prelim.length && prelim.every((f) => f.status === "completed")) {
      const pools = [...new Set(prelim.map((f) => f.pool))];
      const tables = Object.fromEntries(pools.map((pool) => [pool, standings(db, c, pool)]));
      const decisions = Object.fromEntries(qualifications.all(c.id).map((r) => [r.pool, json(r.entries, [])]));
      const plan = qualificationPlan(c, tables, decisions, { useFixedSeeds: false });
      const changes = finalQualificationChanges(c, all, plan);
      if (changes?.incoming.includes(entry) || changes?.outgoing.includes(entry)) {
        const incoming = changes.incoming.includes(entry);
        qualification = {
          incoming,
          exact: changes.incoming.length === 1 && changes.outgoing.length === 1,
          others: (incoming ? changes.outgoing : changes.incoming).map((entryId) =>
            entrantNames.all(entryId).map((p) => playerFor(viewer, p).name).join(" + ")),
        };
      }
    }
    let partners = [];
    if (c.format === "doubles") {
      partners = playedPartners.all({ competition: c.id, entry, player });
      if (!partners.length)
        partners = (c.former ? formerPartners : currentPartners).all({ entry, player });
    }
    return {
      id: c.id,
      name: c.name,
      game: c.game,
      format: c.format,
      kind: c.kind,
      state: c.state,
      withdrawn: !!c.withdrawn,
      former: !!c.former,
      replacement: replacement ? playerFor(viewer, replacement) : null,
      predecessor: predecessor ? playerFor(viewer, predecessor) : null,
      qualification,
      notes: json(c.placement_notes),
      won: c.state === "completed" && c.champion === entry && !c.former && !c.withdrawn,
      trophy: c.trophy,
      partners: partners.map((partner) => playerFor(viewer, partner)),
      table: tablePlacement(db, c, prelim, entry, replacement),
      knockout: hasKnockout && !replacement
        ? bracket.length
          ? knockoutPlacement(c, bracket, entry)
          : { state: "pending" }
        : null,
    };
  });
}
