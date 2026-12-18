import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { advanceStagedLeagues, getCompetition, serializeCompetition } from "../server/competitions.js";
import { submit, accept } from "../server/matches.js";
import { stagedSchedule, validateStagedLayout, stagedFixtureWindow } from "../server/staged-pickleball.js";
import { calendarWeeks, easternMidnight, STAGED_LEAGUE, ROTATION_CALENDAR } from "../static/js/league-calendar.js";

const rotationLayout = (ids = Array.from({ length: 20 }, (_, i) => i + 1)) => ({
  preset: STAGED_LEAGUE,
  conferences: ["Major", "Minor"].map((name, c) => ({
    name, divisions: ["A", "B"].map((name, d) => ({ name, entries: ids.slice(10 * c + 5 * d, 10 * c + 5 * d + 5) })),
  })),
  games: { division: 8, conference: 10, cross: 4 },
  divisionQualifiers: 2,
  wildcards: 2,
  calendar: structuredClone(ROTATION_CALENDAR),
  crossovers: [],
});

// Resolve placeholders with entry order as the rank and a derangement for the session draw.
function resolved(layout) {
  const team = ([c, d, rank]) => layout.conferences[c].divisions[d].entries[rank - 1];
  const duo = (c, n) => [team([c, 0, n]), team([c, 1, n])];
  return stagedSchedule(layout).map((f) => {
    if (f.a) return f;
    if (f.slot.a) return { ...f, a: team(f.slot.a), b: team(f.slot.b) };
    const sides = [...duo(0, f.slot.duo), ...duo(1, f.slot.duo % 5 + 1)];
    const [x, y] = f.slot.sides.map((side) => sides["ABCD".indexOf(side)]);
    return { ...f, a: x, b: y };
  });
}

test("rotating groups give every team 8 division, 10 conference and 4 Swiss games", () => {
  const layout = rotationLayout();
  validateStagedLayout(layout);
  const fixtures = resolved(layout);
  assert.equal(fixtures.length, 220);
  const where = new Map(layout.conferences.flatMap((conference, c) =>
    conference.divisions.flatMap((division, d) => division.entries.map((id) => [id, [c, d]]))));
  const weeks = calendarWeeks(layout.calendar);
  for (const [id, [c, d]] of where) {
    const mine = fixtures.filter((f) => f.a === id || f.b === id);
    const opponents = mine.map((f) => f.a === id ? f.b : f.a);
    const kinds = { division: 0, conference: 0, swiss: 0 };
    for (const other of opponents) {
      const [oc, od] = where.get(other);
      kinds[oc !== c ? "swiss" : od === d ? "division" : "conference"]++;
    }
    assert.deepEqual(kinds, { division: 8, conference: 10, swiss: 4 }, "team " + id);
    for (const [other, [oc]] of where) {
      if (other === id) continue;
      const met = opponents.filter((x) => x === other).length;
      assert.equal(met, oc === c ? 2 : met > 1 ? -1 : met, `team ${id} v ${other}`);
    }
    // Each fixture's stored type agrees with the teams that fill it.
    for (const f of mine) {
      const other = f.a === id ? f.b : f.a;
      const [oc, od] = where.get(other);
      assert.equal(f.slot.type, oc !== c ? "swiss" : od === d ? "division" : "conference");
    }
    assert.equal(mine.filter((f) => f.round === 1).length, 4);
    for (const week of weeks.slice(1, 6)) {
      const games = mine.filter((f) => f.round === week.week);
      assert.equal(games.length, 3, `team ${id}, ${week.label}`);
      assert.equal(new Set(games.map((f) => f.label)).size, 1, `team ${id} is in one group in ${week.label}`);
    }
    assert.equal(mine.filter((f) => f.round === weeks.at(-1).week).length, 3);
  }
  // Each group week has five groups of four teams.
  for (const week of weeks.slice(1, 6)) {
    const groups = Object.groupBy(fixtures.filter((f) => f.round === week.week), (f) => f.label);
    assert.equal(Object.keys(groups).length, 5);
    for (const games of Object.values(groups)) assert.equal(new Set(games.flatMap((f) => [f.a, f.b])).size, 4);
  }
  const broken = rotationLayout();
  broken.conferences[0].divisions[0].entries.pop();
  assert.throws(() => validateStagedLayout(broken), /two divisions of five/);
  const reordered = rotationLayout();
  reordered.calendar.weeks.reverse();
  assert.throws(() => validateStagedLayout(reordered), /in that order/);
  const c = { settings: { conferenceLayout: layout } };
  assert.equal(stagedFixtureWindow(c, { stage: "league", round: 1 }).closes, weeks[1].opens);
  assert.equal(stagedFixtureWindow(c, { stage: "league", round: 2 }).closes, weeks[1].closes);
});

