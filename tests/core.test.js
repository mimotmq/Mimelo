import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { upgradeRatings } from "../server/matches.js";
import { validateScore, ratingK } from "../server/scoring.js";
async function harness(t) {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const pw = await passwordHash("TestPassword!");
  const users = [];
  for (let i = 0; i < 8; i++)
    users.push(
      register(
        app.db,
        { name: "Player " + i, handle: "player" + i },
        pw,
        null,
        i === 0,
      ),
    );
  const sessions = new Map();
  for (const u of users) {
    const r = await app.inject({
      method: "POST",
      url: "/api/login",
      headers: { "x-mimelo-request": "1" },
      payload: { identity: u.handle, password: "TestPassword!" },
    });
    assert.equal(r.statusCode, 200, r.body);
    sessions.set(u.id, {
      cookie: r.cookies.map((c) => c.name + "=" + c.value).join("; "),
      "x-csrf-token": r.json().csrf,
      "x-mimelo-request": "1",
    });
  }
  async function call(u, method, url, payload, status = 200) {
    const r = await app.inject({
      method,
      url,
      headers: u ? sessions.get(u.id) : {},
      ...(payload ? { payload } : {}),
    });
    assert.equal(r.statusCode, status, r.body);
    return r.json();
  }
  return { app, db: app.db, users, call };
}
const tennis = (a, b, extra = {}) => ({
  format: "singles",
  sides: [[a.player_id], [b.player_id]],
  score: { bestOf: 1, games: [{ a: 6, b: 2 }] },
  ...extra,
});
test("mutual acceptance, separate Elo checkoff, replay, revision checks and isolation", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b, c] = users;
  const m = await call(a, "POST", "/api/games/tennis/matches", tennis(a, b));
  assert.equal(m.status, "submitted");
  await call(c, "POST", `/api/matches/${m.id}/accept`, { revision: 1 }, 403);
  const accepted = await call(b, "POST", `/api/matches/${m.id}/accept`, {
    revision: 1,
  });
  assert.equal(accepted.status, "accepted");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ratings").get().n, 0);
  await call(a, "POST", `/api/matches/${m.id}/elo`, { revision: 1 }, 403);
  const later = await call(
    a,
    "POST",
    "/api/games/tennis/matches",
    tennis(a, c),
  );
  await call(admin, "POST", `/api/matches/${later.id}/accept`, { revision: 1 });
  await call(admin, "POST", `/api/matches/${later.id}/elo`, { revision: 1 });
  await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  const before = db
    .prepare("SELECT * FROM ledger ORDER BY match_id,player_id")
    .all();
  await call(admin, "POST", "/api/games/tennis/recalculate", {});
  assert.deepEqual(
    db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
    before,
  );
  await call(admin, "PATCH", `/api/matches/${m.id}`, {
    revision: 1,
    score: { bestOf: 1, games: [{ a: 1, b: 6 }] },
  });
  await call(b, "POST", `/api/matches/${m.id}/accept`, { revision: 1 }, 409);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM ledger WHERE match_id=?").get(m.id).n,
    0,
  );
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) n FROM ratings WHERE format='doubles' OR game<>'tennis'",
      )
      .get().n,
    0,
  );
});
test("bulk match acceptance covers the full game queue and advances fixtures before Elo review", async (t) => {
  const { call, users, db } = await harness(t);
  const [siteAdmin, gameAdmin, a, b, c, d] = users;
  db.prepare("INSERT INTO game_admins (account_id,game) VALUES (?,?)").run(
    gameAdmin.id,
    "tennis",
  );
  const bulk = "/api/games/tennis/accept-matches";
  const cup = await call(a, "POST", "/api/competitions", {
    game: "tennis",
    name: "Bulk Review Cup",
    kind: "knockout",
    entries: [a, b, c, d].map((u) => [u.player_id]),
    settings: { bestOf: 1 },
  });
  const draw = await call(a, "POST", `/api/competitions/${cup.id}/draw`, {});
  for (const fixture of draw.fixtures.filter((f) => f.status === "ready")) {
    await call(siteAdmin, "POST", "/api/games/tennis/matches", {
      fixture: fixture.id,
      score: { games: [{ a: 6, b: 2 }] },
    });
  }
  for (let i = 0; i < 24; i++) {
    await call(a, "POST", "/api/games/tennis/matches", tennis(a, b));
  }
  const otherGame = await call(a, "POST", "/api/games/tt/matches", {
    sides: [[a.player_id], [b.player_id]],
    score: { bestOf: 1, target: 11, games: [{ a: 11, b: 2 }] },
  });
  await call(a, "POST", bulk, {}, 403);
  await call(gameAdmin, "POST", "/api/games/tt/accept-matches", {}, 403);
  assert.deepEqual(await call(gameAdmin, "POST", bulk, {}), { accepted: 26 });
  assert.deepEqual(await call(siteAdmin, "POST", bulk, {}), { accepted: 0 });
  assert.equal(
    (await call(null, "GET", "/api/matches?game=tennis&status=elo")).total,
    26,
  );
  assert.equal(
    (await call(null, "GET", `/api/matches/${otherGame.id}`)).status,
    "submitted",
  );
  assert.equal(db.prepare("SELECT COUNT(*) n FROM ratings").get().n, 0);
  const updated = await call(null, "GET", `/api/competitions/${cup.id}`);
  assert.deepEqual(updated.fixtures.map((f) => f.status).sort(), [
    "completed",
    "completed",
    "ready",
  ]);
});
test("match and tournament recaps require viewing access and leave results intact", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, organizer, a, b, outsider, spectator] = users;
  db.prepare("UPDATE accounts SET approved=0 WHERE id=?").run(spectator.id);
  const competition = await call(organizer, "POST", "/api/competitions", {
    game: "tennis", name: "Recap Cup", kind: "knockout",
    entries: [[a.player_id], [b.player_id]], settings: { bestOf: 1 },
  });
  const draw = await call(organizer, "POST", `/api/competitions/${competition.id}/draw`, {});
  const submitted = await call(admin, "POST", "/api/games/tennis/matches", {
    fixture: draw.fixtures[0].id, score: tennis(a, b).score,
  });
  const match = `/api/matches/${submitted.id}`;
  assert.equal((await call(null, "GET", match)).recap_video_id, null);
  const recap = (user, url, status) => call(user, "PATCH", match + "/recap", { url }, status);
  await recap(outsider, "https://youtu.be/M7lc1UVf-VE", 403);
  await recap(a, "https://www.youtube.com.example.org/watch?v=M7lc1UVf-VE", 400);
  await recap(a, "http://youtu.be/M7lc1UVf-VE", 400);
  assert.deepEqual(await recap(a, "https://youtu.be/M7lc1UVf-VE?si=share"), { video_id: "M7lc1UVf-VE" });
  assert.equal((await call(null, "GET", match)).recap_video_id, null);
  assert.equal((await call(spectator, "GET", match)).recap_video_id, null);
  assert.equal((await call(null, "GET", match)).status, "submitted");
  assert.equal((await call(outsider, "GET", match)).recap_video_id, "M7lc1UVf-VE");
  await call(admin, "POST", match + "/accept", { revision: 1 });
  await call(admin, "POST", match + "/elo", { revision: 1 });
  const inspect = db.prepare("SELECT * FROM matches WHERE id=?");
  const result = inspect.get(submitted.id);
  const ledger = (await call(null, "GET", match)).ledger;
  await recap(organizer, "https://www.youtube.com/shorts/aqz-KE-bpKQ");
  assert.equal((await call(b, "GET", match)).recap_video_id, "aqz-KE-bpKQ");
  const tournament = `/api/competitions/${competition.id}`;
  assert.deepEqual((await call(b, "GET", tournament)).fixture_recaps, { [submitted.id]: "aqz-KE-bpKQ" });
  assert.deepEqual((await call(null, "GET", tournament)).fixture_recaps, {});
  assert.deepEqual((await call(spectator, "GET", tournament)).fixture_recaps, {});
  await recap(admin, "");
  const cleared = await call(a, "GET", match);
  assert.equal(cleared.recap_video_id, null);
  assert.deepEqual(cleared.ledger, ledger);
  assert.deepEqual(inspect.get(submitted.id), result);
  assert.deepEqual((await call(b, "GET", tournament)).fixture_recaps, {});
  await call(a, "PATCH", tournament + "/recap", { url: "https://youtu.be/M7lc1UVf-VE" }, 403);
  await call(organizer, "PATCH", tournament + "/recap", { url: "https://www.youtube.com/watch?v=M7lc1UVf-VE" });
  assert.equal((await call(null, "GET", tournament)).recap_video_id, null);
  assert.equal((await call(spectator, "GET", tournament)).recap_video_id, null);
  const featured = await call(a, "GET", tournament);
  assert.equal(featured.recap_video_id, "M7lc1UVf-VE");
  assert.equal(featured.state, "completed");
  assert.equal(featured.fixtures[0].match_id, submitted.id);
  assert.equal((await call(a, "GET", match)).recap_video_id, null);
  await call(admin, "PATCH", tournament + "/recap", { url: "" });
  assert.equal((await call(a, "GET", tournament)).recap_video_id, null);
});
test("EA FC team removal scopes the batch and preserves historical matches", async (t) => {
  const { call, users } = await harness(t);
  const [admin, a, b] = users;
  const catalog = "/api/teams/eafc27";
  const removal = catalog + "/removal";
  for (const [code, name, gender] of [
    ["ALG", "Algeria", "Men"], ["CAN", "Canada", "men"],
    ["CANW", "Canada Women", "women"], ["UT", "Ultimate Team", "men"],
  ]) await call(admin, "POST", catalog, { code, name, gender, overall: 80 });
  const teamIds = Object.fromEntries((await call(null, "GET", catalog)).rows.map(({ code, id }) => [code, id]));
  const matchPath = "/api/games/eafc27/matches";
  const input = { sides: [[a.player_id], [b.player_id]],
    score: { a: 2, b: 1, teamA: teamIds.ALG, teamB: teamIds.UT } };
  const match = await call(a, "POST", matchPath, input);
  const preview = { codes: ["ALG", "CAN", "CANW", "missing", "ALG"], gender: "men" };
  await call(a, "POST", removal + "/preview", preview, 403);
  const result = await call(admin, "POST", removal + "/preview", preview);
  const csv = '\ufeffcode,name,gender\r\nALG,"Algeria, Men",Men\r\nCAN,Canada,Men\r\n';
  assert.deepEqual((await call(admin, "POST", removal + "/preview", { csv, gender: "men" })).teams, result.teams);
  await call(admin, "POST", removal + "/preview", { csv, gender: "women" }, 400);
  assert.deepEqual(result.teams.map(({ code }) => code), ["ALG", "CAN"]);
  assert.deepEqual(result.missing, ["CANW", "missing"]);
  const archive = { ids: result.teams.map(({ id }) => id), gender: "men", archived: true };
  await call(a, "PATCH", removal, archive, 403);
  await call(admin, "PATCH", removal, { ...archive, ids: [...archive.ids, teamIds.CANW] }, 409);
  assert.equal((await call(null, "GET", catalog)).total, 4);
  assert.deepEqual(await call(admin, "PATCH", removal, archive), { changed: 2 });
  assert.deepEqual((await call(null, "GET", catalog)).rows.map(({ code }) => code), ["CANW", "UT"]);
  assert.deepEqual((await call(null, "GET", catalog + "/selection")).map(({ code }) => code), ["CANW", "UT"]);
  await call(null, "GET", catalog + "?archived=1", undefined, 401);
  assert.equal((await call(admin, "GET", catalog + "?archived=1")).total, 2);
  assert.equal((await call(null, "GET", `/api/matches/${match.id}`)).teams[0].name, "Algeria");
  await call(a, "POST", matchPath, input, 400);
  await call(a, "POST", "/api/games/eafc27/preview", { ...input, edit: match.id });
  await call(a, "PATCH", `/api/matches/${match.id}`, { revision: 1, score: { ...input.score, a: 3 } });
  await call(admin, "PATCH", removal, { ...archive, ids: [teamIds.ALG], archived: false });
  await call(a, "POST", matchPath, input);
});

