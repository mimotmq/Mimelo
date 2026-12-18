import {
  validateConferences,
  conferenceBracketSeeds,
  conferenceSchedule,
} from "./conferences.js";
import { defaultTiebreaks, statCatalog } from "../static/js/standings-stats.js";
import { assert, integer, json, organizer, audit, notify } from "./db.js";
import { isTeamKind } from "../static/js/game-kinds.js";
import { randomInt } from "node:crypto";
import { catalogImage } from "./catalog-images.js";
import { playerFor, playerNameFor, profileNationalities } from "./profile.js";
import {
  rankTable,
  standingsWinner,
  qualificationChanges,
  qualificationPlan,
  crossGroupTable,
  orderTiedRows,
} from "./competition-table.js";
import { scopedStandings } from "../static/js/standings-scopes.js";
import {
  isStagedLeague, validateStagedLayout, stagedSchedule, pairSwissTeams, stagedFixtureWindow,
  stagedCalendar, isRotationLeague,
} from "./staged-pickleball.js";
import { isGroupSlot, sessionCourts, drawSessionDuos, DEFAULT_COURTS } from "./rotation-groups.js";
import { STAGED_LEAGUE } from "../static/js/league-calendar.js";
import { validatePickleballFormat } from "./scoring.js";
import { bracketSeedOrder, isBracketFixture } from "../static/js/bracket-picks.js";
import { aggregateRounds } from "../static/js/aggregate-rounds.js";
import { groupLabel } from "../static/js/competition-entrants.js";
export function getCompetition(db, id) {
  const c = db.prepare("SELECT * FROM competitions WHERE id=?").get(Number(id));
  assert(c, "Competition not found.", 404);
  return { ...c, settings: json(c.settings) };
}
export function entries(db, id) {
  return db
    .prepare("SELECT * FROM entrants WHERE competition_id=? ORDER BY seed,id")
    .all(id)
    .map((e) => ({
      ...e,
      placement_notes: json(e.placement_notes),
      substitutes: db
        .prepare(
          `SELECT o.name outgoing,s.name incoming,f.label,m.played_at,f.scheduled,x.assigned
        FROM fixture_substitutions x JOIN players o ON o.id=x.original JOIN players s ON s.id=x.substitute
        JOIN fixtures f ON f.id=x.fixture_id LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided'
        WHERE x.entry_id=? ORDER BY x.assigned`,
        )
        .all(e.id),
      changes: db
        .prepare(
          "SELECT old.name outgoing,old.id outgoing_id, new.name incoming,new.id incoming_id,r.changed FROM roster_changes r JOIN players old ON old.id=r.outgoing JOIN players new ON new.id=r.incoming WHERE entry_id=? ORDER BY r.id",
        )
        .all(e.id),
      players: db
        .prepare(
          "SELECT p.id,p.name,p.photo,p.profile FROM entrant_players ep JOIN players p ON p.id=ep.player_id WHERE ep.entry_id=? ORDER BY p.id",
        )
        .all(e.id)
        .map(({ profile, ...player }) => ({
          ...player,
          nationalities: profileNationalities(json(profile)),
        })),
    }));
}
export function fixturePlayers(db, fixtureId, entryId) {
  const saved = db
    .prepare(
      "SELECT player_id FROM fixture_rosters WHERE fixture_id=? AND entry_id=? ORDER BY player_id",
    )
    .all(fixtureId, entryId);
  return saved.length
    ? saved
    : db
        .prepare(
          "SELECT player_id FROM entrant_players WHERE entry_id=? ORDER BY player_id",
        )
        .all(entryId);
}

export function canRecordFixture(db, competition, playerIds, user) {
  return Boolean(user && (playerIds.includes(user.player_id) || organizer(db, user, competition)));
}

