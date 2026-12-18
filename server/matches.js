import {
  fixturePlayers,
  canRecordFixture,
  fixtureBestOf,
  losersFinalRound,
  aggregateFinalRound,
  isAggregateFixture,
} from "./competitions.js";
import { lockBracketPredictions } from "./bracket-predictions.js";
import { admin, assert, json, audit, notify, integer, supportsDoubles } from "./db.js";
import { validateScore, eloDelta, ratingK } from "./scoring.js";
import { isTeamKind } from "../static/js/game-kinds.js";
import { getCompetition, locked, progress, entries } from "./competitions.js";
import { organizer } from "./db.js";
import { ratingProgress, ESTABLISHED_MATCHES } from "./ratings.js";
import { catalogImage, smashMedia } from "./catalog-images.js";
import { playerFor, profileNationalities } from "./profile.js";
import { isStagedLeague, stagedFixtureWindow } from "./staged-pickleball.js";
import { youtubeVideoId } from "./youtube-recap.js";
export function members(db, id) {
  return db
    .prepare(
      "SELECT mp.player_id AS id,mp.side,p.name,p.photo,p.profile FROM match_players mp JOIN players p ON p.id=mp.player_id WHERE match_id=? ORDER BY side,p.id",
    )
    .all(id)
    .map(({ profile, ...player }) => ({
      ...player,
      nationalities: profileNationalities(json(profile)),
    }));
}
export function getMatch(db, id) {
  const m = db.prepare("SELECT * FROM matches WHERE id=?").get(Number(id));
  assert(m, "Match not found.", 404);
  return m;
}
function completedKnockoutFixture(db, match) {
  if (match.status !== "accepted" || match.forfeit || !match.fixture_id)
    return null;
  const fixture = db
    .prepare("SELECT * FROM fixtures WHERE id=?")
    .get(match.fixture_id);
  return fixture?.status === "completed" &&
    ["knockout", "semifinal", "final"].includes(fixture.stage) &&
    fixture.winner &&
    fixture.winner ===
      (match.winner === 0 ? fixture.a : match.winner === 1 ? fixture.b : null)
    ? fixture
    : null;
}
function sideOf(db, m, user) {
  return user
    ? db
        .prepare(
          "SELECT side FROM match_players WHERE match_id=? AND player_id=?",
        )
        .get(m.id, user.player_id)?.side
    : undefined;
}
export function canManageMatchRecap(db, match, user) {
  return Boolean(user?.approved && match.status !== "voided" &&
    (admin(db, user, match.game) || sideOf(db, match, user) !== undefined ||
      (match.competition_id && organizer(db, user, getCompetition(db, match.competition_id)))));
}
export function updateMatchRecap(db, matchId, url, user) {
  const match = getMatch(db, matchId);
  assert(canManageMatchRecap(db, match, user), "Only match participants, the organizer, and admins can edit this recap.", 403);
  const videoId = youtubeVideoId(url);
  if (videoId) {
    db.prepare(`INSERT INTO match_recaps(match_id,video_id) VALUES(?,?)
      ON CONFLICT(match_id) DO UPDATE SET video_id=excluded.video_id`).run(match.id, videoId);
  } else {
    db.prepare("DELETE FROM match_recaps WHERE match_id=?").run(match.id);
  }
  audit(db, user, "match.recap", match.id, { hasRecap: Boolean(videoId) });
  return { video_id: videoId };
}
export function serializeMatch(db, m, user) {
  const c = m.competition_id ? getCompetition(db, m.competition_id) : null,
    side = sideOf(db, m, user),
    isAdmin = admin(db, user, m.game),
    isLocked = locked(db, m.fixture_id);
  return {
    ...m,
    score: json(m.score),
    rules: json(m.rules),
    team_snapshot: m.team_snapshot ? json(m.team_snapshot) : null,
    participants: members(db, m.id).map((player) => playerFor(user, player)),
    smash_games:
      json(m.rules).kind === "smash" ? smashMedia(db, json(m.score)) : [],
    teams:
      isTeamKind(json(m.rules).kind)
        ? [json(m.score).teamA, json(m.score).teamB]
            .map((id) =>
              db
                .prepare("SELECT id,name,code,overall FROM teams WHERE id=?")
                .get(id),
            )
            .filter(Boolean)
            .map((team) => ({
              ...team,
              image: catalogImage(db, m.game, "team", team.code),
            }))
        : [],
    confirmations: db
      .prepare("SELECT side FROM confirmations WHERE match_id=? AND revision=?")
      .all(m.id, m.revision)
      .map((x) => x.side),
    ledger: db
      .prepare(
        "SELECT player_id,before,delta,after FROM ledger WHERE match_id=?",
      )
      .all(m.id)
      .map((l) => {
        const progress = ratingProgress(db, m.game, m.format, l.player_id, m);
        return {
          ...l,
          ...progress,
          provisional_before: progress.rated_matches - 1 < ESTABLISHED_MATCHES,
          k_before: ratingK(progress.rated_matches - 1),
        };
      }),
    competition_name: c?.name || null,
    locked: isLocked,
    permissions: {
      eloToggle:
        !!user?.approved &&
        !m.forfeit &&
        m.status !== "voided" &&
        (isAdmin || (m.status === "submitted" && side !== undefined)),
      edit:
        !!user?.approved &&
        !m.forfeit &&
        m.status !== "voided" &&
        !isLocked &&
        (m.status === "submitted" ? isAdmin || side !== undefined : isAdmin),
      accept:
        !!user?.approved &&
        m.status === "submitted" &&
        (isAdmin || side !== undefined || (c && organizer(db, user, c))),
      elo:
        isAdmin &&
        m.status === "accepted" &&
        !m.forfeit &&
        !!m.elo_enabled &&
        !m.elo_checked,
      void: isAdmin && !isLocked && m.status !== "voided",
      forfeit:
        !!user?.approved && !!isAdmin && !!completedKnockoutFixture(db, m),
    },
  };
}
export function setEloEnabled(db, id, body, user) {
  const m = getMatch(db, id);
  assert(
    m.revision === Number(body.revision),
    "This result changed. Reload first.",
    409,
  );
  assert(
    serializeMatch(db, m, user).permissions.eloToggle,
    "You cannot change Elo eligibility for this result.",
    403,
  );
  assert(typeof body.enabled === "boolean", "Choose whether Elo is enabled.");
  if (!!m.elo_enabled === body.enabled) return serializeMatch(db, m, user);
  db.prepare(
    "UPDATE matches SET elo_enabled=?,elo_checked=NULL,elo_checker=NULL,revision=revision+1 WHERE id=?",
  ).run(body.enabled ? 1 : 0, id);
  // Score confirmations remain valid: only rating eligibility changed.
  db.prepare(
    "INSERT INTO confirmations SELECT match_id,revision+1,side,actor FROM confirmations WHERE match_id=? AND revision=?",
  ).run(id, m.revision);
  remember(db, getMatch(db, id), user);
  rebuild(db, m.game, m.format);
  audit(db, user, "match.elo-enabled", id, { enabled: body.enabled });
  return serializeMatch(db, getMatch(db, id), user);
}
function snapshot(db, m) {
  if (!isTeamKind(json(m.rules).kind)) return null;
  if (m.team_snapshot) return json(m.team_snapshot);
  const s = json(m.score);
  return [s.teamA, s.teamB].map((id) => {
    const t = db
      .prepare("SELECT overall FROM teams WHERE id=? AND game=?")
      .get(id, m.game);
    assert(
      t && t.overall !== null,
      "Team overall missing. Update the team catalog before Elo checkoff.",
      409,
    );
    return t.overall;
  });
}
export function rebuild(db, game, format) {
  // A newly entered interval can join overlap groups across games, changing
  // the relative order of rated matches in any pool.
  const pools = db.prepare("SELECT DISTINCT game,format FROM matches WHERE elo_checked IS NOT NULL").all();
  if (!pools.some((pool) => pool.game === game && pool.format === format))
    pools.push({ game, format });
  for (const pool of pools) rebuildPool(db, pool.game, pool.format);
}
function rebuildPool(db, game, format) {
  db.prepare(
    "DELETE FROM ledger WHERE match_id IN(SELECT id FROM matches WHERE game=? AND format=?)",
  ).run(game, format);
  db.prepare("DELETE FROM ratings WHERE game=? AND format=?").run(game, format);
  const counts = new Map();
  const rating = (id) =>
    db
      .prepare(
        "SELECT elo,peak FROM ratings WHERE game=? AND format=? AND player_id=?",
      )
      .get(game, format, id) || { elo: 1000, peak: 1000 };
  const batch = db.prepare(`SELECT m.* FROM matches m
    JOIN match_chronology t ON t.id=m.id
    WHERE m.game=? AND m.format=? AND m.status='accepted' AND m.elo_enabled=1
      AND m.elo_checked IS NOT NULL AND m.forfeit=0 ORDER BY t.position`).all(game, format);
  {
    for (const m of batch) {
      const ps = members(db, m.id);
      const a = ps.filter((p) => p.side === 0),
        b = ps.filter((p) => p.side === 1);
      const avg = (ps) =>
        ps.reduce((sum, p) => sum + rating(p.id).elo, 0) / ps.length;
      const r = json(m.rules),
        score = json(m.score),
        sc = validateScore(
          r.kind,
          m.format,
          score,
          false,
          Array.isArray(score.legScores),
        );
      const delta = eloDelta(
        avg(a),
        avg(b),
        sc.outcome,
        sc.margin,
        r.weight,
        snapshot(db, m),
        ps.reduce((sum, p) => sum + ratingK(counts.get(p.id) || 0), 0) /
          ps.length,
      );
      for (const p of ps) {
        const before = rating(p.id),
          d = p.side === 0 ? delta : -delta,
          after = Math.round((before.elo + d) * 10000) / 10000;
        db.prepare("INSERT INTO ledger VALUES(?,?,?,?,?,?)").run(
          m.id,
          p.id,
          m.revision,
          before.elo,
          d,
          after,
        );
        const count = (counts.get(p.id) || 0) + 1;
        const peak =
          count <= ESTABLISHED_MATCHES ? after : Math.max(before.peak, after);
        db.prepare(
          "INSERT INTO ratings VALUES(?,?,?,?,?) ON CONFLICT(game,format,player_id) DO UPDATE SET elo=excluded.elo,peak=excluded.peak",
        ).run(game, format, p.id, after, peak);
        counts.set(p.id, count);
      }
    }
  }
}
function remember(db, m, user) {
  db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)").run(
    m.id,
    m.revision,
    JSON.stringify({ ...m, participants: members(db, m.id) }),
    user.id,
    Date.now(),
  );
}
function resultProgress(db, m) {
  if (!m.fixture_id) return;
  const f = db.prepare("SELECT * FROM fixtures WHERE id=?").get(m.fixture_id);
  db.prepare(
    "UPDATE fixtures SET status='completed',winner=?,loser=? WHERE id=?",
  ).run(
    m.winner === null ? null : m.winner === 0 ? f.a : f.b,
    m.winner === null ? null : m.winner === 0 ? f.b : f.a,
    f.id,
  );
  const c = getCompetition(db, m.competition_id);
  progress(db, c);
}
export function accept(db, id, user, revision, { returnMatch = true } = {}) {
  const m = getMatch(db, id);
  assert(
    m.revision === Number(revision),
    "This score changed. Reload before approving.",
    409,
  );
  assert(
    m.status === "submitted",
    "This result is not awaiting acceptance.",
    409,
  );
  const c = m.competition_id ? getCompetition(db, m.competition_id) : null,
    side = sideOf(db, m, user);
  const authority = admin(db, user, m.game) || (c && organizer(db, user, c));
  assert(
    authority || side !== undefined,
    "Only participants, the organizer, or admins can accept.",
    403,
  );
  if (side !== undefined)
    db.prepare("INSERT OR REPLACE INTO confirmations VALUES(?,?,?,?)").run(
      m.id,
      m.revision,
      side,
      user.id,
    );
  const count = db
    .prepare(
      "SELECT COUNT(*) AS n FROM confirmations WHERE match_id=? AND revision=?",
    )
    .get(m.id, m.revision).n;
  if (authority || count === 2) {
    db.prepare(
      "UPDATE matches SET status='accepted',accepted=?,acceptor=? WHERE id=?",
    ).run(Date.now(), user.id, m.id);
    resultProgress(db, getMatch(db, m.id));
    notify(
      db,
      m.game,
      members(db, m.id).map((p) => p.id),
      "accepted",
      "Result accepted · Elo awaiting admin review",
      `/game.html?game=${m.game}&match=${m.id}`,
    );
  }
  audit(db, user, "match.confirm", id, { revision });
  return returnMatch ? serializeMatch(db, getMatch(db, id), user) : null;
}
export function checkoff(
  db,
  id,
  user,
  revision,
  { deferRebuild = false } = {},
) {
  const m = getMatch(db, id);
  assert(
    admin(db, user, m.game),
    "Only game/site admins can check off Elo.",
    403,
  );
  assert(
    m.revision === Number(revision),
    "This score changed. Reload before checking off Elo.",
    409,
  );
  assert(
    m.status === "accepted" && m.elo_enabled && !m.forfeit,
    "This result is not eligible for Elo.",
  );
  assert(!m.elo_checked, "Elo is already checked off.", 409);
  const values = snapshot(db, m);
  db.prepare(
    "UPDATE matches SET elo_checked=?,elo_checker=?,team_snapshot=? WHERE id=?",
  ).run(Date.now(), user.id, values ? JSON.stringify(values) : null, id);
  if (!deferRebuild) rebuild(db, m.game, m.format);
  audit(db, user, "match.elo", id, { revision });
  notify(
    db,
    m.game,
    members(db, m.id).map((p) => p.id),
    "rated",
    "Elo checked off and recalculated",
    `/game.html?game=${m.game}&match=${m.id}`,
  );
  return deferRebuild ? null : serializeMatch(db, getMatch(db, id), user);
}
function validateFootballTeams(db, game, score, previous = {}) {
  const find = db.prepare("SELECT archived FROM teams WHERE id=? AND game=?");
  for (const id of [score.teamA, score.teamB]) {
    const team = find.get(id, game);
    assert(team, "Choose teams from this edition.");
    assert(!team.archived || id === previous.teamA || id === previous.teamB,
      "Choose teams that are still in the catalog.");
  }
}