test("EA FC shootouts count as draws in Elo, records, and league standings", async (t) => {
  const { call, users } = await harness(t);
  const [admin, a, b] = users;
  await call(admin, "POST", "/api/teams/eafc27", {
    code: "XI",
    name: "Team XI",
    overall: 95,
  });
  await call(admin, "POST", "/api/teams/eafc27", {
    code: "CLUB",
    name: "Club",
  });
  const teams = (await call(null, "GET", "/api/teams/eafc27")).rows;
  const xi = teams.find((t) => t.code === "XI"),
    club = teams.find((t) => t.code === "CLUB");
  const m = await call(a, "POST", "/api/games/eafc27/matches", {
    sides: [[a.player_id], [b.player_id]],
    score: { a: 2, b: 2, pens: [4, 5], teamA: xi.id, teamB: club.id },
  });
  assert.equal(m.outcome, 0.5);
  assert.equal(m.winner, 1);
  await call(b, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 }, 409);
  await call(admin, "POST", "/api/teams/eafc27", {
    code: "CLUB",
    name: "Club",
    overall: 80,
  });
  const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, {
    revision: 1,
  });
  assert(rated.ledger.find((x) => x.player_id === a.player_id).delta < 0);
  for (const player of [a, b]) {
    const { w, d, l } = await call(null, "GET", `/api/players/${player.player_id}/record?game=eafc27`);
    assert.deepEqual([w, d, l], [0, 1, 0]);
  }
  const profile = await call(null, "GET", `/api/players/${a.player_id}`);
  assert.deepEqual(profile.records.map(({ w, d, l }) => [w, d, l]), [[0, 1, 0]]);
  const headToHead = await call(null, "GET", `/api/players/${a.player_id}/head-to-head?game=eafc27&opponent=${b.player_id}`);
  assert.deepEqual([headToHead.wins, headToHead.draws, headToHead.losses], [0, 1, 0]);
  const rankings = await call(null, "GET", "/api/games/eafc27/rankings");
  assert.deepEqual(rankings.rows.map(({ w, d, l }) => [w, d, l]), [[0, 1, 0], [0, 1, 0]]);

  const league = await call(admin, "POST", "/api/competitions", {
    game: "eafc27", name: "Shootout league", kind: "league",
    entries: [[a.player_id], [b.player_id]], settings: { tieBreaks: ["head_to_head"] },
  });
  const draw = await call(admin, "POST", `/api/competitions/${league.id}/draw`, {});
  const match = await call(admin, "POST", "/api/games/eafc27/matches", {
    fixture: draw.fixtures[0].id, score: { a: 1, b: 1, pens: [5, 4], teamA: xi.id, teamB: club.id },
  });
  await call(admin, "POST", `/api/matches/${match.id}/accept`, { revision: 1 });
  const { standings } = await call(null, "GET", `/api/competitions/${league.id}`);
  assert.deepEqual(standings[""].map(({ w, d, l, points, head_to_head }) => [w, d, l, points, head_to_head]),
    [[0, 1, 0, 1, 1], [0, 1, 0, 1, 1]]);
  const { context } = await call(null, "GET", `/api/matches/${match.id}`);
  assert.deepEqual(context.h2h, { meetings: 1, a: 0, draws: 1, b: 0 });
  assert.deepEqual(context.sides.map(({ form }) => form.map(({ result }) => result)), [["D"], ["D"]]);
});
test("EA FC doubles: 2v2 friendlies with shared clubs and doubles competitions", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b, c, d] = users;
  for (const [code, overall] of [["H", 85], ["A", 80]])
    await call(admin, "POST", "/api/teams/eafc27", { code, name: "Club " + code, overall });
  const teams = (await call(null, "GET", "/api/teams/eafc27")).rows;
  const [home, away] = ["H", "A"].map((code) => teams.find((t) => t.code === code).id);
  const score = { a: 3, b: 1, teamA: home, teamB: away };
  await call(a, "POST", "/api/games/eafc27/matches", {
    format: "doubles", sides: [[a.player_id], [c.player_id]], score,
  }, 400);
  const m = await call(a, "POST", "/api/games/eafc27/matches", {
    format: "doubles",
    sides: [[a.player_id, b.player_id], [c.player_id, d.player_id]],
    score,
  });
  assert.equal(m.format, "doubles");
  await call(c, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  assert.equal(rated.ledger.length, 4);
  assert(rated.ledger.find((x) => x.player_id === a.player_id).delta > 0);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM ratings WHERE game='eafc27' AND format='doubles'").get().n, 4);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM ratings WHERE game='eafc27' AND format='singles'").get().n, 0);
  const book = await call(null, "GET", `/api/players/${a.player_id}/record?game=eafc27&format=doubles`);
  assert.equal(book.goals_for, 3);
  assert.deepEqual(book.partners.map((p) => p.id), [b.player_id]);

  const league = await call(admin, "POST", "/api/competitions", {
    game: "eafc27", name: "2v2 league", kind: "league", format: "doubles",
    entries: [[a.player_id, b.player_id], [c.player_id, d.player_id]], settings: {},
  });
  const draw = await call(admin, "POST", `/api/competitions/${league.id}/draw`, {});
  const fixtureMatch = await call(admin, "POST", "/api/games/eafc27/matches", {
    fixture: draw.fixtures[0].id, score: { a: 0, b: 2, teamA: home, teamB: away },
  });
  assert.equal(fixtureMatch.format, "doubles");
  assert.equal(fixtureMatch.participants.length, 4);
});
test("doubles one representative each, organizer acceptance, forfeits and dependency lock", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b, c, d] = users;
  const m = await call(a, "POST", "/api/games/tennis/matches", {
    format: "doubles",
    sides: [
      [a.player_id, b.player_id],
      [c.player_id, d.player_id],
    ],
    score: { bestOf: 1, games: [{ a: 6, b: 3 }] },
  });
  assert.equal(
    (await call(d, "POST", `/api/matches/${m.id}/accept`, { revision: 1 }))
      .status,
    "accepted",
  );
  const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, {
    revision: 1,
  });
  assert.equal(rated.ledger.length, 4);
  assert.equal(rated.ledger[0].delta, rated.ledger[1].delta);
  const comp = await call(a, "POST", "/api/competitions", {
    game: "tennis",
    name: "Cup",
    kind: "knockout",
    entries: [a, b, c, d].map((u) => [u.player_id]),
    settings: { bestOf: 1 },
  });
  let drawn = await call(a, "POST", `/api/competitions/${comp.id}/draw`, {});
  const first = drawn.fixtures.filter((f) => f.status === "ready");
  const fixtures = [];
  for (const f of first) {
    const r = await call(admin, "POST", "/api/games/tennis/matches", {
      fixture: f.id,
      score: { games: [{ a: 6, b: 2 }] },
    });
    await call(a, "POST", `/api/matches/${r.id}/accept`, { revision: 1 });
    fixtures.push(r);
  }
  drawn = await call(null, "GET", `/api/competitions/${comp.id}`);
  const final = drawn.fixtures.find((f) => f.status === "ready");
  await call(admin, "POST", "/api/games/tennis/matches", {
    fixture: final.id,
    score: { games: [{ a: 6, b: 4 }] },
  });
  await call(
    admin,
    "PATCH",
    `/api/matches/${fixtures[0].id}`,
    { revision: 1, score: { games: [{ a: 1, b: 6 }] } },
    409,
  );
  await call(admin, "PATCH", `/api/matches/${fixtures[0].id}/elo-enabled`, {
    revision: 1,
    enabled: false,
  });
  const excluded = await call(null, "GET", `/api/matches/${fixtures[0].id}`);
  assert.equal(excluded.status, "accepted");
  assert.equal(excluded.elo_enabled, 0);
  assert.equal(excluded.locked, true);
  const comp2 = await call(a, "POST", "/api/competitions", {
    game: "tennis",
    name: "Forfeit cup",
    kind: "knockout",
    entries: [a, b].map((u) => [u.player_id]),
    settings: { bestOf: 1 },
  });
  const fs = (await call(a, "POST", `/api/competitions/${comp2.id}/draw`, {}))
    .fixtures;
  const r = await call(a, "POST", `/api/fixtures/${fs[0].id}/forfeit`, {
    winner: fs[0].a,
  });
  assert.equal(r.elo_enabled, 0);
  assert.equal(
    db.prepare("SELECT state FROM competitions WHERE id=?").get(comp2.id).state,
    "completed",
  );
});
test("double elimination handles byes and reset; groups qualify after acceptance", async (t) => {
  const { call, users } = await harness(t);
  const [admin, a] = users;
  for (const count of [2, 3, 5, 8]) {
    const c = await call(a, "POST", "/api/competitions", {
      game: "tt",
      name: "Double " + count,
      kind: "knockout",
      entries: users.slice(0, count).map((u) => [u.player_id]),
      settings: { elimination: "double", bestOf: 1 },
    });
    await call(a, "POST", `/api/competitions/${c.id}/draw`, {});
    let rounds = 0;
    for (; rounds < 40; rounds++) {
      const state = await call(null, "GET", `/api/competitions/${c.id}`);
      if (state.state === "completed") break;
      const f = state.fixtures.find((f) => f.status === "ready");
      assert(f, "Double bracket stalled: " + JSON.stringify(state.fixtures));
      const r = await call(admin, "POST", "/api/games/tt/matches", {
        fixture: f.id,
        score: {
          games: [
            {
              a: f.label === "Grand final" ? 2 : 11,
              b: f.label === "Grand final" ? 11 : 2,
            },
          ],
        },
      });
      await call(a, "POST", `/api/matches/${r.id}/accept`, { revision: 1 });
    }
    assert(rounds < 40);
  }
  const c = await call(a, "POST", "/api/competitions", {
    game: "tt",
    name: "Groups",
    kind: "groups",
    entries: users.slice(0, 4).map((u) => [u.player_id]),
    settings: { groupCount: 2, advance: 1, bestOf: 1 },
  });
  await call(a, "POST", `/api/competitions/${c.id}/draw`, {});
  let state = await call(null, "GET", `/api/competitions/${c.id}`);
  for (const f of state.fixtures) {
    const m = await call(admin, "POST", "/api/games/tt/matches", {
      fixture: f.id,
      score: { games: [{ a: 11, b: 2 }] },
    });
    await call(a, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  }
  state = await call(null, "GET", `/api/competitions/${c.id}`);
  assert(
    state.fixtures.some((f) => f.stage === "final" && f.status === "ready"),
  );
});
test("sport validation and margin distinctions", () => {
  assert.throws(() =>
    validateScore("tennis", "singles", {
      bestOf: 1,
      games: [{ a: 7, b: 6, tb: [7, 3] }],
    }),
  );
  assert.equal(
    validateScore("tennis", "singles", {
      bestOf: 1,
      games: [{ a: 7, b: 6, tb: [10, 8] }],
    }).winner,
    0,
  );
  assert.equal(
    validateScore("tennis", "doubles", {
      bestOf: 3,
      matchTiebreak: true,
      games: [
        { a: 6, b: 2 },
        { a: 3, b: 6 },
        { a: 12, b: 10 },
      ],
    }).winner,
    0,
  );
  assert.throws(() =>
    validateScore("tt", "singles", {
      bestOf: 1,
      target: 21,
      games: [{ a: 21, b: 20 }],
    }),
  );
  const g = {
    a: 2,
    b: 2,
    fighters: ["Mario", "Luigi"],
    stage: "Battlefield",
    suddenDeath: true,
    winner: 1,
  };
  assert.equal(
    validateScore("smash", "singles", { bestOf: 1, games: [g] }).winner,
    1,
  );
  assert.throws(() =>
    validateScore("smash", "doubles", {
      bestOf: 1,
      games: [
        {
          a: 6,
          b: 2,
          fighters: ["A", "B", "C", "D"],
          stage: "Battlefield",
          jv: true,
        },
      ],
    }),
  );
  assert(
    validateScore("fc", "singles", { a: 9, b: 0, teamA: 1, teamB: 2 }).margin >
      validateScore("fc", "singles", { a: 3, b: 2, teamA: 1, teamB: 2 }).margin,
  );
});

test("fill-in claims preserve history, merge review and account permissions", async (t) => {
  const { app, call, users, db } = await harness(t);
  const [admin, a, b, gameAdmin] = users;
  await call(admin, "POST", "/api/admin/roles", {
    account: gameAdmin.id,
    game: "tennis",
    enabled: true,
  });
  await call(gameAdmin, "PATCH", "/api/games/tt/weights", { friendly: 1 }, 403);
  await call(
    gameAdmin,
    "POST",
    "/api/admin/links",
    { kind: "reset", target: a.id },
    403,
  );
  const fill = await call(gameAdmin, "POST", "/api/players", {
    name: "Unclaimed Player",
    markers: ["UVA", "DC"],
  });
  const raw = new URL(fill.url, "http://test").searchParams.get("claim");
  const match = await call(
    admin,
    "POST",
    "/api/games/tennis/matches",
    tennis({ player_id: fill.id }, b),
  );
  await call(admin, "POST", `/api/matches/${match.id}/accept`, { revision: 1 });
  await call(admin, "POST", `/api/matches/${match.id}/elo`, { revision: 1 });
  const signup = await app.inject({
    method: "POST",
    url: "/api/signup",
    headers: { "x-mimelo-request": "1" },
    payload: {
      claim: raw,
      name: "Claimed Player",
      handle: "claimed",
      password: "NewPassword!",
    },
  });
  assert.equal(signup.statusCode, 200, signup.body);
  assert.equal(signup.json().user.player_id, fill.id);
  assert.deepEqual(signup.json().user.profile.markers, ["UVA", "DC"]);
  assert(
    db.prepare("SELECT elo FROM ratings WHERE player_id=?").get(fill.id).elo >
      1000,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: "/api/link?kind=claim&token=" + raw,
      })
    ).statusCode,
    410,
  );
  const fill2 = await call(admin, "POST", "/api/players", {
    name: "Second Fill",
  });
  await call(a, "POST", "/api/claim", {
    token: new URL(fill2.url, "http://test").searchParams.get("claim"),
  });
  const req = (await call(admin, "GET", "/api/admin/requests")).find(
    (r) => r.kind === "merge",
  );
  await call(admin, "POST", "/api/admin/requests/" + req.id, { approve: true });
  assert.equal(
    (await call(null, "GET", "/api/players/" + fill2.id)).merged_into,
    a.player_id,
  );
  await call(
    admin,
    "POST",
    "/api/admin/links",
    { kind: "claim", target: fill2.id },
    409,
  );
  await call(a, "POST", "/api/me/handle-request", { handle: "newhandle" });
  const request = (await call(admin, "GET", "/api/admin/requests")).find(
    (r) => r.kind === "handle",
  );
  await call(
    gameAdmin,
    "POST",
    "/api/admin/requests/" + request.id,
    { approve: true },
    403,
  );
  await call(admin, "POST", "/api/admin/requests/" + request.id, {
    approve: true,
  });
  assert.equal(
    db.prepare("SELECT handle FROM accounts WHERE id=?").get(a.id).handle,
    "newhandle",
  );
  const reset = await call(admin, "POST", "/api/admin/links", {
    kind: "reset",
    target: a.id,
  });
  const resetToken = new URL(reset.url, "http://test").searchParams.get(
    "reset",
  );
  const resetResponse = await app.inject({
    method: "POST",
    url: "/api/reset-password",
    headers: { "x-mimelo-request": "1" },
    payload: { token: resetToken, password: "ChangedPassword!" },
  });
  assert.equal(resetResponse.statusCode, 200, resetResponse.body);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM sessions WHERE account_id=?").get(a.id)
      .n,
    0,
  );
  await call(null, "POST", "/api/games/tennis/matches", tennis(a, b), 403);
  const csrf = await app.inject({
    method: "PATCH",
    url: "/api/me",
    headers: {
      cookie: signup.cookies.map((c) => c.name + "=" + c.value).join("; "),
      "x-mimelo-request": "1",
    },
    payload: { name: "Hijacked" },
  });
  assert.equal(csrf.statusCode, 403);
  const publicPlayer = await call(null, "GET", "/api/players/" + fill.id);
  assert(!("email" in publicPlayer) && !("password" in publicPlayer));
  await call(null, "GET", "/api/players?offset=0.5", undefined, 400);
});