export function replacePlayer(
  db,
  c,
  entry,
  outgoing,
  incoming,
  user,
  keep = [],
  effective = Date.now(),
) {
  assert(organizer(db, user, c), "Organizer access required.", 403);
  assert(
    c.kind === "league" && c.state === "active",
    "Choose an active league.",
    409,
  );
  assert(
    Number.isSafeInteger(effective) && effective > 0 && effective <= Date.now(),
    "Choose a past or current transfer time.",
  );
  const latest = db
    .prepare("SELECT MAX(changed) AS at FROM roster_changes WHERE entry_id=?")
    .get(entry);
  assert(
    !latest.at || effective >= latest.at,
    "Transfer time must follow the previous handoff.",
  );
  const roster = db
    .prepare(
      "SELECT player_id FROM entrant_players WHERE competition_id=? AND entry_id=?",
    )
    .all(c.id, entry);
  assert(
    roster.some((p) => p.player_id === outgoing),
    "This player has already left this entry.",
    409,
  );
  const target = db
    .prepare("SELECT profile FROM players WHERE id=?")
    .get(incoming);
  assert(
    target && !json(target.profile).merged_into,
    "Choose an available player.",
  );
  assert(
    !db
      .prepare(
        "SELECT 1 FROM entrant_players WHERE competition_id=? AND player_id=?",
      )
      .get(c.id, incoming),
    "This player is already entered.",
    409,
  );
  assert(
    !db
      .prepare(
        "SELECT 1 FROM roster_changes r JOIN entrants e ON e.id=r.entry_id WHERE e.competition_id=? AND r.outgoing=? AND e.id<>?",
      )
      .get(c.id, incoming, entry),
    "This player represented another entry.",
    409,
  );
  const fixtures = db
    .prepare(
      "SELECT f.id,f.status,m.id result FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id WHERE f.competition_id=? AND (f.a=? OR f.b=?)",
    )
    .all(c.id, entry, entry);
  assert(
    fixtures.some((f) => f.status === "ready" && !f.result),
    "No unplayed fixtures remain for this entry.",
    409,
  );
  assert(
    Array.isArray(keep) &&
      keep.every((id) =>
        fixtures.some((f) => f.id === id && f.status === "ready" && !f.result),
      ),
    "Choose outstanding fixtures for this entry.",
    409,
  );
  for (const f of fixtures.filter(
    (f) =>
      keep.includes(f.id) ||
      f.result ||
      f.status === "completed" ||
      f.status === "bye",
  )) {
    if (
      db
        .prepare(
          "SELECT 1 FROM fixture_rosters WHERE fixture_id=? AND entry_id=?",
        )
        .get(f.id, entry)
    )
      continue;
    for (const p of roster)
      db.prepare("INSERT INTO fixture_rosters VALUES(?,?,?)").run(
        f.id,
        entry,
        p.player_id,
      );
  }
  db.prepare(
    "UPDATE entrant_players SET player_id=? WHERE entry_id=? AND player_id=?",
  ).run(incoming, entry, outgoing);
  db.prepare(
    "INSERT INTO roster_changes(entry_id,outgoing,incoming,changed) VALUES(?,?,?,?)",
  ).run(entry, outgoing, incoming, effective);
  audit(db, user, "competition.replace", c.id, { entry, outgoing, incoming });
}
export function fixtureList(db, id) {
  const competition = db
    .prepare("SELECT game,settings FROM competitions WHERE id=?")
    .get(id);
  const game = competition?.game,
    rules = json(competition?.settings);
  const uva = isStagedLeague({ settings: rules });
  const finalRound = aggregateFinalRound(db, id, rules);
  const losersFinal = losersFinalRound(db, id);
  return db
    .prepare(
      "SELECT f.*,m.id AS match_id,m.a_score,m.b_score,m.score,m.outcome,m.forfeit,m.played_at,m.submitted,m.status AS result_status FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided' WHERE f.competition_id=? ORDER BY f.id",
    )
    .all(id)
    .map((f) => {
      const score = f.score ? json(f.score) : null;
      const bestOfKey = fixtureBestOfKey(rules, f, losersFinal);
      return {
        ...f,
        ...(uva ? { window: stagedFixtureWindow({ settings: rules }, f) } : {}),
        forfeit: f.forfeited || f.forfeit,
        bestOf: fixtureBestOf(rules, f, losersFinal),
        bestOfKey,
        bestOfDefault: fixtureBestOf(rules, f, losersFinal, bestOfKey),
        ...(isAggregateFixture(rules, f, finalRound)
          ? { aggregate: true }
          : {}),
        priorLineups: db
          .prepare(
            "SELECT r.entry_id,p.id,p.name,p.photo,p.profile FROM fixture_rosters r JOIN players p ON p.id=r.player_id WHERE fixture_id=? ORDER BY p.id",
          )
          .all(f.id)
          .map(({ profile, ...p }) => ({
            ...p,
            nationalities: profileNationalities(json(profile)),
          })),
        score,
        teams: [score?.teamA, score?.teamB].map((id) => {
          if (!id) return null;
          const team = db
            .prepare("SELECT id,name,code FROM teams WHERE id=?")
            .get(id);
          return team
            ? { ...team, image: catalogImage(db, game, "team", team.code) }
            : null;
        }),
      };
    });
}
export function aggregateFinalRound(db, id, settings) {
  if (!settings?.aggregateRounds?.length || settings.elimination === "double")
    return null;
  return db
    .prepare(
      "SELECT round FROM fixtures WHERE competition_id=? AND stage='final' AND pool='W'",
    )
    .get(id)?.round;
}
export function isAggregateFixture(settings, fixture, finalRound) {
  return !!(
    finalRound &&
    fixture?.pool === "W" &&
    isBracketFixture(fixture) &&
    settings.aggregateRounds.includes(2 ** (finalRound - fixture.round + 1))
  );
}
export function losersFinalRound(db, id) {
  return db.prepare(
    "SELECT MAX(round) AS round FROM fixtures WHERE competition_id=? AND pool='L' AND stage='knockout'",
  ).get(id).round;
}
function fixtureBestOfKey(settings, fixture, losersFinal) {
  if (["league", "group", "tiebreak"].includes(fixture.stage))
    return `${fixture.stage}Round${fixture.round}`;
  if (fixture.pool === "L")
    return fixture.round === losersFinal ? "losersFinal" : `losersRound${fixture.round}`;
  if (fixture.pool === "G") return fixture.conditional ? "grandReset" : "grandFinal";
  if (fixture.pool === "P") return "thirdPlace";
  if (fixture.stage === "knockout") {
    const lane = settings.elimination === "double" ? "winners" : "knockout";
    return `${lane}Round${fixture.round}`;
  }
  return fixture.stage;
}
export function fixtureBestOf(settings, fixture, losersFinal = null, skipKey = null) {
  if (!fixture) return Number(settings.bestOf);
  const overrides = settings.bestOfByStage || {};
  const key = fixtureBestOfKey(settings, fixture, losersFinal);
  const fallback = [
    key,
    ...(key === "losersFinal" ? [`losersRound${fixture.round}`] : []),
    ...(fixture.stage === "knockout" ? [`knockoutRound${fixture.round}`] : []),
    ...(key === "grandReset" ? ["grandFinal"] : []),
    fixture.stage,
  ];
  const selected = fallback.find((candidate) =>
    candidate !== skipKey && overrides[candidate] != null,
  );
  return Number(selected ? overrides[selected] : settings.bestOf);
}
export function settings(body, kind, format) {
  const s = {
    legs: Number(body.legs) || 1,
    elimination: body.elimination || "single",
    thirdPlace: body.thirdPlace === true && body.elimination !== "double",
    groupCount: Number(body.groupCount) || 2,
    advance: Number(body.advance) || 2,
    extraCount: Number(body.extraCount ?? 0),
    extraPlace: Number(body.extraPlace ?? 3),
    extraTieBreaks: body.extraTieBreaks ?? ["difference", "for"],
    playoffs: !!body.playoffs,
    playoffCount: Number(body.playoffCount) || 4,
    seeding: body.seeding || "elo",
    tieBreaks: body.tieBreaks ?? defaultTiebreaks(kind),
    tableColumns: body.tableColumns,
    countNoContestForPct: body.countNoContestForPct === true,
    tieResolution: body.tieResolution || "admin",
    bestOf: Number(body.bestOf) || 3,
    bestOfByStage: body.bestOfByStage || {},
    target: Number(body.target) || 11,
    matchTiebreak: !!body.matchTiebreak,
  };
  assert(
    [1, 2].includes(s.legs) && ["single", "double"].includes(s.elimination),
    "Invalid competition format.",
  );
  const aggregate = body.aggregateRounds ?? [];
  assert(
    Array.isArray(aggregate) &&
      new Set(aggregate).size === aggregate.length &&
      aggregate.every(
        (round) =>
          Number.isInteger(round) && Object.hasOwn(aggregateRounds, round),
      ) &&
      (!aggregate.length || (kind === "fc" && s.elimination === "single")),
    "Choose valid two-leg rounds for single-elimination EA FC.",
  );
  if (aggregate.length) s.aggregateRounds = aggregate;
  assert(
    ["elo", "random", "manual", "preseeded"].includes(s.seeding),
    "Invalid seeding method.",
  );
  integer(s.groupCount, 1, 64);
  integer(s.advance, 1, 128);
  integer(s.extraCount, 0, 64);
  integer(s.extraPlace, 1, 256);
  assert(
    s.extraCount <= s.groupCount,
    "Extra qualifiers cannot exceed the number of groups.",
  );
  assert(
    !s.extraCount || s.extraPlace > s.advance,
    "Extra qualifiers must come from a place below the automatic qualifiers.",
  );
  const keys = Object.keys(statCatalog(kind));
  const validList = (values, allowed) =>
    Array.isArray(values) &&
    values.every((key) => allowed.includes(key)) &&
    new Set(values).size === values.length;
  assert(
    s.tableColumns === undefined || validList(s.tableColumns, keys),
    "Choose valid table columns.",
  );
  assert(
    validList(s.extraTieBreaks, [
      ...keys.filter((key) => key !== "points"),
      "sets_difference",
      "points_difference",
    ]),
    "Choose unique cross-group tiebreaks; head-to-head cannot compare different groups.",
  );
  integer(s.playoffCount, 2, 256);
  assert(
    validList(s.tieBreaks, [
      ...keys,
      "points",
      "head_to_head",
      "sets_difference",
      "points_difference",
    ]),
    "Choose unique tiebreak criteria.",
  );
  assert(
    ["admin", "match"].includes(s.tieResolution),
    "Invalid qualification tie resolution.",
  );
  const lengths =
    kind === "tt"
      ? [1, 3, 5, 7]
      : kind === "tennis" && format === "doubles"
        ? [1, 3]
        : [1, 3, 5];
  assert(lengths.includes(s.bestOf), "Unsupported best-of length.");
  const stageKeys = new Set([
    "league",
    "group",
    "knockout",
    "semifinal",
    "final",
    "thirdPlace",
    "tiebreak",
    "losersFinal",
    "grandFinal",
    "grandReset",
  ]);
  assert(
    s.bestOfByStage &&
      typeof s.bestOfByStage === "object" &&
      !Array.isArray(s.bestOfByStage) &&
      Object.keys(s.bestOfByStage).every((key) =>
        stageKeys.has(key) ||
        /^(?:league|group|knockout|tiebreak|winners|losers)Round[1-9]\d{0,2}$/.test(key),
      ),
    "Choose valid tournament stages for best-of overrides.",
  );
  s.bestOfByStage = Object.fromEntries(
    Object.entries(s.bestOfByStage).map(([key, value]) => {
      const length = Number(value);
      assert(lengths.includes(length), "Unsupported stage best-of length.");
      if (kind === "pickleball") validatePickleballFormat(length, s.target);
      return [key, length];
    }),
  );
  if (kind === "pickleball") validatePickleballFormat(s.bestOf, s.target);
  else assert([11, 21].includes(s.target), "Choose games to 11 or 21.");
  return s;
}
export function addEntry(db, c, ids, seed) {
  assert(
    ["registration", "closed"].includes(c.state),
    "The draw has already started.",
  );
  assert(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= (c.format === "doubles" ? 2 : 1),
    "Invalid entry.",
  );
  ids = ids.map((x) => integer(x, 1));
  assert(
    new Set(ids).size === ids.length,
    "A player cannot partner with themselves.",
  );
  for (const id of ids) {
    assert(
      db.prepare("SELECT 1 FROM players WHERE id=?").get(id),
      "Player not found.",
    );
    assert(
      !db
        .prepare(
          "SELECT 1 FROM entrant_players WHERE competition_id=? AND player_id=?",
        )
        .get(c.id, id),
      "This player is already entered.",
    );
  }
  const entry = Number(
    db
      .prepare("INSERT INTO entrants(competition_id,seed) VALUES(?,?)")
      .run(c.id, seed == null ? null : integer(seed, 1, 10000)).lastInsertRowid,
  );
  for (const id of ids)
    db.prepare("INSERT INTO entrant_players VALUES(?,?,?)").run(
      entry,
      c.id,
      id,
    );
  return entry;
}
function fixture(db, c, stage, pool, round, label, a, b, conditional = 0) {
  const ref = (x) =>
    typeof x === "object" && x !== null ? JSON.stringify(x) : null;
  const id = Number(
    db
      .prepare(
        "INSERT INTO fixtures(competition_id,stage,pool,round,label,a,b,source_a,source_b,conditional) VALUES(?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        c.id,
        stage,
        pool,
        round,
        label,
        ref(a) ? null : (a ?? null),
        ref(b) ? null : (b ?? null),
        ref(a),
        ref(b),
        conditional,
      ).lastInsertRowid,
  );
  for (const x of [a, b])
    if (x && typeof x === "object")
      db.prepare("INSERT OR IGNORE INTO dependencies VALUES(?,?)").run(
        x.fixture,
        id,
      );
  return id;
}
const win = (id) => ({ fixture: id, outcome: "winner" }),
  lose = (id) => ({ fixture: id, outcome: "loser" });