// A drawn 20-team league with the clock frozen before Gameweek 1.
async function drawnLeague(t, handle) {
  const weeks = calendarWeeks(ROTATION_CALENDAR);
  t.mock.timers.enable({ apis: ["Date"], now: weeks[0].opens - 3600000 });
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const password = "RotationLeague!";
  const owner = register(db, { name: "Organizer", handle }, await passwordHash(password), null, true);
  const fill = db.prepare("INSERT INTO players(name,created) VALUES(?,?)");
  const players = [owner.player_id, ...Array.from({ length: 39 }, (_, i) => Number(fill.run("Player " + i, Date.now()).lastInsertRowid))];
  let headers;
  const signIn = async () => {
    const login = await app.inject({ method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
      payload: { identity: owner.handle, password } });
    headers = { "x-mimelo-request": "1", "x-csrf-token": login.json().csrf,
      cookie: login.cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; ") };
  };
  await signIn();
  // Sessions expire as the mocked clock moves between gameweeks.
  const call = async (method, path, payload) => {
    let response = await app.inject({ method, url: "/api/" + path, headers, payload });
    if (response.statusCode === 401) {
      await signIn();
      response = await app.inject({ method, url: "/api/" + path, headers, payload });
    }
    return response;
  };
  const api = async (method, path, payload) => {
    const response = await call(method, path, payload);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const league = await api("POST", "competitions", {
    name: "Rotation league", game: "pickleball", format: "doubles", kind: "league",
    entries: Array.from({ length: 20 }, (_, i) => players.slice(2 * i, 2 * i + 2)),
  });
  const layout = rotationLayout(league.entries.map((entry) => entry.id));
  await api("PATCH", "competitions/" + league.id + "/conferences", { layout });
  const c = await api("POST", "competitions/" + league.id + "/draw", {});
  const details = () => serializeCompetition(db, getCompetition(db, league.id));
  const post = (fixture, score) => accept(db, submit(db, "pickleball", { fixture: fixture.id, score: { games: [score] } }, owner).id, owner, 1);
  return { app, db, owner, weeks, layout, league, c, api, call, details, post, signIn };
}

test("Gameweeks 2-6 are released from settled Gameweek 1 ranks", async (t) => {
  const { db, owner, weeks, layout, league, details, post, ...rest } = await drawnLeague(t, "rotation_organizer");
  let { c } = rest;
  assert.equal(c.fixtures.length, 220);
  assert.equal(c.fixtures.filter((f) => f.status === "unreleased").length, 180);
  assert.equal(c.settings.playoffCount, 12);

  t.mock.timers.setTime(weeks[0].opens + 3600000);
  // Lower entry IDs win, except a three-way cycle among the top three of Major A,
  // which leaves them level on every tie-break.
  const [a1, a2, a3] = layout.conferences[0].divisions[0].entries;
  const cycle = new Map([[a1, a2], [a2, a3], [a3, a1]]);
  const opening = c.fixtures.filter((f) => f.round === 1);
  for (const [index, fixture] of opening.entries()) {
    const aWins = cycle.get(fixture.a) === fixture.b || (cycle.get(fixture.b) !== fixture.a && fixture.a < fixture.b);
    if (index === opening.length - 1) {
      // The last GW1 game is a makeup played after the week closes but before GW2 opens.
      t.mock.timers.setTime(weeks[1].opens - 3600000);
      advanceStagedLeagues(db);
      assert.equal(details().fixtures.filter((f) => f.status === "unreleased").length, 180, "GW2 waits for every GW1 result");
    }
    post(fixture, aWins ? { a: 11, b: 5 } : { a: 5, b: 11 });
  }
  for (let i = 0; i < 3; i++) {
    advanceStagedLeagues(db);
    c = details();
    const pending = c.qualificationPending.filter((p) => p.pool.startsWith("@gw1-rank-"));
    if (!pending.length) break;
    assert.equal(pending.length, 1);
    assert.deepEqual(new Set(pending[0].allowed), new Set(i ? [a1, a2] : [a1, a2, a3]));
    assert.equal(c.fixtures.filter((f) => f.status === "unreleased").length, 180, "GW2 waits for tied ranks");
    // The organizer ranks a3, then a2, ahead of a1.
    db.prepare("INSERT INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)")
      .run(league.id, pending[0].pool, JSON.stringify([i ? a2 : a3]), "Organizer decision", owner.id, Date.now());
  }
  assert.deepEqual(c.settings.divisionRanks[0][0].slice(0, 3), [a3, a2, a1]);
  assert.equal(c.fixtures.filter((f) => f.status === "unreleased").length, 30, "only the session waits");
  const ranks = c.settings.divisionRanks;
  assert.equal(ranks.flat(2).length, 20);
  const group = c.fixtures.filter((f) => f.round === 2 && f.label === "Gameweek 2 · Swiss group");
  assert.deepEqual(new Set(group.flatMap((f) => [f.a, f.b])), new Set(ranks.flat().map((division) => division[0])));
  assert(c.fixtures.filter((f) => f.round >= 2 && f.round <= 6).every((f) => f.status === "ready" && f.a && f.b));
});

test("the setup dialog saves a rotating-groups calendar", async (t) => {
  const { chromium } = await import("@playwright/test");
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const password = "RotationDialog!";
  const owner = register(db, { name: "Organizer", handle: "rotation_dialog" }, await passwordHash(password), null, true);
  const fill = db.prepare("INSERT INTO players(name,created) VALUES(?,?)");
  const players = [owner.player_id, ...Array.from({ length: 39 }, (_, i) => Number(fill.run("Player " + i, Date.now()).lastInsertRowid))];
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.request.post(base + "/api/login", { headers: { "x-mimelo-request": "1" }, data: { identity: owner.handle, password } });
  const created = await page.request.post(base + "/api/competitions", {
    headers: { "x-mimelo-request": "1", "x-csrf-token": (await (await page.request.get(base + "/api/me")).json()).csrf },
    data: { name: "Dialog league", game: "pickleball", format: "doubles", kind: "league",
      entries: Array.from({ length: 20 }, (_, i) => players.slice(2 * i, 2 * i + 2)) },
  });
  assert.equal(created.status(), 200, await created.text());
  const league = await created.json();
  await page.goto(base + "/competition.html?game=pickleball&id=" + league.id);
  await page.waitForFunction(() => document.body.dataset.ready === "true");
  await page.getByRole("button", { name: "Conferences and schedule" }).click();
  const dialog = page.getByRole("dialog", { name: "Conferences and schedule" });
  await dialog.getByLabel("Schedule", { exact: true }).selectOption(ROTATION_CALENDAR.template);
  assert.equal(await dialog.getByLabel("Other conference", { exact: true }).inputValue(), "4");
  assert.equal(await dialog.getByLabel("Session rain date").inputValue(), "2027-04-29");
  // Conferences and divisions take any names; the defaults are renamed in place.
  await dialog.getByLabel("Conference 1", { exact: true }).fill("Major");
  await dialog.getByLabel("Conference 2", { exact: true }).fill("Minor");
  for (const [from, to] of [["Major · North", "Symphony"], ["Major · South", "Symposium"], ["Minor · North", "Sonnet"], ["Minor · South", "Sonata"]]) {
    const input = dialog.getByLabel("Division name, " + from, { exact: true });
    await input.fill(to);
    await input.press("Enter");
  }
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("rowheader", { name: "Gameweek 7" }).waitFor();
  await page.getByRole("rowheader", { name: "Bye week" }).waitFor();
  const saved = getCompetition(db, league.id).settings.conferenceLayout;
  assert.equal(saved.calendar.template, ROTATION_CALENDAR.template);
  assert.deepEqual(saved.calendar.weeks, ROTATION_CALENDAR.weeks);
  assert.deepEqual(saved.conferences.map((conference) => conference.divisions.map((division) => division.entries.length)), [[5, 5], [5, 5]]);
  assert.deepEqual(saved.conferences.map((conference) => [conference.name, conference.divisions.map((division) => division.name)]),
    [["Major", ["Symphony", "Symposium"]], ["Minor", ["Sonnet", "Sonata"]]]);
});

test("a full simulated season runs from Gameweek 1 to a champion", async (t) => {
  const { app, db, owner, weeks, layout, league, api, call, details, post, signIn } = await drawnLeague(t, "season_organizer");
  const path = "competitions/" + league.id;
  const division = new Map(layout.conferences.flatMap((conference, ci) =>
    conference.divisions.map((d, di) => d.entries.map((id) => [id, ci * 2 + di]))).flat());
  // The lower entry ID always wins, so each division ranks by ID.
  const play = (fixture) => {
    const margin = (fixture.a + fixture.b) % 9;
    post(fixture, fixture.a < fixture.b ? { a: 11, b: margin } : { a: margin, b: 11 });
  };
  const clearTies = () => {
    for (let i = 0; i < 40; i++) {
      advanceStagedLeagues(db);
      const pending = details().qualificationPending[0];
      if (!pending) return;
      db.prepare("INSERT INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)")
        .run(league.id, pending.pool, JSON.stringify([...pending.fixed, ...pending.allowed].slice(0, pending.count)), "Organizer decision", owner.id, Date.now());
    }
    assert.fail("Expected every tie to resolve.");
  };
  const winners = layout.conferences.flatMap((conference) => conference.divisions.map((d) => d.entries[0]));
  const runnerUp = layout.conferences[0].divisions[0].entries[1];
  // The playoff picture simulates unreleased rank slots before Gameweek 1 is played.
  const preseason = await api("GET", path + "/projection");
  assert(preseason.available, preseason.reason);
  assert(preseason.rows.every((row) => row.division > 0 && row.conference > 0 && row.status === "contending"));
  assert(Math.abs(preseason.rows.reduce((sum, row) => sum + row.division, 0) - 4) < 1e-9, "four division leaders per season");
  assert.equal(preseason.faces[winners[0]].slot, "neutral");
  let skipped;
  for (const week of weeks.slice(0, 6)) {
    t.mock.timers.setTime(week.opens + 3600000);
    clearTies();
    const games = details().fixtures.filter((f) => f.round === week.week);
    assert(games.every((f) => f.status === "ready"), week.label);
    for (const fixture of games) {
      // Leave one Gameweek 3 game between lower-ranked teams unplayed.
      if (!skipped && week.week === 3 && ![fixture.a, fixture.b].some((id) => winners.includes(id) || id === runnerUp)) {
        skipped = fixture;
        continue;
      }
      play(fixture);
    }
  }
  assert(skipped);
  // Unbeaten division leaders clinch before the Gameweek 7 draw, and wear their win face.
  await signIn();
  const outlook = await api("GET", path + "/projection");
  const status = new Map(outlook.rows.map((row) => [row.entry, row.status]));
  assert(winners.every((id) => status.get(id) === "qualified"), JSON.stringify(outlook.rows));
  assert(outlook.rows.some((row) => row.status === "eliminated"));
  assert.equal(outlook.faces[winners[0]].slot, "win");
  const out = outlook.rows.find((row) => row.status === "eliminated");
  assert.equal(outlook.faces[out.entry].slot, "loss");
  assert.equal(out.qualification, 0);
  // During the bye week the game is overdue, and the GW7 draw waits after the bye week too.
  t.mock.timers.setTime(weeks[6].opens + 3600000);
  clearTies();
  assert.equal(details().leagueCalendar.overdue, 1);
  t.mock.timers.setTime(weeks[6].closes + 3600000);
  clearTies();
  assert.equal(details().fixtures.filter((f) => f.session_round && f.status === "unreleased").length, 30, "GW7 waits for makeups");
  await api("POST", "fixtures/" + skipped.id + "/double-forfeit", {});
  clearTies();
  let c = details();
  const recorded = c.fixtures.find((f) => f.id === skipped.id);
  assert.equal(recorded.double_forfeit, 1);

  // GW7: three rounds of ten, every team once per round, no Swiss rematches and no same-rank duo meetings.
  const session = c.fixtures.filter((f) => f.session_round);
  assert(session.every((f) => f.status === "ready" && f.a && f.b));
  for (const round of [1, 2, 3]) {
    const games = session.filter((f) => f.session_round === round);
    assert.equal(games.length, 10);
    assert.equal(new Set(games.flatMap((f) => [f.a, f.b])).size, 20);
    assert.deepEqual(games.map((f) => f.court).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert(games.every((f) => f.wave === round));
  }
  const swiss = c.fixtures.filter((f) => f.stage === "league" && f.a && Math.floor(division.get(f.a) / 2) !== Math.floor(division.get(f.b) / 2));
  assert.equal(swiss.length, 40);
  assert.equal(new Set(swiss.map((f) => [f.a, f.b].sort((x, y) => x - y).join("/"))).size, 40);
  const ranks = c.settings.divisionRanks;
  assert(c.settings.sessionDraw.every((minor, index) => minor !== index + 1));
  const rankOf = (id) => ranks.flat().find((d) => d.includes(id)).indexOf(id) + 1;
  assert(session.filter((f) => f.session_round > 1).every((f) => rankOf(f.a) !== rankOf(f.b)));
  for (const id of division.keys()) {
    const mine = c.fixtures.filter((f) => f.stage === "league" && (f.a === id || f.b === id));
    assert.equal(mine.length, 22);
  }

  // Fewer courts split rounds into waves without double-booking, with Round 3 last.
  await api("PATCH", path + "/session", { courts: 4, start: "18:00" });
  c = details();
  const waves = Object.groupBy(c.fixtures.filter((f) => f.session_round), (f) => f.wave);
  assert.equal(Object.keys(waves).length, 9);
  for (const games of Object.values(waves)) {
    assert(games.length <= 4);
    assert.equal(new Set(games.map((f) => f.court)).size, games.length);
    assert.equal(new Set(games.flatMap((f) => [f.a, f.b])).size, 2 * games.length);
    assert.equal(new Set(games.map((f) => f.session_round)).size, 1);
  }
  const lastEarly = Math.max(...c.fixtures.filter((f) => f.session_round && f.session_round < 3).map((f) => f.wave));
  assert(c.fixtures.filter((f) => f.session_round === 3).every((f) => f.wave > lastEarly));
  assert.equal(c.leagueCalendar.session.start, "18:00");
  await api("PATCH", path + "/session", { courts: 10 });

  // No individual postponements; the rain date moves every session game.
  const blocked = await call("PATCH", "fixtures/" + session[0].id + "/schedule", { scheduled: weeks[7].opens + 7200000 });
  assert.equal(blocked.statusCode, 409);
  await api("PATCH", path + "/session", { rain: true });
  c = details();
  const rainDay = easternMidnight(ROTATION_CALENDAR.sessionRainDay);
  assert(c.fixtures.filter((f) => f.session_round).every((f) => f.window.opens === rainDay));
  t.mock.timers.setTime(weeks[7].opens + 3600000);
  assert.throws(() => play(session[0]), /scheduled window/);

  // The court sheet reads on a phone without sideways scrolling.
  const { chromium } = await import("@playwright/test");
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
    await page.request.post(base + "/api/login", { headers: { "x-mimelo-request": "1" },
      data: { identity: owner.handle, password: "RotationLeague!" } });
    await page.goto(base + "/competition.html?game=pickleball&id=" + league.id);
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    const sheet = page.getByRole("region", { name: "Gameweek 7 court sheet" });
    await sheet.getByRole("heading", { name: "Wave 3 · Round 3" }).waitFor();
    assert.equal(await sheet.locator(".court-list li").count(), 30);
    assert(await sheet.getByText("(rain date)").isVisible());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await sheet.getByRole("button", { name: "Session settings" }).click();
    await page.getByRole("dialog", { name: "Session settings" }).getByLabel("Courts").waitFor();
  } finally {
    await browser.close();
  }

  // Playoffs wait for all 30 session results.
  t.mock.timers.setTime(rainDay + 3600000);
  for (const fixture of session.slice(0, 29)) play(fixture);
  clearTies();
  assert.equal(details().fixtures.filter((f) => f.stage !== "league").length, 0);
  play(session[29]);
  clearTies();
  c = details();
  const [seeds] = c.settings.publishedPlayoffSeeds;
  assert.equal(seeds.length, 12);
  // NFL-style: the four division winners take seeds 1-4 and the byes, ahead of a runner-up with a better record.
  assert.deepEqual(new Set(seeds.slice(0, 4)), new Set(winners));
  assert.equal(seeds[4], runnerUp);
  const playoff = c.fixtures.filter((f) => f.stage !== "league");
  assert.equal(playoff.length, 11);
  const opening = playoff.filter((f) => f.round === 1).map((f) => [f.a, f.b].map((id) => seeds.indexOf(id) + 1).sort((a, b) => a - b));
  assert.deepEqual(opening.sort((a, b) => a[0] - b[0]), [[5, 12], [6, 11], [7, 10], [8, 9]]);
  t.mock.timers.setTime(easternMidnight(ROTATION_CALENDAR.playoffDay) + 3600000);
  while (c.state !== "completed") {
    const next = c.fixtures.find((f) => f.status === "ready");
    assert(next);
    play(next);
    c = details();
  }
  assert(c.champion);
});