test("open registration, fixed pairs, weights, preview, void and resubmission", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b, c, d] = users;
  await call(
    a,
    "POST",
    "/api/competitions",
    {
      game: "tennis",
      kind: "knockout",
      format: "doubles",
      name: "Open",
      enrollment: "open",
    },
    400,
  );
  const comp = await call(a, "POST", "/api/competitions", {
    game: "tennis",
    kind: "knockout",
    format: "doubles",
    name: "Open doubles",
    enrollment: "open",
    deadline: Date.now() + 60000,
    settings: { bestOf: 1 },
  });
  await call(a, "POST", `/api/competitions/${comp.id}/draw`, {}, 400);
  await call(a, "POST", `/api/competitions/${comp.id}/entries`, {
    players: [a.player_id, b.player_id],
  });
  await call(c, "POST", `/api/competitions/${comp.id}/entries`, {
    players: [c.player_id, d.player_id],
  });
  await call(a, "POST", `/api/competitions/${comp.id}/close`, {});
  await call(
    b,
    "POST",
    `/api/competitions/${comp.id}/entries`,
    { players: [b.player_id] },
    403,
  );
  const drawn = await call(a, "POST", `/api/competitions/${comp.id}/draw`, {});
  await call(
    a,
    "PATCH",
    `/api/competitions/${comp.id}`,
    { settings: { bestOf: 3 } },
    409,
  );
  await call(
    a,
    "POST",
    `/api/competitions/${comp.id}/pair`,
    { a: drawn.entries[0].id, b: drawn.entries[1].id },
    400,
  );
  await call(admin, "PATCH", "/api/games/tennis/weights", { final: 2 });
  assert.equal(
    (await call(null, "GET", `/api/competitions/${comp.id}`)).settings.weights
      .final,
    1.2,
  );
  const body = {
    fixture: drawn.fixtures[0].id,
    score: { games: [{ a: 6, b: 2 }] },
  };
  const preview = await call(a, "POST", "/api/games/tennis/preview", body);
  assert.equal(preview.sides[0][0].delta, preview.sides[0][1].delta);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM matches").get().n, 0);
  const m = await call(a, "POST", "/api/games/tennis/matches", body);
  await call(admin, "DELETE", "/api/matches/" + m.id, { revision: 1 });
  const replacement = await call(a, "POST", "/api/games/tennis/matches", body);
  assert.notEqual(replacement.id, m.id);
  assert(
    db
      .prepare("SELECT COUNT(*) n FROM notifications WHERE kind='competition'")
      .get().n > 0,
  );
});

