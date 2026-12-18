import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { validateScore, eloDelta } from "../server/scoring.js";
import { matchPhotoSlots } from "../server/match-portraits.js";
import { scoreMargin } from "../static/js/game-kinds.js";

async function harness(t) {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const pw = await passwordHash("TestPassword!");
  const users = [0, 1, 2].map((i) =>
    register(app.db, { name: "Player " + i, handle: "player" + i }, pw, null, i === 0));
  const sessions = new Map();
  for (const u of users) {
    const r = await app.inject({
      method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
      payload: { identity: u.handle, password: "TestPassword!" },
    });
    sessions.set(u.id, {
      cookie: r.cookies.map((c) => c.name + "=" + c.value).join("; "),
      "x-csrf-token": r.json().csrf, "x-mimelo-request": "1",
    });
  }
  async function call(u, method, url, payload, status = 200) {
    const r = await app.inject({
      method, url, headers: u ? sessions.get(u.id) : {}, ...(payload ? { payload } : {}),
    });
    assert.equal(r.statusCode, status, r.body);
    return r.json();
  }
  return { app, users, call };
}

test("Madden scores allow ties and overtime, but not football-only fields", () => {
  const teams = { teamA: 1, teamB: 2 };
  const win = validateScore("madden", "singles", { a: 24, b: 17, ...teams });
  assert.deepEqual([win.a, win.b, win.winner, win.outcome], [24, 17, 0, 1]);
  const tie = validateScore("madden", "singles", { a: 20, b: 20, ot: true, ...teams });
  assert.deepEqual([tie.winner, tie.outcome, tie.score.ot], [null, 0.5, true]);
  assert.throws(() => validateScore("madden", "singles", { a: 20, b: 20, ...teams }, true), /knockout/);
  assert.throws(() => validateScore("madden", "singles", { a: 3, b: 3, pens: [1, 0], ...teams }));
  assert.throws(() => validateScore("madden", "singles", { a: 3, b: 0, redCards: [0, 0], ...teams }));
  assert.throws(() => validateScore("madden", "singles", { a: 3, b: 0 }), /teams/);
  assert.equal(validateScore("madden", "singles", { a: 199, b: 0, ...teams }).a, 199);
});

test("Madden margins are scaled by touchdowns and never harsher than EA FC", () => {
  const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
  close(scoreMargin("madden", 24, 17), 1.15);
  close(scoreMargin("madden", 28, 7), 1.3);
  close(scoreMargin("fc", 1, 0), 1.15);
  assert(scoreMargin("madden", 3, 0) < scoreMargin("fc", 1, 0));
  for (let units = 0; units <= 10; units++)
    assert(scoreMargin("madden", units * 7, 0) <= scoreMargin("fc", units, 0) + 1e-9);
  assert.equal(scoreMargin("madden", 150, 0), 1.6);
  // Team strength shifts the Elo expectation for Madden too.
  assert(eloDelta(1000, 1000, 1, 1, 1, [80, 90]) > eloDelta(1000, 1000, 1, 1, 1, null));
});

test("Madden blowout portraits start at three scores", () => {
  const match = (a, b) => ({ status: "accepted", forfeit: 0, winner: 0, a_score: a, b_score: b, score: {} });
  assert.deepEqual(matchPhotoSlots(match(31, 10), "madden"), ["blowout-win", "blowout-loss"]);
  assert.deepEqual(matchPhotoSlots(match(30, 10), "madden"), ["win", "loss"]);
});