function prepare(db, game, body, user, correction = null) {
  const g = db.prepare("SELECT * FROM games WHERE slug=?").get(game);
  assert(g, "Game not found.", 404);
  let c = null,
    f = null,
    sides = body.sides,
    format = body.format || "singles";
  assert(
    ["singles", "doubles"].includes(format) &&
      (format !== "doubles" || supportsDoubles(g.kind)),
    "Unsupported match format.",
  );
  if (body.fixture) {
    f = db
      .prepare("SELECT * FROM fixtures WHERE id=?")
      .get(integer(body.fixture, 1));
    assert(
      f && (correction ? correction.fixture_id === f.id : f.status === "ready"),
      "This fixture is not ready.",
      409,
    );
    c = getCompetition(db, f.competition_id);
    assert(c.game === game, "Wrong game for fixture.");
    if (!correction && isStagedLeague(c)) {
      const now = Date.now(), played = body.played_at ?? now;
      const window = stagedFixtureWindow(c, f);
      assert(now >= window.opens && played >= window.opens && played < window.closes,
        "Enter a played time within the fixture's scheduled window.", 409);
      assert(now < window.closes || organizer(db, user, c), "This fixture's reporting deadline has passed. Contact the organizer.", 409);
    }
    assert(
      correction ||
        !db.prepare("SELECT 1 FROM matches WHERE fixture_id=?").get(f.id),
      "This fixture already has a submitted result.",
      409,
    );
    format = c.format;
    sides = correction
      ? [0, 1].map((side) =>
          members(db, correction.id)
            .filter((p) => p.side === side)
            .map((p) => p.id),
        )
      : [f.a, f.b].map((id) =>
          fixturePlayers(db, f.id, id).map((p) => p.player_id),
        );
  }
  assert(
    Array.isArray(sides) &&
      sides.length === 2 &&
      sides.every(
        (s) => Array.isArray(s) && s.length === (format === "doubles" ? 2 : 1),
      ),
    "Choose all participants.",
  );
  sides = sides.map((s) => s.map((x) => integer(x, 1)));
  assert(
    new Set(sides.flat()).size === sides.flat().length,
    "Every participant must be different.",
  );
  assert(
    c ? canRecordFixture(db, c, sides.flat(), user) : admin(db, user, game) || sides.flat().includes(user.player_id),
    c ? "Only participants, the organizer, or relevant admins may report this fixture." : "Only participants or relevant admins may submit.",
    403,
  );
  for (const id of sides.flat())
    assert(
      db.prepare("SELECT 1 FROM players WHERE id=?").get(id),
      "Player not found.",
    );
  const input = { ...body.score };
  if (g.kind === "tennis") input.surface ??= "Hardcourt";
  if (c) {
    input.bestOf = fixtureBestOf(c.settings, f, losersFinalRound(db, c.id));
    input.target = c.settings.target;
    input.matchTiebreak = c.settings.matchTiebreak;
  }
  if (g.kind === "smash") input.fighterPlayers = sides.flat();
  const sc = validateScore(
    g.kind,
    format,
    input,
    !!f && !["league", "group"].includes(f.stage),
    !!f &&
      isAggregateFixture(
        c.settings,
        f,
        aggregateFinalRound(db, c.id, c.settings),
      ),
  );
  if (isTeamKind(g.kind))
    validateFootballTeams(db, game, sc.score, correction ? json(correction.score) : undefined);
  const w = c?.settings.weights || json(g.weights);
  const rules = {
    version: 1,
    kind: g.kind,
    weight: w[f?.stage || "friendly"] ?? 1,
    overallScale: 20,
  };
  return { c, f, format, sides, sc, rules };
}
export function preview(db, game, body, user) {
  const correction = body.edit ? getMatch(db, body.edit) : null;
  if (correction)
    assert(
      correction.game === game &&
        correction.status !== "voided" &&
        (admin(db, user, game) ||
          (correction.status === "submitted" &&
            sideOf(db, correction, user) !== undefined)),
      "You cannot correct this result.",
      403,
    );
  const { format, sides, sc, rules } = prepare(
    db,
    game,
    body,
    user,
    correction,
  );
  const ratings = sides.map((ps) =>
    ps.map((id) => ({
      id,
      ...ratingProgress(db, game, format, id),
      elo:
        db
          .prepare(
            "SELECT elo FROM ratings WHERE game=? AND format=? AND player_id=?",
          )
          .get(game, format, id)?.elo ?? 1000,
    })),
  );
  let overalls = null;
  if (isTeamKind(rules.kind))
    overalls = [sc.score.teamA, sc.score.teamB].map(
      (id) =>
        db.prepare("SELECT overall FROM teams WHERE id=?").get(id)?.overall,
    );
  if (overalls?.some((v) => v == null))
    return {
      pending: true,
      message:
        "Team overall missing. An admin must supply it before Elo checkoff.",
    };
  const avg = (side) => side.reduce((sum, p) => sum + p.elo, 0) / side.length;
  const participants = ratings.flat();
  const k = participants.reduce((sum, p) => sum + p.k, 0) / participants.length;
  const delta =
    body.elo_enabled === false
      ? 0
      : eloDelta(
          avg(ratings[0]),
          avg(ratings[1]),
          sc.outcome,
          sc.margin,
          rules.weight,
          overalls,
          k,
        );
  return {
    k,
    a: sc.a,
    b: sc.b,
    weight: rules.weight,
    margin: sc.margin,
    sides: ratings.map((ps, side) =>
      ps.map((p) => ({
        ...p,
        delta: side === 0 ? delta : -delta,
        after: p.elo + (side === 0 ? delta : -delta),
      })),
    ),
  };
}
function playedTime(value) {
  if (value == null) return null;
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value > 0 &&
      value <= Date.now() + 60000,
    "Enter a valid played date and time that is not in the future.",
  );
  return value;
}
function durationMinutes(value) {
  if (value == null) return null;
  assert(
    typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 1 &&
      value <= 10080,
    "Enter a duration between 1 and 10,080 whole minutes.",
  );
  return value;
}
export function submit(db, game, body, user) {
  const { c, f, format, sides, sc, rules } = prepare(db, game, body, user);
  const playedAt = playedTime(body.played_at),
    duration = durationMinutes(body.duration_minutes);
  const id = Number(
    db
      .prepare(
        "INSERT INTO matches(game,competition_id,fixture_id,format,score,a_score,b_score,outcome,winner,submitted,submitter,elo_enabled,rules,played_at,duration_minutes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        game,
        c?.id || null,
        f?.id || null,
        format,
        JSON.stringify(sc.score),
        sc.a,
        sc.b,
        sc.outcome,
        sc.winner,
        Date.now(),
        user.id,
        body.elo_enabled === false ? 0 : 1,
        JSON.stringify(rules),
        playedAt,
        duration,
      ).lastInsertRowid,
  );
  for (let side = 0; side < 2; side++)
    for (const pid of sides[side])
      db.prepare("INSERT INTO match_players VALUES(?,?,?)").run(id, pid, side);
  const m = getMatch(db, id);
  remember(db, m, user);
  const side = sideOf(db, m, user);
  lockBracketPredictions(db, f);
  if (side !== undefined)
    db.prepare("INSERT INTO confirmations VALUES(?,?,?,?)").run(
      id,
      1,
      side,
      user.id,
    );
  rebuild(db, game, format);
  audit(db, user, "match.submit", id);
  notify(
    db,
    game,
    sides.flat(),
    "submitted",
    "A result needs confirmation",
    `/game.html?game=${game}&match=${id}`,
  );
  return serializeMatch(db, m, user);
}
function rewindFixture(db, m) {
  if (!m.fixture_id) return;
  const descendants = db
    .prepare(
      "WITH RECURSIVE d(id) AS(SELECT child FROM dependencies WHERE parent=? UNION SELECT child FROM dependencies JOIN d ON parent=d.id) SELECT id FROM d",
    )
    .all(m.fixture_id);
  for (const { id } of descendants)
    db.prepare(
      "UPDATE fixtures SET status='waiting',winner=NULL,loser=NULL,a=CASE WHEN source_a IS NULL THEN a ELSE NULL END,b=CASE WHEN source_b IS NULL THEN b ELSE NULL END WHERE id=?",
    ).run(id);
  db.prepare(
    "UPDATE fixtures SET status='ready',winner=NULL,loser=NULL WHERE id=?",
  ).run(m.fixture_id);
  db.prepare(
    "UPDATE competitions SET state='active',champion=NULL WHERE id=?",
  ).run(m.competition_id);
  const f = db.prepare("SELECT * FROM fixtures WHERE id=?").get(m.fixture_id);
  if (["league", "group"].includes(f.stage)) {
    // No dependent submissions are allowed here; discard the stale qualification draw.
    const ids = db
      .prepare(
        "SELECT id FROM fixtures WHERE competition_id=? AND stage NOT IN('league','group')",
      )
      .all(m.competition_id);
    for (const { id } of ids)
      assert(
        !db.prepare("SELECT 1 FROM matches WHERE fixture_id=?").get(id),
        "A dependent fixture has a record and cannot be rebuilt.",
        409,
      );
    db.prepare(
      "DELETE FROM fixtures WHERE competition_id=? AND stage NOT IN('league','group')",
    ).run(m.competition_id);
    db.prepare("DELETE FROM qualifications WHERE competition_id=?").run(
      m.competition_id,
    );
    const c = getCompetition(db, m.competition_id);
    delete c.settings.tieRounds;
    db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(
      JSON.stringify(c.settings),
      c.id,
    );
  }
}
export function edit(db, id, body, user, voided = false) {
  const m = getMatch(db, id),
    isAdmin = admin(db, user, m.game);
  const c = m.competition_id ? getCompetition(db, m.competition_id) : null;
  const f = m.fixture_id ? db.prepare("SELECT * FROM fixtures WHERE id=?").get(m.fixture_id) : null;
  assert(
    m.revision === Number(body.revision),
    "This result changed. Reload before editing.",
    409,
  );
  assert(
    !locked(db, m.fixture_id),
    "This result is locked by a downstream submission.",
    409,
  );
  assert(!(f?.stage === "league" && c?.settings.publishedPlayoffSeeds), "Regular-season results are locked after playoff seeds are published.", 409);
  if (m.forfeit) {
    assert(voided && isAdmin, "Only an admin may void a forfeit.", 403);
    assert(m.status !== "voided", "This forfeit was already voided.");
    rewindFixture(db, m);
    db.prepare(
      "UPDATE matches SET fixture_id=NULL,status='voided',revision=revision+1 WHERE id=?",
    ).run(id);
    remember(db, getMatch(db, id), user);
    rebuild(db, m.game, m.format);
    audit(db, user, "forfeit.void", id);
    return serializeMatch(db, getMatch(db, id), user);
  }
  assert(
    isAdmin ||
      (!voided &&
        m.status === "submitted" &&
        sideOf(db, m, user) !== undefined),
    "Only admins may correct accepted results.",
    403,
  );
  assert(m.status !== "voided", "This result has been voided.");
  const previousScore = json(m.score);
  let score = body.score || previousScore;
  if (json(m.rules).kind === "tennis" && previousScore.surface && score.surface === undefined)
    score = { ...score, surface: previousScore.surface };
  if (c)
    score = {
      ...score,
      bestOf: fixtureBestOf(c.settings, f, losersFinalRound(db, c.id)),
      target: c.settings.target,
      matchTiebreak: c.settings.matchTiebreak,
    };
  if (json(m.rules).kind === "smash") {
    score.fighterPlayers =
      body.sides?.flat() ||
      json(m.score).fighterPlayers ||
      members(db, m.id).map((p) => p.id);
    const expected = members(db, m.id).map((p) => p.id);
    assert(
      score.fighterPlayers.length === expected.length &&
        new Set(score.fighterPlayers).size === expected.length &&
        score.fighterPlayers.every((id) => expected.includes(id)),
      "Fighter identities must match the participants.",
    );
  }
  const sc = validateScore(
    json(m.rules).kind,
    m.format,
    score,
    !!f && !["league", "group"].includes(f.stage),
    !!f &&
      isAggregateFixture(
        c.settings,
        f,
        aggregateFinalRound(db, c.id, c.settings),
      ),
  );
  if (isTeamKind(json(m.rules).kind))
    validateFootballTeams(db, m.game, sc.score, previousScore);
  const playedAt =
    body.played_at === undefined ? m.played_at : playedTime(body.played_at);
  const duration =
    body.duration_minutes === undefined
      ? m.duration_minutes
      : durationMinutes(body.duration_minutes);
  // A player's edit keeps the rules of a staged-league submission.
  if (!voided && f && c && isStagedLeague(c) && !isAdmin && !organizer(db, user, c)) {
    const window = stagedFixtureWindow(c, f);
    assert(Date.now() < window.closes, "This fixture's reporting deadline has passed. Contact the organizer.", 409);
    const played = playedAt ?? Date.now();
    assert(played >= window.opens && played < window.closes,
      "Enter a played time within the fixture's scheduled window.", 409);
  }
  rewindFixture(db, m);
  const sameTeams = previousScore.teamA === sc.score.teamA && previousScore.teamB === sc.score.teamB;
  db.prepare(
    "UPDATE matches SET score=?,a_score=?,b_score=?,outcome=?,winner=?,revision=revision+1,status=?,accepted=NULL,acceptor=NULL,elo_checked=NULL,elo_checker=NULL,elo_enabled=?,team_snapshot=?,played_at=?,duration_minutes=? WHERE id=?",
  ).run(
    JSON.stringify(sc.score),
    sc.a,
    sc.b,
    sc.outcome,
    sc.winner,
    voided ? "voided" : "submitted",
    body.elo_enabled === undefined ? m.elo_enabled : body.elo_enabled ? 1 : 0,
    sameTeams ? m.team_snapshot : null,
    playedAt,
    duration,
    id,
  );
  if (voided)
    db.prepare("UPDATE matches SET fixture_id=NULL WHERE id=?").run(id);
  db.prepare("DELETE FROM confirmations WHERE match_id=?").run(id);
  remember(db, getMatch(db, id), user);
  rebuild(db, m.game, m.format);
  audit(db, user, voided ? "match.void" : "match.edit", id, {
    revision: m.revision + 1,
  });
  return serializeMatch(db, getMatch(db, id), user);
}
export function correctKnockoutForfeit(db, matchId, revision, user) {
  const match = getMatch(db, matchId);
  assert(
    admin(db, user, match.game),
    "Only game/site admins may correct an accepted knockout result.",
    403,
  );
  assert(
    match.revision === Number(revision),
    "This result changed. Reload before editing.",
    409,
  );
  const fixture = completedKnockoutFixture(db, match);
  assert(fixture, "Choose an accepted knockout result with a winner.", 409);
  // The same winner and loser keep their existing paths through the draw.
  db.prepare("UPDATE fixtures SET forfeited=1 WHERE id=?").run(fixture.id);
  db.prepare(
    "UPDATE matches SET fixture_id=NULL,status='voided',revision=revision+1,elo_enabled=0,elo_checked=NULL,elo_checker=NULL WHERE id=?",
  ).run(match.id);
  db.prepare("DELETE FROM confirmations WHERE match_id=?").run(match.id);
  remember(db, getMatch(db, match.id), user);
  rebuild(db, match.game, match.format);
  audit(db, user, "fixture.forfeit.correct", fixture.id, {
    matchId: match.id,
    winnerEntry: fixture.winner,
  });
  return { fixture_id: fixture.id, winner: fixture.winner, forfeit: true };
}