test("three-way qualification resolves through an additional round without changing group records", async (t) => {
  const { call, users } = await harness(t);
  const [admin, a, b, c] = users;
  const comp = await call(a, "POST", "/api/competitions", {
    game: "tt",
    name: "Three-way tie",
    kind: "league",
    entries: [a, b, c].map((u) => [u.player_id]),
    settings: {
      bestOf: 1,
      playoffs: true,
      playoffCount: 2,
      tieBreaks: [],
      tieResolution: "match",
    },
  });
  const drawn = await call(a, "POST", `/api/competitions/${comp.id}/draw`, {}),
    ids = drawn.entries.map((e) => e.id);
  for (const f of drawn.fixtures) {
    const ia = ids.indexOf(f.a),
      ib = ids.indexOf(f.b),
      winner = (ia + 1) % 3 === ib ? 0 : 1;
    const m = await call(admin, "POST", "/api/games/tt/matches", {
      fixture: f.id,
      score: {
        games: [{ a: winner === 0 ? 11 : 2, b: winner === 0 ? 2 : 11 }],
      },
    });
    await call(a, "POST", "/api/matches/" + m.id + "/accept", { revision: 1 });
  }
  let state = await call(null, "GET", "/api/competitions/" + comp.id);
  assert(state.standings[""][2].tiedWithPrevious);
  assert(!state.fixtures.some((f) => f.stage === "final"));
  const tie = await call(a, "POST", `/api/competitions/${comp.id}/tiebreak`, {
    pool: "",
  });
  assert.equal(tie.ids.length, 3);
  state = await call(null, "GET", "/api/competitions/" + comp.id);
  for (const f of state.fixtures.filter((f) => f.stage === "tiebreak")) {
    const m = await call(admin, "POST", "/api/games/tt/matches", {
      fixture: f.id,
      score: { games: [{ a: 11, b: 2 }] },
    });
    await call(a, "POST", "/api/matches/" + m.id + "/accept", { revision: 1 });
  }
  state = await call(null, "GET", "/api/competitions/" + comp.id);
  assert(
    state.fixtures.some((f) => f.stage === "final" && f.status === "ready"),
  );
  assert(state.standings[""].every((r) => r.played === 2 && r.w === 1));
});