test("Madden catalogs, matches, odds and standings", async (t) => {
  const { call, users } = await harness(t);
  const [admin, a, b] = users;
  const games = await call(null, "GET", "/api/games");
  assert.deepEqual(games.slice(0, 2).map((g) => g.slug), ["eafc27", "madden27"]);

  await call(admin, "POST", "/api/teams/madden27", { code: "KC", name: "Kansas City Chiefs", overall: 90, category: "current" });
  await call(admin, "POST", "/api/teams/madden27", { code: "CHI-85", name: "1985 Bears", overall: 94, gender: "classic" });
  await call(admin, "POST", "/api/teams/madden27", { code: "AFC", name: "AFC Pro Bowl", overall: 95, category: "pro-bowl" });
  await call(admin, "POST", "/api/teams/madden27", { code: "SF", name: "San Francisco 49ers" });
  await call(admin, "POST", "/api/teams/madden27", { code: "BAD", name: "Bad", gender: "men" }, 400);
  const find = async (code) =>
    (await call(null, "GET", "/api/teams/madden27?q=" + encodeURIComponent(code))).rows
      .find((team) => team.code === code);
  for (const [code, gender] of [["KC", "current"], ["CHI-85", "classic"], ["AFC", "pro-bowl"], ["SF", "current"]])
    assert.equal((await find(code)).gender, gender, code);
  const kc = await find("KC"), sf = await find("SF");
  assert.equal(kc.overall, 90);
  assert.equal(sf.overall, null);

  const m = await call(a, "POST", "/api/games/madden27/matches", {
    sides: [[a.player_id], [b.player_id]],
    score: { a: 27, b: 27, ot: true, teamA: kc.id, teamB: sf.id },
  });
  assert.equal(m.outcome, 0.5);
  await call(b, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  // Elo checkoff waits for every team overall, as in EA FC.
  await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 }, 409);
  await call(admin, "POST", "/api/teams/madden27", { code: "SF", name: "San Francisco 49ers", overall: 85, category: "current" });
  const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  // The stronger team tied, so its player loses rating.
  assert(rated.ledger.find((x) => x.player_id === a.player_id).delta < 0);

  const detail = await call(null, "GET", `/api/matches/${m.id}`);
  assert.deepEqual(detail.team_snapshot, [90, 85]);
  assert.equal(detail.context.odds.outcomes.length, 3);
  const tie = detail.context.odds.outcomes.find((o) => o.side == null);
  assert(tie.probability < 0.1, "Madden ties are rare");

  const league = await call(admin, "POST", "/api/competitions", {
    game: "madden27", name: "Madden league", kind: "league", entries: [[a.player_id], [b.player_id]],
  });
  const draw = await call(admin, "POST", `/api/competitions/${league.id}/draw`, {});
  const game = await call(admin, "POST", "/api/games/madden27/matches", {
    fixture: draw.fixtures[0].id, score: { a: 35, b: 14, teamA: kc.id, teamB: sf.id },
  });
  await call(admin, "POST", `/api/matches/${game.id}/accept`, { revision: 1 });
  const { standings } = await call(null, "GET", `/api/competitions/${league.id}`);
  assert.deepEqual(standings[""].map(({ w, d, l, for: pf, against: pa }) => [w, d, l, pf, pa]),
    [[1, 0, 0, 35, 14], [0, 0, 1, 14, 35]]);

  await call(admin, "POST", "/api/competitions", {
    game: "madden27", name: "Two legs", kind: "knockout", entries: [[a.player_id], [b.player_id]],
    settings: { aggregateRounds: [1] },
  }, 400);
});

test("Madden ships its catalog: 66 teams, launch overalls and bundled logos", async (t) => {
  const { app, call, users } = await harness(t);
  const db = app.db;
  const count = (gender) =>
    db.prepare("SELECT COUNT(*) n FROM teams WHERE game='madden27' AND gender=?").get(gender).n;
  assert.deepEqual([count("current"), count("all-time"), count("pro-bowl")], [32, 32, 2]);
  const lar = db.prepare("SELECT * FROM teams WHERE game='madden27' AND code='LAR'").get();
  assert.deepEqual([lar.name, lar.overall, lar.nation, lar.league], ["Los Angeles Rams", 90, "NFC", "NFC West"]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM teams WHERE game='madden27' AND gender='current' AND overall IS NULL").get().n, 0);

  const team = (await call(null, "GET", "/api/teams/madden27?q=Rams")).rows
    .find((row) => row.code === "LAR-AT");
  assert.equal(team.image, "/assets/madden/lar.webp");
  const logo = await app.inject({ method: "GET", url: team.image });
  assert.equal(logo.statusCode, 200);
  assert.match(logo.headers["content-type"], /image\/webp/);

  // The team selector reads its own endpoint; it gets the bundled logos too.
  const selection = await call(null, "GET", "/api/teams/madden27/selection");
  assert.equal(selection.length, 66);
  assert(selection.every((row) => row.image?.startsWith("/assets/madden/")));

  // An admin's edit survives a restart; seeding only adds what is missing.
  await call(users[0], "POST", "/api/teams/madden27", { code: "LAR", name: "Rams", overall: 70, category: "current" });
  const { seedMaddenCatalog } = await import("../server/madden-catalog.js");
  seedMaddenCatalog(db);
  assert.equal(db.prepare("SELECT overall FROM teams WHERE game='madden27' AND code='LAR'").get().overall, 70);
});