export function forfeit(
  db,
  fixtureId,
  winnerEntry,
  user,
  { games, note, played_at } = {},
) {
  const f = db
    .prepare("SELECT * FROM fixtures WHERE id=?")
    .get(Number(fixtureId));
  assert(f && f.status === "ready", "Choose a ready fixture.");
  const c = getCompetition(db, f.competition_id);
  assert(
    organizer(db, user, c),
    "Only organizer/admin may declare forfeits.",
    403,
  );
  assert(
    [f.a, f.b].includes(Number(winnerEntry)),
    "Choose the advancing side.",
  );
  assert(
    !db.prepare("SELECT 1 FROM matches WHERE fixture_id=?").get(f.id),
    "A submitted result already exists.",
  );
  const side = Number(winnerEntry) === f.a ? 0 : 1;
  if (["knockout", "semifinal", "final"].includes(f.stage)) {
    assert(
      games === undefined && note === undefined && played_at === undefined,
      "Knockout forfeits are recorded without scores.",
    );
    const [winner, loser] = side === 0 ? [f.a, f.b] : [f.b, f.a];
    lockBracketPredictions(db, f);
    db.prepare(
      "UPDATE fixtures SET status='completed',winner=?,loser=?,forfeited=1 WHERE id=?",
    ).run(winner, loser, f.id);
    progress(db, c);
    audit(db, user, "fixture.forfeit", f.id, { winnerEntry: winner });
    return { fixture_id: f.id, winner, forfeit: true, elo_enabled: 0 };
  }
  const kind = db
    .prepare("SELECT kind FROM games WHERE slug=?")
    .get(c.game).kind;
  if (isStagedLeague(c) && games === undefined) {
    const wins = (fixtureBestOf(c.settings, f) + 1) / 2;
    const target = c.settings.target;
    games = Array.from({ length: wins }, () => side === 0 ? { a: target, b: 0 } : { a: 0, b: target });
  }
  let recorded = { a: 0, b: 0, score: {} };
  if (games !== undefined) {
    assert(
      ["tt", "tennis", "pickleball"].includes(kind),
      "Reported forfeit scores are available for racquet sports.",
    );
    recorded = validateScore(kind, c.format, {
      games,
      bestOf: fixtureBestOf(c.settings, f, losersFinalRound(db, c.id)),
      target: c.settings.target,
      matchTiebreak: c.settings.matchTiebreak,
    });
    assert(
      recorded.winner === side,
      "The reported scores must agree with the selected winner.",
    );
  }
  const playedAt = playedTime(played_at);
  const scored = {
    ...recorded.score,
    forfeit: true,
    note: String(note || "")
      .trim()
      .slice(0, 1000),
  };
  const id = Number(
    db
      .prepare(
        "INSERT INTO matches(game,competition_id,fixture_id,format,score,a_score,b_score,outcome,winner,status,submitted,submitter,accepted,acceptor,elo_enabled,rules,forfeit,played_at) VALUES(?,?,?,?,?,?,?,?,?,'accepted',?,?,?,?,0,?,1,?)",
      )
      .run(
        c.game,
        c.id,
        f.id,
        c.format,
        JSON.stringify(scored),
        recorded.a,
        recorded.b,
        side === 0 ? 1 : 0,
        side,
        Date.now(),
        user.id,
        Date.now(),
        user.id,
        JSON.stringify({ weight: 0, kind }),
        playedAt,
      ).lastInsertRowid,
  );
  for (let s = 0; s < 2; s++)
    for (const p of fixturePlayers(db, f.id, s === 0 ? f.a : f.b))
      db.prepare("INSERT INTO match_players VALUES(?,?,?)").run(
        id,
        p.player_id,
        s,
      );
  remember(db, getMatch(db, id), user);
  resultProgress(db, getMatch(db, id));
  rebuild(db, c.game, c.format);
  audit(db, user, "fixture.forfeit", f.id, { winnerEntry });
  return serializeMatch(db, getMatch(db, id), user);
}

// Replay checked-off matches when the rating or established-peak policy changes.
// Runs atomically and preserves approvals, entry timestamps, and team snapshots.
export function upgradeRatings(db) {
  db.transaction(() => {
    const adaptive = db
      .prepare("SELECT 1 FROM migrations WHERE version=3")
      .get();
    const peaks = db.prepare("SELECT 1 FROM migrations WHERE version=4").get();
    const chronology = db.prepare("SELECT 1 FROM migrations WHERE version=12").get();
    if (adaptive && peaks && chronology) return;
    const pools = db
      .prepare(
        "SELECT DISTINCT game,format FROM matches WHERE elo_checked IS NOT NULL",
      )
      .all();
    for (const pool of pools) rebuildPool(db, pool.game, pool.format);
    db.prepare("INSERT OR IGNORE INTO migrations VALUES(3)").run();
    db.prepare("INSERT OR IGNORE INTO migrations VALUES(4)").run();
    db.prepare("INSERT OR IGNORE INTO migrations VALUES(12)").run();
  })();
}