test("provisional ratings count only rated matches and replay across the eighth-match boundary", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b] = users;
  const record = () =>
    call(null, "GET", `/api/players/${a.player_id}/record?game=tennis`);
  assert.equal((await record()).rated_matches, 0);
  const matches = [];
  for (let i = 0; i < 8; i++) {
    const m = await call(a, "POST", "/api/games/tennis/matches", tennis(a, b));
    matches.push(m);
    await call(admin, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
    assert.equal(
      (await record()).rated_matches,
      i,
      "Acceptance alone cannot establish a rating",
    );
    const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, {
      revision: 1,
    });
    const progress = await record();
    assert.equal(progress.rated_matches, i + 1);
    assert.equal(progress.provisional, i < 7);
    assert.equal(progress.provisional_matches, 8);
    const line = rated.ledger.find((l) => l.player_id === a.player_id);
    assert.equal(line.provisional, i < 7);
    assert.equal(line.provisional_before, true);
    assert.notEqual(
      line.before,
      line.after,
      "Provisional matches still change Elo",
    );
  }
  const ranks = await call(null, "GET", "/api/games/tennis/rankings");
  assert.equal(
    ranks.rows.find((r) => r.player_id === a.player_id).provisional,
    false,
  );
  const profile = await call(null, "GET", `/api/players/${a.player_id}`);
  assert.equal(profile.ratings[0].rated_matches, 8);
  const leader = (await call(null, "GET", "/api/games/tennis/summary")).leader;
  assert.equal(leader.provisional, false);
  assert.equal(
    (
      await call(
        null,
        "GET",
        `/api/players/${a.player_id}/record?game=tennis&format=doubles`,
      )
    ).rated_matches,
    0,
  );
  assert.equal(
    (await call(null, "GET", `/api/players/${a.player_id}/record?game=tt`))
      .rated_matches,
    0,
  );
  const off = await call(
    a,
    "POST",
    "/api/games/tennis/matches",
    tennis(a, b, { elo_enabled: false }),
  );
  await call(admin, "POST", `/api/matches/${off.id}/accept`, { revision: 1 });
  assert.equal((await record()).rated_matches, 8);
  await call(admin, "DELETE", `/api/matches/${matches[0].id}`, { revision: 1 });
  assert.equal((await record()).rated_matches, 7);
  assert.equal((await record()).provisional, true);
  const before = db
    .prepare("SELECT * FROM ledger ORDER BY match_id,player_id")
    .all();
  await call(admin, "POST", "/api/games/tennis/recalculate", {});
  assert.deepEqual(
    db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
    before,
  );
  const last = await call(null, "GET", `/api/matches/${matches[7].id}`);
  assert(last.ledger.every((l) => l.provisional && l.rated_matches === 7));
});