function stagedPlayoffBracket(db, c, seeds, overallOrder, now) {
  function playBracket(entries, startRound, conference = "") {
    if (entries.length === 1) return { winner: entries[0], round: startRound };
    let size = 1;
    while (size < entries.length) size *= 2;
    let slots = bracketSeedOrder(size).map((seed) => entries[seed - 1]);
    let round = startRound;
    while (slots.length > 1) {
      const next = [];
      for (let index = 0; index < slots.length; index += 2) {
        const a = slots[index], b = slots[index + 1];
        if (!a || !b) {
          next.push(a || b);
          continue;
        }
        const final = slots.length === 2;
        const stage = final ? conference ? "semifinal" : "final" : "knockout";
        const label = conference
          ? conference + (final ? " · Final" : ` · Round ${round}`)
          : final ? "Championship" : `Round ${round}`;
        next.push(win(fixture(db, c, stage, "W", round, label, a, b)));
      }
      slots = next;
      round++;
    }
    return { winner: slots[0], round };
  }

  if (c.settings.conferenceLayout.calendar.playoffMode === "combined") {
    playBracket(overallOrder, 1);
    c.settings.publishedPlayoffSeeds = [overallOrder];
  } else {
    const finalists = seeds.map((entries, index) =>
      playBracket(entries, 1, c.settings.conferenceLayout.conferences[index].name));
    playBracket(finalists.map((finalist) => finalist.winner),
      Math.max(...finalists.map((finalist) => finalist.round)));
    c.settings.publishedPlayoffSeeds = seeds;
  }
  c.settings.playoffSeedsPublished = now;
  db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
  const qualified = new Set(c.settings.publishedPlayoffSeeds.flat());
  const players = entries(db, c.id).filter((entry) => qualified.has(entry.id))
    .flatMap((entry) => entry.players.map((player) => player.id));
  notify(db, c.game, players, "competition", c.name + " · playoff seeds are published",
    `/competition.html?game=${c.game}&id=${c.id}`);
}

