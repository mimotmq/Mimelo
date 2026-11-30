import { catalogImage, smashFighter } from "./catalog-images.js";
import { json } from "./db.js";

export function footballPlayerStats(db, player, game, format) {
  const matches = `
    FROM matches m
    JOIN match_players mp ON mp.match_id=m.id
    WHERE mp.player_id=? AND m.game=? AND m.format=?
      AND m.status='accepted' AND m.forfeit=0
  `;
  const totals = db
    .prepare(
      `
    SELECT COALESCE(SUM(CASE mp.side WHEN 0 THEN m.a_score ELSE m.b_score END),0) goals_for,
           COALESCE(SUM(CASE mp.side WHEN 0 THEN m.b_score ELSE m.a_score END),0) goals_against
    ${matches}
  `,
    )
    .get(player, game, format);
  const teams = db
    .prepare(
      `
    WITH clubs AS (
      SELECT CASE mp.side WHEN 0 THEN json_extract(m.score,'$.teamA')
                          ELSE json_extract(m.score,'$.teamB') END team
      ${matches}
    )
    SELECT t.id,t.name,t.code,COUNT(*) appearances
    FROM clubs JOIN teams t ON t.id=clubs.team
    GROUP BY t.id ORDER BY appearances DESC,t.name,t.id LIMIT 10
  `,
    )
    .all(player, game, format)
    .map((team) => ({
      ...team,
      image: catalogImage(db, game, "team", team.code),
    }));
  return {
    ...totals,
    goal_difference: totals.goals_for - totals.goals_against,
    teams,
  };
}

export function smashPlayerStats(db, player, game, format) {
  const matches = db
    .prepare(
      `
    SELECT mp.side,m.score
    FROM matches m JOIN match_players mp ON mp.match_id=m.id
    WHERE mp.player_id=? AND m.game=? AND m.format=?
      AND m.status='accepted' AND m.forfeit=0
  `,
    )
    .iterate(player, game, format);
  const games = { played: 0, w: 0, l: 0 };
  const resolved = new Map(),
    fighters = new Map();
  for (const { side, score: raw } of matches) {
    const score = json(raw);
    // Singles scores predating saved fighter identities are still in side order.
    // Old doubles without player IDs cannot identify who chose each fighter.
    const slot = Array.isArray(score.fighterPlayers)
      ? score.fighterPlayers.indexOf(player)
      : format === "singles"
        ? side
        : -1;
    for (const game of score.games || []) {
      const winner =
        game.winner ?? (game.a > game.b ? 0 : game.a < game.b ? 1 : null);
      if (winner !== 0 && winner !== 1) continue;
      const result = winner === side ? "w" : "l";
      games.played++;
      games[result]++;
      const choice = game.fighters?.[slot];
      if (!choice) continue;
      if (!resolved.has(choice)) resolved.set(choice, smashFighter(db, choice));
      const fighter = resolved.get(choice);
      const key = fighter.id ?? fighter.name;
      if (!fighters.has(key))
        fighters.set(key, { ...fighter, appearances: 0, w: 0, l: 0 });
      const stats = fighters.get(key);
      stats.appearances++;
      stats[result]++;
    }
  }
  return {
    games,
    fighters: [...fighters.values()]
      .sort(
        (a, b) => b.appearances - a.appearances || a.name.localeCompare(b.name),
      )
      .slice(0, 10),
  };
}

export function doublesPartners(db, player, game) {
  return db
    .prepare(
      `
    SELECT p.id,p.name,p.photo,COUNT(*) appearances
    FROM match_players own
    JOIN matches m ON m.id=own.match_id
    JOIN match_players mate ON mate.match_id=m.id AND mate.side=own.side
    JOIN players p ON p.id=mate.player_id
    WHERE own.player_id=? AND mate.player_id<>own.player_id
      AND m.game=? AND m.format='doubles' AND m.status='accepted' AND m.forfeit=0
    GROUP BY p.id ORDER BY appearances DESC,p.name,p.id LIMIT 10
  `,
    )
    .all(player, game);
}