test("adaptive K tapers logarithmically from 124 to 24 by rated match 45", () => {
  assert.equal(ratingK(0), 124);
  assert.equal(ratingK(44), 24);
  assert.equal(ratingK(1000), 24);
  for (let n = 1; n <= 44; n++) assert(ratingK(n) < ratingK(n - 1));
  assert(ratingK(0) - ratingK(1) > ratingK(29) - ratingK(30));
});

test("preview and replay use the mean participant K, with isolation and an atomic policy upgrade", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, a, b, c, d] = users;
  const saveRated = async (body) => {
    const prediction = await call(
      admin,
      "POST",
      "/api/games/tennis/preview",
      body,
    );
    const m = await call(admin, "POST", "/api/games/tennis/matches", body);
    await call(admin, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
    const rated = await call(admin, "POST", `/api/matches/${m.id}/elo`, {
      revision: 1,
    });
    for (const side of prediction.sides)
      for (const p of side) {
        assert.equal(
          rated.ledger.find((l) => l.player_id === p.id).delta,
          p.delta,
        );
      }
    return { prediction, rated };
  };
  for (let n = 0; n < 44; n++) {
    const { prediction } = await saveRated(tennis(a, b));
    assert.equal(prediction.k, ratingK(n));
    assert.equal(prediction.sides[0][0].rated_matches, n);
  }
  const mature = await call(
    admin,
    "POST",
    "/api/games/tennis/preview",
    tennis(a, b),
  );
  assert.equal(mature.k, 24);
  const mixed = await saveRated(tennis(a, c));
  assert.equal(mixed.prediction.k, 74);
  assert.equal(mixed.prediction.sides[0][0].k, 24);
  assert.equal(mixed.prediction.sides[1][0].k, 124);
  assert.equal(
    mixed.prediction.sides[0][0].delta,
    -mixed.prediction.sides[1][0].delta,
  );
  const pairs = {
    format: "doubles",
    sides: [
      [a.player_id, b.player_id],
      [c.player_id, d.player_id],
    ],
    score: { bestOf: 1, games: [{ a: 6, b: 2 }] },
  };
  const freshPairs = await saveRated(pairs);
  assert.equal(
    freshPairs.prediction.k,
    124,
    "Singles experience must not affect doubles K",
  );
  assert(freshPairs.rated.ledger.every((l) => l.rated_matches === 1));
  const experiencedPair = {
    ...pairs,
    sides: [
      [a.player_id, b.player_id],
      [users[5].player_id, users[6].player_id],
    ],
  };
  await saveRated(experiencedPair);
  await saveRated(experiencedPair);
  const mixedPairs = await saveRated(pairs);
  assert(
    Math.abs(mixedPairs.prediction.k - (ratingK(3) + ratingK(1)) / 2) < 1e-10,
    "Doubles K must average all four participants",
  );
  const first = (await call(null, "GET", "/api/matches/1")).ledger;
  assert(first.every((l) => l.k_before === 124 && l.provisional));
  const expected = db
    .prepare("SELECT * FROM ledger ORDER BY match_id,player_id")
    .all();
  db.prepare("DELETE FROM migrations WHERE version=3").run();
  db.prepare("UPDATE ledger SET delta=0,after=before").run();
  upgradeRatings(db);
  assert.deepEqual(
    db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
    expected,
  );
  upgradeRatings(db);
  assert.deepEqual(
    db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
    expected,
  );
});