export function avoidGroupRematches(ids, tables, c) {
  if (c.kind !== "groups" || Object.keys(tables).length < 2) return ids;
  let size = 2,
    positions = [1, 2];
  while (size < ids.length) size *= 2;
  for (let n = 4; n <= size; n *= 2)
    positions = positions.flatMap((x) => [x, n + 1 - x]);
  const group = new Map(
    Object.entries(tables).flatMap(([pool, rows]) =>
      rows.map((r) => [r.entry, pool]),
    ),
  );
  const left = [],
    right = [];
  for (let i = 0; i < size; i += 2) {
    left.push(ids[positions[i] - 1] ?? null);
    right.push(ids[positions[i + 1] - 1] ?? null);
  }
  const assigned = new Map();
  function assign(i, seen) {
    const choices = right
      .map((_, j) => j)
      .sort((a, b) => Math.abs(a - i) - Math.abs(b - i));
    for (const j of choices) {
      if (
        seen.has(j) ||
        (left[i] && right[j] && group.get(left[i]) === group.get(right[j]))
      )
        continue;
      seen.add(j);
      if (!assigned.has(j) || assign(assigned.get(j), seen)) {
        assigned.set(j, i);
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i < left.length; i++)
    assert(
      assign(i, new Set()),
      "This qualifier mix cannot avoid same-group first-round matches. Adjust the qualification rules.",
    );
  const reordered = [...ids];
  for (const [j, i] of assigned) reordered[positions[i * 2 + 1] - 1] = right[j];
  return reordered;
}
function bracket(db, c, ids) {
  let size = 2;
  while (size < ids.length) size *= 2;
  const positions = bracketSeedOrder(size);
  let round = 1,
    prev = [],
    winners = [];
  for (let i = 0; i < size; i += 2)
    prev.push(
      fixture(
        db,
        c,
        size === 2 ? "final" : size === 4 ? "semifinal" : "knockout",
        "W",
        round,
        `W${round}.${i / 2 + 1}`,
        ids[positions[i] - 1] || null,
        ids[positions[i + 1] - 1] || null,
      ),
    );
  winners.push(prev);
  while (prev.length > 1) {
    round++;
    const next = [];
    for (let i = 0; i < prev.length; i += 2)
      next.push(
        fixture(
          db,
          c,
          prev.length === 2
            ? "final"
            : prev.length === 4
              ? "semifinal"
              : "knockout",
          "W",
          round,
          `W${round}.${i / 2 + 1}`,
          win(prev[i]),
          win(prev[i + 1]),
        ),
      );
    prev = next;
    winners.push(prev);
  }
  if (c.settings.elimination === "double") {
    let lower = [];
    let lr = 1;
    if (size === 2) lower = [lose(winners[0][0])];
    else {
      for (let i = 0; i < winners[0].length; i += 2)
        lower.push(
          win(
            fixture(
              db,
              c,
              "knockout",
              "L",
              lr,
              `L${lr}.${i / 2 + 1}`,
              lose(winners[0][i]),
              lose(winners[0][i + 1]),
            ),
          ),
        );
      for (let r = 1; r < winners.length; r++) {
        lr++;
        lower = lower.map((x, i) =>
          win(
            fixture(
              db,
              c,
              "knockout",
              "L",
              lr,
              `L${lr}.${i + 1}`,
              x,
              lose(winners[r][winners[r].length - 1 - i]),
            ),
          ),
        );
        if (r < winners.length - 1) {
          lr++;
          const reduced = [];
          for (let i = 0; i < lower.length; i += 2)
            reduced.push(
              win(
                fixture(
                  db,
                  c,
                  "knockout",
                  "L",
                  lr,
                  `L${lr}.${i / 2 + 1}`,
                  lower[i],
                  lower[i + 1],
                ),
              ),
            );
          lower = reduced;
        }
      }
    }
    const grand = fixture(
      db,
      c,
      "final",
      "G",
      lr + 1,
      "Grand final",
      win(prev[0]),
      lower[0],
    );
    fixture(
      db,
      c,
      "final",
      "G",
      lr + 2,
      "Grand final reset",
      win(grand),
      lose(grand),
      1,
    );
  } else if (c.settings.thirdPlace && ids.filter(Boolean).length >= 4) {
    const [left, right] = winners.at(-2);
    fixture(
      db,
      c,
      "final",
      "P",
      round,
      "Third-place match",
      lose(left),
      lose(right),
    );
  }
}
export function validateGroupAssignments(c, groups, ids, complete = false) {
  assert(Array.isArray(groups) && groups.length === c.settings.groupCount &&
    groups.every(Array.isArray), "Save assignments for the current number of groups.");
  const eligible = new Set(ids);
  const assigned = new Set();
  for (const group of groups) {
    for (const id of group) {
      assert(eligible.has(id) && !assigned.has(id),
        "Assign each current entrant to at most one group.");
      assigned.add(id);
    }
  }
  if (complete) {
    assert(assigned.size === eligible.size, "Assign every entrant to a group before generating the draw.");
    const smallest = Math.min(...groups.map((group) => group.length));
    assert(smallest >= 2, "Every group needs at least two entries.");
    assert(c.settings.advance <= smallest, "Too many qualifiers for the smallest group.");
    assert(!c.settings.extraCount || c.settings.extraPlace <= smallest,
      "Every group must contain the selected extra-qualifier finishing position.");
  }
}
function league(db, c, ids, pool = "") {
  let list = [...ids];
  if (list.length % 2) list.push(null);
  const base = [...list];
  for (let leg = 0; leg < c.settings.legs; leg++) {
    list = [...base];
    for (let r = 0; r < list.length - 1; r++) {
      for (let i = 0; i < list.length / 2; i++) {
        let a = list[i],
          b = list[list.length - 1 - i];
        if (leg % 2) [a, b] = [b, a];
        if (a && b)
          fixture(
            db,
            c,
            pool ? "group" : "league",
            pool,
            r + 1 + leg * (list.length - 1),
            `Round ${r + 1 + leg * (list.length - 1)}`,
            a,
            b,
          );
      }
      list = [list[0], list.at(-1), ...list.slice(1, -1)];
    }
  }
}
export function draw(db, c, user) {
  assert(
    organizer(db, user, c),
    "Only the organizer or an admin can generate this draw.",
    403,
  );
  assert(
    ["registration", "closed"].includes(c.state),
    "The draw has already been generated.",
  );
  if (c.enrollment !== "selected" && c.state === "registration")
    assert(
      Date.now() >= (c.deadline || Infinity),
      "Close registration before generating the draw.",
    );
  let es = entries(db, c.id).filter((e) => !e.withdrawn);
  assert(
    es.length >= 2 && es.length <= 256,
    "Choose between 2 and 256 entries.",
  );
  assert(
    es.every((e) => e.players.length === (c.format === "doubles" ? 2 : 1)),
    "Pair all doubles entries before generating the draw.",
  );
  if (c.settings.seeding === "elo")
    es.sort((a, b) => {
      const rating = (e) =>
        e.players.reduce(
          (sum, p) =>
            sum +
            (db
              .prepare(
                "SELECT elo FROM ratings WHERE game=? AND format=? AND player_id=?",
              )
              .get(c.game, c.format, p.id)?.elo ?? 1000),
          0,
        ) / e.players.length;
      return rating(b) - rating(a) || a.id - b.id;
    });
  if (c.settings.seeding === "random")
    for (let i = es.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [es[i], es[j]] = [es[j], es[i]];
    }
  if (c.settings.seeding === "preseeded")
    assert(
      es.every((e) => e.seed > 0) &&
        new Set(es.map((e) => e.seed)).size === es.length,
      "Assign a unique positive seed to every entry.",
    );
  es.forEach((e, i) =>
    db.prepare("UPDATE entrants SET seed=? WHERE id=?").run(i + 1, e.id),
  );
  const ids = es.map((e) => e.id);
  if (c.kind === "league" && c.settings.conferenceLayout) {
    const layout = c.settings.conferenceLayout;
    validateConferences(layout, ids);
    const uva = isStagedLeague(c);
    if (uva) validateStagedLayout(layout);
    for (const f of uva ? stagedSchedule(layout) : conferenceSchedule(layout)) {
      const id = fixture(
        db,
        c,
        "league",
        "",
        f.round,
        uva ? f.label : `Round ${f.round} · ${f.category}`,
        f.a,
        f.b,
      );
      if (uva && !f.a) db.prepare("UPDATE fixtures SET status='unreleased' WHERE id=?").run(id);
      if (f.slot) db.prepare("UPDATE fixtures SET slot=?,session_round=? WHERE id=?")
        .run(JSON.stringify(f.slot), f.sessionRound ?? null, id);
    }
  } else if (c.kind === "league") league(db, c, ids);
  else if (c.kind === "groups") {
    const buckets = c.settings.groupAssignments ??
      Array.from({ length: c.settings.groupCount }, () => []);
    if (!c.settings.groupAssignments) {
      ids.forEach((id, i) => {
        const row = Math.floor(i / buckets.length),
          col = i % buckets.length;
        buckets[row % 2 ? buckets.length - 1 - col : col].push(id);
      });
    }
    validateGroupAssignments(c, buckets, ids, true);
    buckets.forEach((ids, i) => league(db, c, ids, groupLabel(i)));
  } else bracket(db, c, ids);
  db.prepare("UPDATE competitions SET state='active' WHERE id=?").run(c.id);
  audit(db, user, "competition.draw", c.id);
  notify(
    db,
    c.game,
    es.flatMap((e) => e.players.map((p) => p.id)),
    "competition",
    c.name + " draw is ready",
    `/competition.html?game=${c.game}&id=${c.id}`,
  );
  progress(db, c);
}
export const qualificationCount = (c) =>
  c.kind === "groups"
    ? c.settings.advance
    : c.settings.playoffs
      ? c.settings.playoffCount
      : 1;
export function finalQualificationChanges(c, fixtures, plan) {
  const prelim = fixtures.filter((f) => ["league", "group"].includes(f.stage));
  if (!(c.kind === "groups" || c.settings.playoffs) || !prelim.length ||
    prelim.some((f) => f.status !== "completed")) return null;
  if (plan.pending.length) return null;
  return qualificationChanges(plan.selected, fixtures);
}
export function standings(
  db,
  c,
  pool = "",
  onlyFixtures = null,
  before = null,
  includeAllEntries = false,
) {
  const fs = db
    .prepare(
      "SELECT f.*,m.id AS match_id,m.submitted,m.played_at,m.status AS match_status,m.score,m.a_score,m.b_score,m.outcome,m.forfeit FROM fixtures f LEFT JOIN matches m ON m.fixture_id=f.id AND m.status<>'voided' WHERE f.competition_id=? AND f.pool=? AND f.stage IN('league','group','tiebreak')",
    )
    .all(c.id, pool)
    .filter((f) =>
      onlyFixtures ? onlyFixtures.includes(f.id) : f.stage !== "tiebreak",
    );
  const ids = new Set(fs.flatMap((f) => [f.a, f.b]).filter(Boolean));
  const rosters = new Map(entries(db, c.id).map((e) => [e.id, e]));
  if (includeAllEntries) for (const id of rosters.keys()) ids.add(id);
  const cutoff = before && (before.played_at ?? before.submitted);
  const earlierMatchIds = before?.id != null
    ? new Set(db.prepare(`SELECT id FROM match_chronology WHERE position <
        (SELECT position FROM match_chronology WHERE id=?)`).all(before.id).map((row) => row.id))
    : null;
  const rows = [...ids].map((id) => {
    const roster = rosters.get(id);
    const players = roster.players.slice();
    if (before) {
      for (const change of [...roster.changes].reverse()) {
        if (change.changed < cutoff || (change.changed === cutoff && before.id != null)) continue;
        const i = players.findIndex((p) => p.id === change.incoming_id);
        if (i < 0) continue;
        const prior = db
          .prepare("SELECT id,name,photo,profile FROM players WHERE id=?")
          .get(change.outgoing_id);
        players[i] = {
          id: prior.id,
          name: prior.name,
          photo: prior.photo,
          nationalities: profileNationalities(json(prior.profile)),
        };
      }
    }
    const seatHistory = [
      ...roster.changes.map((h) => ({
        ...h,
        type: "transfer",
        time: h.changed,
      })),
      ...roster.substitutes.map((h) => ({
        ...h,
        type: "substitute",
        time: h.played_at || h.scheduled || h.assigned,
      })),
    ]
      .filter((h) => !before || h.time < cutoff)
      .sort((a, b) => b.time - a.time);
    return {
      entry: id,
      players,
      seatHistory,
      ...(isStagedLeague(c) ? { withdrawn: Boolean(roster.withdrawn) } : {}),
      played: 0,
      w: 0,
      d: 0,
      l: 0,
      for: 0,
      against: 0,
      sets_difference: 0,
      points_difference: 0,
      points_for: 0,
      points_against: 0,
      head_to_head: 0,
      points: 0,
    };
  });
  const by = new Map(rows.map((r) => [r.entry, r]));
  const completed = fs.filter((f) => {
    if (f.status !== "completed") return false;
    if (f.no_contest)
      return (
        c.settings.countNoContestForPct &&
        (!before || (f.scheduled && f.scheduled < cutoff))
      );
    return !before || (f.match_status === "accepted" && (earlierMatchIds
      ? earlierMatchIds.has(f.match_id)
      : (f.played_at ?? f.submitted) < cutoff));
  });
  for (const f of completed) {
    const a = by.get(f.a),
      b = by.get(f.b);
    if (!a || !b) continue;
    a.played++;
    b.played++;
    if (f.no_contest) {
      a.nc = (a.nc || 0) + 1;
      b.nc = (b.nc || 0) + 1;
      continue;
    }
    // A double forfeit is a loss for both teams with no points scored.
    if (f.double_forfeit) {
      a.l++;
      b.l++;
      continue;
    }
    const winner = standingsWinner(f);
    if (winner === f.a) {
      a.w++;
      b.l++;
    } else if (winner === f.b) {
      b.w++;
      a.l++;
    } else {
      a.d++;
      b.d++;
    }
    a.for += f.a_score || 0;
    a.against += f.b_score || 0;
    b.for += f.b_score || 0;
    b.against += f.a_score || 0;
    const score = json(f.score);
    for (const game of score.games || []) {
      // A deciding tennis match tiebreak contributes one game to its winner.
      const left = game.matchTiebreak ? Number(game.a > game.b) : game.a;
      const right = game.matchTiebreak ? Number(game.b > game.a) : game.b;
      a.points_for += left;
      a.points_against += right;
      b.points_for += right;
      b.points_against += left;
    }
    a.points_difference = a.points_for - a.points_against;
    b.points_difference = b.points_for - b.points_against;
  }
  // EA FC and Madden record one score per side and allow draws or ties.
  const scored = isTeamKind(
    db.prepare("SELECT kind FROM games WHERE slug=?").get(c.game).kind,
  );
  return rankTable(rows, completed, c.settings.tieBreaks, scored, null, isStagedLeague(c));
}
function qualificationDecisions(db, id) {
  return Object.fromEntries(db.prepare("SELECT pool,entries FROM qualifications WHERE competition_id=?")
    .all(id).map((row) => [row.pool, json(row.entries, [])]));
}

// Gameweek 7 is drawn once the bye week closes and every earlier game is settled.
function sessionRelease(db, c, fixtures, now) {
  const slots = fixtures.filter((f) => f.status === "unreleased" && f.session_round);
  if (!slots.length) return null;
  const calendar = stagedCalendar(c);
  const bye = calendar.weeks.find((week) => week.kind === "makeup");
  if (now < bye.closes) return null;
  const earlier = fixtures.filter((f) => f.stage === "league" && !f.session_round);
  if (earlier.some((f) => f.status !== "completed")) return null;
  const rows = standings(db, c, "", earlier.map((f) => f.id), null, true);
  const pct = new Map(rows.map((row) => [row.entry, row.pct]));
  const ranks = c.settings.divisionRanks;
  const duo = (conference, n) => [ranks[conference][0][n - 1], ranks[conference][1][n - 1]];
  const value = (conference) => [1, 2, 3, 4, 5].map((n) => duo(conference, n).reduce((sum, id) => sum + pct.get(id), 0) / 2);
  const minorFor = drawSessionDuos(value(0), value(1), pairSwissTeams);
  return {
    slots,
    pairs: slots.map((f) => {
      const slot = json(f.slot);
      const sides = [...duo(0, slot.duo), ...duo(1, minorFor[slot.duo - 1])];
      return slot.sides.map((side) => sides["ABCD".indexOf(side)]);
    }),
    session: minorFor,
    notice: "Gameweek 7 draw and court sheet are published",
  };
}

export function assignSessionCourts(db, c) {
  const fixtures = db.prepare("SELECT id,session_round FROM fixtures WHERE competition_id=? AND session_round IS NOT NULL").all(c.id);
  const update = db.prepare("UPDATE fixtures SET wave=?,court=? WHERE id=?");
  for (const { id, wave, court } of sessionCourts(fixtures, c.settings.sessionCourts ?? DEFAULT_COURTS)) update.run(wave, court, id);
}

// Gameweeks 2-6 depend only on the Gameweek 1 rank in each division.
function rotationRelease(db, c, fixtures, decisions, now) {
  const slots = fixtures.filter((f) => f.status === "unreleased" && isGroupSlot(json(f.slot)));
  if (!slots.length) return sessionRelease(db, c, fixtures, now);
  const opening = fixtures.filter((f) => f.stage === "league" && f.round === 1);
  if (opening.some((f) => f.status !== "completed")) return null;
  const rows = standings(db, c, "", opening.map((f) => f.id), null, true);
  const pending = [], ranks = [];
  for (const [i, conference] of c.settings.conferenceLayout.conferences.entries()) {
    ranks.push(conference.divisions.map((division, j) => {
      const ranked = orderTiedRows(scopedStandings(rows, division.entries), `@gw1-rank-${i}-${j}`,
        `${conference.name} ${division.name} · Gameweek 1 rank`, decisions);
      if (ranked.pending) pending.push(ranked.pending);
      return ranked.rows?.map((row) => row.entry);
    }));
  }
  if (pending.length) return { pending };
  const team = ([conference, division, rank]) => ranks[conference][division][rank - 1];
  return {
    slots,
    pairs: slots.map((f) => {
      const slot = json(f.slot);
      return [team(slot.a), team(slot.b)];
    }),
    ranks,
    notice: "Gameweek 2–6 groups are published",
  };
}

function swissRelease(db, c, fixtures, decisions, now) {
  if (isRotationLeague(c)) return rotationRelease(db, c, fixtures, decisions, now);
  const slots = fixtures.filter((f) => f.status === "unreleased");
  if (!slots.length) return null;
  const round = slots[0].round;
  if (now < stagedCalendar(c).weeks[round - 1].opens) return null;
  const earlier = fixtures.filter((f) => f.stage === "league" && f.round < round);
  if (earlier.some((f) => f.status !== "completed")) return null;
  const rows = standings(db, c, "", earlier.map((f) => f.id), null, true);
  const layout = c.settings.conferenceLayout;
  const elo = layout.calendar.swissOrder === "elo";
  const ratings = elo ? new Map(db.prepare(`SELECT ep.entry_id, AVG(COALESCE(r.elo,1000)) rating
    FROM entrant_players ep LEFT JOIN ratings r ON r.player_id=ep.player_id AND r.game=? AND r.format=?
    WHERE ep.competition_id=? GROUP BY ep.entry_id`).all(c.game, c.format, c.id).map((row) => [row.entry_id, row.rating])) : null;
  const rankings = layout.conferences.map((conference, index) => {
    const scoped = scopedStandings(rows, conference.divisions.flatMap((division) => division.entries));
    if (elo) {
      const ranked = scoped.map((row) => ({ ...row, pairingValue: ratings.get(row.entry) ?? 1000 }));
      return { rows: ranked.sort((a, b) => b.pairingValue - a.pairingValue) };
    }
    return orderTiedRows(scoped.map((row) => ({ ...row, pairingValue: row.pct })),
      `@swiss-${round}-${index}`, `${conference.name} · Swiss seeding`, decisions);
  });
  const pending = rankings.flatMap((ranking) => ranking.pending ? [ranking.pending] : []);
  if (pending.length) return { pending };
  const kinds = stagedCalendar(c).weeks;
  const previous = earlier.filter((f) => kinds[f.round - 1].kind === "swiss");
  return {
    slots: slots.filter((f) => f.round === round),
    pairs: pairSwissTeams(rankings[0].rows, rankings[1].rows, previous),
  };
}

export function advanceStagedLeagues(db, now = Date.now()) {
  const leagues = db.prepare(`SELECT id FROM competitions WHERE state='active'
    AND json_extract(settings,'$.conferenceLayout.preset')=?`).all(STAGED_LEAGUE);
  // One league that cannot advance must not hold up the others.
  const failed = [];
  for (const { id } of leagues) {
    try {
      db.transaction(() => progress(db, getCompetition(db, id), now))();
    } catch (error) {
      failed.push({ id, error });
    }
  }
  for (const { id, error } of failed) console.error(`Staged league ${id} could not advance:`, error.message);
  return failed;
}

export function progress(db, c, now = Date.now()) {
  const latest = new Map((c.settings.tieRounds || []).map((r) => [r.pool, r]));
  for (const [pool, r] of latest) {
    const fs = r.fixtures.map((id) =>
      db.prepare("SELECT * FROM fixtures WHERE id=?").get(id),
    );
    if (fs.every((f) => f?.status === "completed")) {
      const rows = standings(db, c, pool, r.fixtures),
        places = r.count - r.guaranteed.length;
      if (rows.length >= places && !rows[places]?.tiedWithPrevious) {
        const chosen = [
          ...r.guaranteed,
          ...rows.slice(0, places).map((x) => x.entry),
        ];
        db.prepare(
          "INSERT OR IGNORE INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)",
        ).run(
          c.id,
          pool,
          JSON.stringify(chosen),
          "Additional qualification round",
          c.owner,
          Date.now(),
        );
      }
    }
  }

  // Resolve a directed fixture graph; each pass can only move waiting nodes forward.
  for (let pass = 0; pass < 30; pass++) {
    let changed = false;
    for (const f of db
      .prepare(
        "SELECT * FROM fixtures WHERE competition_id=? AND status='waiting' ORDER BY id",
      )
      .all(c.id)) {
      const resolve = (value, source) => {
        if (!source) return { ready: true, value };
        const ref = json(source);
        const p = db
          .prepare("SELECT * FROM fixtures WHERE id=?")
          .get(ref.fixture);
        return {
          ready: ["completed", "bye", "cancelled"].includes(p.status),
          value: p[ref.outcome],
          parent: p,
        };
      };
      const a = resolve(f.a, f.source_a),
        b = resolve(f.b, f.source_b);
      if (!a.ready || !b.ready) continue;
      if (f.conditional && a.parent?.winner !== a.parent?.b) {
        db.prepare("UPDATE fixtures SET status='cancelled' WHERE id=?").run(
          f.id,
        );
        changed = true;
        continue;
      }
      const bye = !a.value || !b.value;
      db.prepare(
        "UPDATE fixtures SET a=?,b=?,status=?,winner=? WHERE id=?",
      ).run(
        a.value || null,
        b.value || null,
        bye ? "bye" : "ready",
        bye ? a.value || b.value || null : null,
        f.id,
      );
      changed = true;
    }
    if (!changed) break;
  }
  const fs = db
    .prepare("SELECT * FROM fixtures WHERE competition_id=? ORDER BY id")
    .all(c.id);
  if (isStagedLeague(c)) {
    const swiss = swissRelease(db, c, fs, qualificationDecisions(db, c.id), now);
    if (swiss?.pairs) {
      assert(swiss.pairs.length === swiss.slots.length, "Could not pair every Swiss entrant.");
      const update = db.prepare("UPDATE fixtures SET a=?,b=?,status='ready' WHERE id=? AND status='unreleased'");
      swiss.slots.forEach((slot, index) => update.run(...swiss.pairs[index], slot.id));
      audit(db, null, "competition.swiss-release", c.id, { round: swiss.slots[0].round });
      if (swiss.ranks) {
        c.settings.divisionRanks = swiss.ranks;
        db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
      }
      if (swiss.session) {
        c.settings.sessionDraw = swiss.session;
        db.prepare("UPDATE competitions SET settings=? WHERE id=?").run(JSON.stringify(c.settings), c.id);
        assignSessionCourts(db, c);
      }
      const players = entries(db, c.id).flatMap((entry) => entry.players.map((player) => player.id));
      notify(db, c.game, players, "competition", c.name + " · " + (swiss.notice ?? swiss.slots[0].label + " pairings are published"),
        `/competition.html?game=${c.game}&id=${c.id}`);
    }
  }
  const prelim = fs.filter((f) => ["league", "group"].includes(f.stage));
  const knockout = fs.filter(
    (f) => !["league", "group", "tiebreak"].includes(f.stage),
  );
  if (
    prelim.length &&
    prelim.every((f) => f.status === "completed") &&
    !knockout.length &&
    (c.kind === "groups" || c.settings.playoffs)
  ) {
    const pools = [...new Set(prelim.map((f) => f.pool))];
    const tables = Object.fromEntries(
      pools.map((pool) => [pool, standings(db, c, pool)]),
    );
    for (const rows of Object.values(tables))
      assert(
        qualificationCount(c) <= rows.length,
        "Qualifier count exceeds entries.",
      );
    const decisions = qualificationDecisions(db, c.id);
    const plan = qualificationPlan(c, tables, decisions);
    if (!plan.pending.length && (!isStagedLeague(c) || plan.selected.length === c.settings.playoffCount)) {
      const before = Math.max(...fs.map((f) => f.id));
      if (isStagedLeague(c)) stagedPlayoffBracket(db, c, plan.conferenceSeeds, plan.combinedSeeds, now);
      else bracket(db, c, plan.conferenceSeeds
        ? conferenceBracketSeeds(plan.conferenceSeeds)
        : avoidGroupRematches(plan.selected, tables, c));
      const children = db
        .prepare("SELECT id FROM fixtures WHERE competition_id=? AND id>?")
        .all(c.id, before);
      for (const p of fs.filter((f) =>
        ["league", "group", "tiebreak"].includes(f.stage),
      ))
        for (const child of children)
          db.prepare("INSERT OR IGNORE INTO dependencies VALUES(?,?)").run(
            p.id,
            child.id,
          );
      return progress(db, c, now);
    }
  }
  const all = db
    .prepare("SELECT * FROM fixtures WHERE competition_id=? ORDER BY id")
    .all(c.id);
  if (
    all.length &&
    all.every((f) => ["completed", "bye", "cancelled"].includes(f.status))
  ) {
    if (c.kind === "league" && !c.settings.playoffs) {
      const rows = standings(db, c),
        decision = db
          .prepare(
            "SELECT entries FROM qualifications WHERE competition_id=? AND pool=?",
          )
          .get(c.id, "");
      if (!rows[1]?.tiedWithPrevious || decision)
        db.prepare(
          "UPDATE competitions SET state='completed',champion=? WHERE id=?",
        ).run(
          decision ? json(decision.entries, [])[0] : rows[0]?.entry || null,
          c.id,
        );
    } else if (
      all.some((f) => !["league", "group", "tiebreak"].includes(f.stage))
    ) {
      const final = all
        .filter(
          (f) =>
            f.status !== "cancelled" &&
            f.pool !== "P" &&
            !["league", "group", "tiebreak"].includes(f.stage),
        )
        .at(-1);
      db.prepare(
        "UPDATE competitions SET state='completed',champion=? WHERE id=?",
      ).run(final.winner, c.id);
    }
  }
}
export function locked(db, fixtureId) {
  if (!fixtureId) return false;
  return !!db
    .prepare(
      `WITH RECURSIVE descendants(id) AS (
        SELECT child FROM dependencies WHERE parent=?
        UNION SELECT d.child FROM dependencies d JOIN descendants s ON d.parent=s.id
      )
      SELECT 1 FROM descendants d JOIN fixtures f ON f.id=d.id
      WHERE f.forfeited=1 OR EXISTS(
        SELECT 1 FROM matches m WHERE m.fixture_id=d.id AND m.status<>'voided'
      ) LIMIT 1`,
    )
    .get(fixtureId);
}
function effectiveWithdrawalDate(fixtures, entry, recordedAt, withdrawalAwards) {
  let lastPlayed = 0;
  const datedForfeits = [];
  for (const fixture of fixtures) {
    if (
      fixture.status !== "completed" ||
      fixture.no_contest ||
      (fixture.a !== entry && fixture.b !== entry)
    ) {
      continue;
    }

    const datedAt = fixture.played_at ?? fixture.scheduled;
    if (!fixture.forfeit && fixture.match_id) {
      lastPlayed = Math.max(lastPlayed, datedAt ?? fixture.submitted ?? 0);
    } else if (
      fixture.forfeit &&
      fixture.loser === entry &&
      datedAt != null &&
      (recordedAt == null || datedAt <= recordedAt) &&
      !withdrawalAwards.has(fixture.id)
    ) {
      datedForfeits.push(datedAt);
    }
  }
  // A run of dated forfeits after the last played match can establish when
  // the seat stopped playing. Administrative awards do not date that run.
  const finalRun = datedForfeits.filter((date) => date > lastPlayed);
  return finalRun.length >= 2 ? Math.min(...finalRun) : recordedAt;
}
export function serializeCompetition(db, c) {
  const es = entries(db, c.id),
    fs = fixtureList(db, c.id);
  const pools = [
    ...new Set(
      fs
        .filter((f) => ["league", "group"].includes(f.stage))
        .map((f) => f.pool),
    ),
  ];
  const tables = Object.fromEntries(
    pools.map((pool) => [pool, standings(db, c, pool)]),
  );
  const decisions = qualificationDecisions(db, c.id);
  const prelim = fs.filter((f) => ["league", "group"].includes(f.stage));
  const plan = qualificationPlan(c, tables, decisions);
  const prelimComplete =
    prelim.length > 0 && prelim.every((f) => f.status === "completed");
  const standingsPlan = c.settings.conferenceLayout?.playoffSeeds
    ? qualificationPlan(c, tables, decisions, { useFixedSeeds: false })
    : plan;
  const regularSeasonQualifiers =
    c.kind === "league" && c.settings.playoffs && prelimComplete
      ? standingsPlan.selected
      : null;
  const hasWithdrawals = es.some((entry) => entry.withdrawn);
  const withdrawals = hasWithdrawals
    ? new Map(
        db
          .prepare(
            "SELECT detail,created FROM audit WHERE action='competition.withdraw' AND subject=? ORDER BY id",
          )
          .all(String(c.id))
          .map(({ detail, created }) => [json(detail)?.entry, created]),
      )
    : new Map();
  const withdrawalAwards = hasWithdrawals
    ? new Set(
        db.prepare(
          "SELECT w.fixture_id FROM withdrawal_awards w JOIN fixtures f ON f.id=w.fixture_id WHERE f.competition_id=?",
        ).all(c.id).map((award) => award.fixture_id),
      )
    : new Set();
  return {
    ...c,
    organizers: db
      .prepare(
        "SELECT p.id,p.name,p.photo FROM accounts a JOIN players p ON p.id=a.player_id WHERE a.id=?",
      )
      .all(c.owner),
    qualifications: decisions,
    extraStandings: crossGroupTable(
      Object.entries(tables)
        .map(([pool, rows]) => {
          const chosen = decisions["@place:" + pool]?.[0];
          const candidate = chosen
            ? rows.find((row) => row.entry === chosen)
            : rows[(c.settings.extraPlace || 3) - 1];
          return candidate ? { ...candidate, pool } : null;
        })
        .filter(Boolean),
      { extraTieBreaks: c.settings.extraTieBreaks || ["difference", "for"] },
    ),
    qualificationPending: prelimComplete ? plan.pending
      : isStagedLeague(c) ? swissRelease(db, c, fs, decisions, Date.now())?.pending || [] : [],
    ...(isStagedLeague(c) ? {
      leagueCalendar: {
        ...stagedCalendar(c),
        swissAwaiting: [...new Set(fs.filter((f) => f.status === "unreleased").map((f) => f.round))],
        ...(isRotationLeague(c) ? { session: {
          day: stagedCalendar(c).weeks.at(-1).opens,
          rain: Boolean(c.settings.useSessionRainDate),
          rainLabel: c.settings.conferenceLayout.calendar.sessionRainDay,
          courts: c.settings.sessionCourts ?? DEFAULT_COURTS,
          start: c.settings.sessionStart ?? null,
        } } : {}),
        overdue: fs.filter((f) => f.stage === "league" && f.status === "ready" &&
          Date.now() >= stagedFixtureWindow(c, f).closes).length,
        qualificationShortfall: prelimComplete && !plan.pending.length && plan.selected.length < c.settings.playoffCount,
        ...(c.settings.playoffSeedsPublished ? {
          attendanceCloses: Math.min(c.settings.playoffSeedsPublished + 86400000, stagedCalendar(c).playoffs.opens),
        } : {}),
      },
    } : {}),
    regularSeasonQualifiers,
    qualificationChanges: finalQualificationChanges(c, fs, standingsPlan),
    entries: es.map((entry) => {
      if (!entry.withdrawn) return entry;
      const withdrawalRecordedAt = withdrawals.get(entry.id) ?? null;
      return {
        ...entry,
        withdrawnAt: effectiveWithdrawalDate(
          fs, entry.id, withdrawalRecordedAt, withdrawalAwards,
        ),
        withdrawalRecordedAt,
      };
    }),
    fixtures: fs,
    standings: tables,
    players: es.reduce((n, e) => n + e.players.length, 0),
  };
}

function rosterChangesFor(viewer, changes) {
  return changes.map((change) => ({
    ...change,
    outgoing: playerNameFor(viewer, change.outgoing),
    incoming: playerNameFor(viewer, change.incoming),
  }));
}

export function standingsNamesFor(viewer, rows) {
  if (viewer?.approved) return rows;
  return rows.map((row) => ({
    ...row,
    players: row.players.map((player) => playerFor(viewer, player)),
    seatHistory: rosterChangesFor(viewer, row.seatHistory),
  }));
}

export function competitionNamesFor(viewer, competition) {
  if (viewer?.approved) return competition;
  return {
    ...competition,
    organizers: competition.organizers.map((player) => playerFor(viewer, player)),
    entries: competition.entries.map((entry) => ({
      ...entry,
      team_name: "",
      players: entry.players.map((player) => playerFor(viewer, player)),
      changes: rosterChangesFor(viewer, entry.changes),
      substitutes: rosterChangesFor(viewer, entry.substitutes),
    })),
    fixtures: competition.fixtures.map((fixture) => ({
      ...fixture,
      priorLineups: fixture.priorLineups.map((player) => playerFor(viewer, player)),
    })),
    standings: Object.fromEntries(Object.entries(competition.standings)
      .map(([pool, rows]) => [pool, standingsNamesFor(viewer, rows)])),
    extraStandings: standingsNamesFor(viewer, competition.extraStandings),
    qualificationPending: competition.qualificationPending.map((item) => ({
      ...item, rows: standingsNamesFor(viewer, item.rows || []),
    })),
  };
}