test("admins permanently delete active and completed competitions, including locked results, and replay only affected ratings", async (t) => {
  const { call, users, db } = await harness(t);
  const [siteAdmin, owner, opponent, gameAdmin] = users;
  await call(siteAdmin, "POST", "/api/admin/roles", {
    account: gameAdmin.id,
    game: "tennis",
    enabled: true,
  });
  // Isolated books must survive byte-for-byte.
  for (const [game, body] of [
    [
      "tennis",
      {
        format: "doubles",
        sides: [
          [owner.player_id, opponent.player_id],
          [users[4].player_id, users[5].player_id],
        ],
        score: { bestOf: 1, games: [{ a: 6, b: 2 }] },
      },
    ],
    [
      "tt",
      {
        format: "singles",
        sides: [[owner.player_id], [opponent.player_id]],
        score: { bestOf: 1, target: 11, games: [{ a: 11, b: 2 }] },
      },
    ],
  ]) {
    const m = await call(siteAdmin, "POST", `/api/games/${game}/matches`, body);
    await call(siteAdmin, "POST", `/api/matches/${m.id}/accept`, {
      revision: 1,
    });
    await call(siteAdmin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  }
  const isolated = () => ({
    ratings: db
      .prepare(
        "SELECT * FROM ratings WHERE game<>'tennis' OR format<>'singles' ORDER BY game,format,player_id",
      )
      .all(),
    ledger: db
      .prepare(
        "SELECT l.* FROM ledger l JOIN matches m ON m.id=l.match_id WHERE m.game<>'tennis' OR m.format<>'singles' ORDER BY l.match_id,l.player_id",
      )
      .all(),
  });
  const before = isolated();
  for (const completed of [false, true]) {
    const comp = await call(owner, "POST", "/api/competitions", {
      game: "tennis",
      name: completed ? "Completed Cup" : "Active Cup",
      kind: "knockout",
      entries: users.slice(1, 5).map((u) => [u.player_id]),
      settings: { bestOf: 1 },
    });
    const drawn = await call(
      owner,
      "POST",
      `/api/competitions/${comp.id}/draw`,
      {},
    );
    const rounds = drawn.fixtures.filter((f) => f.status === "ready");
    let m = await call(siteAdmin, "POST", "/api/games/tennis/matches", {
      fixture: rounds[0].id,
      score: { games: [{ a: 6, b: 2 }] },
    });
    await call(siteAdmin, "DELETE", `/api/matches/${m.id}`, { revision: 1 });
    const voidedId = m.id;
    m = await call(siteAdmin, "POST", "/api/games/tennis/matches", {
      fixture: rounds[0].id,
      score: { games: [{ a: 6, b: 2 }] },
    });
    await call(siteAdmin, "POST", `/api/matches/${m.id}/accept`, {
      revision: 1,
    });
    await call(siteAdmin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
    await call(owner, "POST", `/api/fixtures/${rounds[1].id}/forfeit`, {
      winner: rounds[1].a,
    });
    const ready = (
      await call(null, "GET", `/api/competitions/${comp.id}`)
    ).fixtures.find((f) => f.status === "ready");
    const final = await call(siteAdmin, "POST", "/api/games/tennis/matches", {
      fixture: ready.id,
      score: { games: [{ a: 6, b: 2 }] },
    });
    if (completed) {
      await call(siteAdmin, "POST", `/api/matches/${final.id}/accept`, {
        revision: 1,
      });
      await call(siteAdmin, "POST", `/api/matches/${final.id}/elo`, {
        revision: 1,
      });
    }
    assert.equal(
      (await call(null, "GET", `/api/competitions/${comp.id}`)).state,
      completed ? "completed" : "active",
    );
    assert.equal(
      (await call(null, "GET", `/api/matches/${m.id}`)).locked,
      true,
    );
    // Include qualification decisions as well as every result status.
    db.prepare(
      "INSERT INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)",
    ).run(
      comp.id,
      "",
      JSON.stringify([drawn.entries[0].id]),
      "Chosen qualifier",
      siteAdmin.id,
      Date.now(),
    );
    const ids = db
      .prepare("SELECT id FROM matches WHERE competition_id=?")
      .all(comp.id)
      .map((m) => m.id);
    assert(ids.includes(voidedId));
    const fixtures = drawn.fixtures.map((f) => f.id);
    const adminUser = completed ? siteAdmin : gameAdmin;
    const confirm = { confirmName: comp.name };
    await call(null, "DELETE", `/api/competitions/${comp.id}`, confirm, 403);
    await call(owner, "DELETE", `/api/competitions/${comp.id}`, confirm, 403);
    await call(
      opponent,
      "DELETE",
      `/api/competitions/${comp.id}`,
      confirm,
      403,
    );
    await call(adminUser, "DELETE", `/api/competitions/${comp.id}`, {}, 400);
    await call(
      adminUser,
      "DELETE",
      `/api/competitions/${comp.id}`,
      { confirmName: "Wrong name" },
      400,
    );
    assert(db.prepare("SELECT 1 FROM competitions WHERE id=?").get(comp.id));
    // A later friendly must be re-rated as though the tournament never existed.
    const friendly = await call(
      owner,
      "POST",
      "/api/games/tennis/matches",
      tennis(owner, opponent),
    );
    await call(siteAdmin, "POST", `/api/matches/${friendly.id}/accept`, {
      revision: 1,
    });
    await call(siteAdmin, "POST", `/api/matches/${friendly.id}/elo`, {
      revision: 1,
    });
    await call(adminUser, "DELETE", `/api/competitions/${comp.id}`, confirm);
    await call(null, "GET", `/api/competitions/${comp.id}`, undefined, 404);
    for (const table of [
      "entrants",
      "entrant_players",
      "fixtures",
      "qualifications",
      "matches",
    ])
      assert.equal(
        db
          .prepare(`SELECT COUNT(*) n FROM ${table} WHERE competition_id=?`)
          .get(comp.id).n,
        0,
        table,
      );
    for (const table of [
      "match_players",
      "confirmations",
      "revisions",
      "ledger",
    ])
      assert.equal(
        db
          .prepare(
            `SELECT COUNT(*) n FROM ${table} WHERE match_id IN (SELECT value FROM json_each(?))`,
          )
          .get(JSON.stringify(ids)).n,
        0,
        table,
      );
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) n FROM dependencies WHERE parent IN (SELECT value FROM json_each(?)) OR child IN (SELECT value FROM json_each(?))",
        )
        .get(JSON.stringify(fixtures), JSON.stringify(fixtures)).n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) n FROM notifications WHERE href=? OR href IN (SELECT '/game.html?game=tennis&match=' || value FROM json_each(?))",
        )
        .get(`/competition.html?game=tennis&id=${comp.id}`, JSON.stringify(ids))
        .n,
      0,
    );
    assert(
      db
        .prepare("SELECT COUNT(*) n FROM notifications WHERE href=?")
        .get(`/game.html?game=tennis&match=${friendly.id}`).n > 0,
    );
    assert.deepEqual(isolated(), before);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    const rated = await call(null, "GET", `/api/matches/${friendly.id}`);
    assert(rated.ledger.every((l) => l.rated_matches === (completed ? 2 : 1)));
    if (!completed) assert(rated.ledger.every((l) => l.before === 1000));
    const replayed = db
      .prepare("SELECT * FROM ledger ORDER BY match_id,player_id")
      .all();
    await call(siteAdmin, "POST", "/api/games/tennis/recalculate", {});
    assert.deepEqual(
      db.prepare("SELECT * FROM ledger ORDER BY match_id,player_id").all(),
      replayed,
    );
    assert(
      db
        .prepare(
          "SELECT 1 FROM audit WHERE action='competition.delete' AND subject=?",
        )
        .get(String(comp.id)),
    );
  }
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM players").get().n,
    users.length,
  );
});

test("tournament deletion enforces game scope, preserves organizer registration deletion, and rolls back on failure", async (t) => {
  const { call, users, db } = await harness(t);
  const [admin, owner, gameAdmin] = users;
  await call(admin, "POST", "/api/admin/roles", {
    account: gameAdmin.id,
    game: "tt",
    enabled: true,
  });
  const body = {
    game: "tennis",
    name: "Delete transaction",
    kind: "knockout",
    entries: users.slice(1, 3).map((u) => [u.player_id]),
    settings: { bestOf: 1 },
  };
  const comp = await call(owner, "POST", "/api/competitions", body);
  await call(
    gameAdmin,
    "DELETE",
    `/api/competitions/${comp.id}`,
    { confirmName: comp.name },
    403,
  );
  const drawn = await call(
    owner,
    "POST",
    `/api/competitions/${comp.id}/draw`,
    {},
  );
  const m = await call(admin, "POST", "/api/games/tennis/matches", {
    fixture: drawn.fixtures[0].id,
    score: { games: [{ a: 6, b: 2 }] },
  });
  await call(admin, "POST", `/api/matches/${m.id}/accept`, { revision: 1 });
  await call(admin, "POST", `/api/matches/${m.id}/elo`, { revision: 1 });
  const snapshot = () =>
    Object.fromEntries(
      [
        "competitions",
        "entrants",
        "entrant_players",
        "fixtures",
        "dependencies",
        "qualifications",
        "matches",
        "match_players",
        "revisions",
        "confirmations",
        "ledger",
        "ratings",
        "notifications",
        "audit",
      ].map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()]),
    );
  const before = snapshot();
  db.exec(
    "CREATE TRIGGER prevent_test_deletion BEFORE DELETE ON competitions BEGIN SELECT RAISE(ABORT, 'Test rollback'); END",
  );
  await call(
    admin,
    "DELETE",
    `/api/competitions/${comp.id}`,
    { confirmName: comp.name },
    409,
  );
  assert.deepEqual(
    snapshot(),
    before,
    "All deletions and ratings roll back together.",
  );
  db.exec("DROP TRIGGER prevent_test_deletion");
  await call(admin, "DELETE", `/api/competitions/${comp.id}`, {
    confirmName: comp.name,
  });
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM ratings WHERE game='tennis'").get().n,
    0,
    "No ratings survive if all rated results are removed.",
  );
  const registration = await call(owner, "POST", "/api/competitions", body);
  await call(owner, "DELETE", `/api/competitions/${registration.id}`, {});
  await call(
    null,
    "GET",
    `/api/competitions/${registration.id}`,
    undefined,
    404,
  );
});

test("game overview distinguishes recent play, updates and personal visits", async (t) => {
  const { call, users: [admin, player] } = await harness(t);
  const create = (name) => call(admin, "POST", "/api/competitions", {
    game: "tennis", kind: "knockout", name,
    entries: [[admin.player_id], [player.player_id]], settings: { bestOf: 1 },
  });
  const played = await create("Played cup");
  const draw = await call(admin, "POST", `/api/competitions/${played.id}/draw`, {});
  await call(admin, "POST", "/api/games/tennis/matches", {
    fixture: draw.fixtures[0].id, score: { games: [{ a: 6, b: 2 }] },
  });
  const viewed = await create("Viewed cup");
  const updated = await create("Updated cup");
  await call(player, "POST", `/api/competitions/${viewed.id}/viewed`, {});
  const recent = (who) => call(who, "GET", "/api/games/tennis/recent-competitions");
  assert.deepEqual((await recent(player)).map(c => [c.id, c.labels]), [
    [played.id, ["Last played"]], [updated.id, ["Latest update"]], [viewed.id, ["Last viewed"]],
  ]);
  await call(player, "POST", `/api/competitions/${played.id}/viewed`, {});
  assert.deepEqual((await recent(player))[0].labels, ["Last played", "Last viewed"]);
  assert(!(await recent(admin)).some(c => c.labels.includes("Last viewed")));
  assert.deepEqual((await recent(null)).map(c => c.id), [updated.id, viewed.id, played.id]);
});
test("approved players can create single-use signup links", async (t) => {
  const { call, users, app } = await harness(t);
  const [, a] = users;
  const { url } = await call(a, "POST", "/api/me/invite-links", {});
  const invite = new URL(url, "http://test").searchParams.get("invite");
  assert(invite);
  const signup = await app.inject({
    method: "POST",
    url: "/api/signup",
    headers: { "x-mimelo-request": "1" },
    payload: { name: "Invited", handle: "invited1", password: "TestPassword!", invite },
  });
  assert.equal(signup.statusCode, 200, signup.body);
  assert.equal(signup.json().user.approved, false);
  for (let i = 0; i < 10; i++) await call(a, "POST", "/api/me/invite-links", {});
  await call(a, "POST", "/api/me/invite-links", {}, 429);
});
