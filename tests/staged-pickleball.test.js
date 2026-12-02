import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";
import { advanceStagedLeagues, getCompetition, serializeCompetition } from "../server/competitions.js";
import { submit, accept, forfeit } from "../server/matches.js";
import { rankTable } from "../server/competition-table.js";
import { stagedSchedule, pairSwissTeams, validateStagedLayout, stagedCalendar, stagedFixtureWindow } from "../server/staged-pickleball.js";
import { calendarWeeks, easternMidnight, STAGED_LEAGUE, UVA_CALENDAR } from "../static/js/league-calendar.js";

const layoutFor = (size, options = {}) => ({
  preset: STAGED_LEAGUE,
  conferences: ["Blue", "Orange"].map((name, c) => ({
    name, divisions: ["North", "South"].map((name, d) => ({
      name, entries: Array.from({ length: size }, (_, i) => 1 + 2 * size * c + size * d + i),
    })),
  })),
  games: { division: 2 * (size - 1), conference: size, cross: 2 },
  divisionQualifiers: 2,
  wildcards: 1,
  calendar: { ...UVA_CALENDAR, ...options },
  crossovers: [],
});

test("the editable calendar preserves the UVA cutoffs, rotation and regular-season quotas", () => {
  const weeks = calendarWeeks(UVA_CALENDAR);
  assert.equal(new Date(weeks[4].closes).toISOString(), "2027-03-06T05:00:00.000Z");
  assert.equal(new Date(weeks[5].opens).toISOString(), "2027-03-15T04:00:00.000Z");
  assert.equal(new Date(easternMidnight("2027-03-14")).toISOString(), "2027-03-14T05:00:00.000Z");
  assert.equal(new Date(easternMidnight(UVA_CALENDAR.seedLock, true)).toISOString(), "2027-04-24T04:00:00.000Z");
  for (const size of [3, 4, 5]) {
    const layout = layoutFor(size);
    const matches = stagedSchedule(layout);
    assert.equal(matches.length, 6 * size ** 2);
    assert.equal(matches.filter((fixture) => fixture.a === null).length, 4 * size);
    const fixed = matches.filter((fixture) => fixture.a);
    for (const id of layout.conferences.flatMap((conf) => conf.divisions.flatMap((division) => division.entries))) {
      const opponents = fixed.filter((f) => [f.a, f.b].includes(id)).map((f) => f.a === id ? f.b : f.a);
      const sameDivision = layout.conferences.flatMap((conf) => conf.divisions).find((division) => division.entries.includes(id));
      assert.equal(opponents.length, 3 * size - 2);
      for (const other of sameDivision.entries.filter((entry) => entry !== id)) {
        assert.equal(opponents.filter((entry) => entry === other).length, 2);
      }
    }
  }
  const firstCrossover = stagedSchedule(layoutFor(4)).filter((fixture) => fixture.round === 2);
  assert.deepEqual(firstCrossover.slice(0, 4).map(({ a, b }) => [a, b]), [[1, 6], [2, 7], [3, 8], [4, 5]]);
  const conferenceA = [1500, 1300, 1100, 990].map((pairingValue, i) => ({ entry: i + 1, pairingValue }));
  const conferenceB = [1600, 1400, 1080, 950].map((pairingValue, i) => ({ entry: i + 5, pairingValue }));
  const previous = pairSwissTeams(conferenceA, conferenceB).map(([a, b]) => ({ a, b }));
  assert.deepEqual(pairSwissTeams(conferenceA, conferenceB, previous), [[1, 6], [2, 5], [3, 8], [4, 7]]);
  const wider = layoutFor(4, { weeks: UVA_CALENDAR.weeks.filter((week) => week.kind !== "swiss") });
  wider.games.cross = 0;
  wider.conferences.push({ name: "Green", divisions: [
    { name: "North", entries: [17, 18, 19, 20] }, { name: "South", entries: [21, 22, 23, 24] },
  ] });
  validateStagedLayout(wider);
  assert.equal(stagedSchedule(wider).length, 120);
  const standings = rankTable([
    { entry: 1, w: 3, d: 0, played: 6 },
    { entry: 2, w: 2, d: 0, played: 2 },
  ], [], ["pct", "points_difference", "points_for"], false, null, true);
  assert.equal(standings[0].entry, 2);
});

test("eight teams get one matchup per active week and a separate Week 9 makeup window", () => {
  const layout = layoutFor(2);
  layout.games.conference = 6;
  layout.divisionQualifiers = 1;
  validateStagedLayout(layout);
  const c = { settings: { conferenceLayout: layout } };
  const calendar = stagedCalendar(c);
  assert.deepEqual(calendar.weeks.map(({ kind }) => kind), [
    "division", "crossover", "crossover", "crossover", "swiss", "crossover", "crossover",
    "crossover", "makeup", "division", "swiss",
  ]);
  const afterSpringBreak = calendar.weeks.slice(5);
  assert(afterSpringBreak.slice(1).every((week, index) => week.opens === afterSpringBreak[index].closes));
  assert.equal(calendar.makeups, easternMidnight("2027-04-05"));
  assert.equal(calendar.makeupCloses, easternMidnight("2027-04-12"));
  const fixtures = stagedSchedule(layout);
  assert.equal(fixtures.length, 40);
  for (const { week, kind } of calendar.weeks) {
    const round = fixtures.filter((fixture) => fixture.round === week);
    assert.equal(round.length, kind === "makeup" ? 0 : 4);
    if (kind === "crossover") assert.equal(new Set(round.flatMap(({ a, b }) => [a, b])).size, 8);
  }
  const opponents = fixtures.filter(({ a, b }) => [a, b].includes(1)).map(({ a, b }) => a === 1 ? b : a);
  assert.deepEqual(opponents.sort(), [2, 2, 3, 3, 3, 4, 4, 4]);
  const moved = { stage: "league", round: 6, scheduled: calendar.makeups };
  assert.deepEqual(stagedFixtureWindow(c, moved), { opens: calendar.makeups, closes: calendar.makeupCloses });
  assert.equal(stagedFixtureWindow(c, { ...moved, round: 10 }).week, 10);
  assert.equal(stagedFixtureWindow(c, { ...moved, scheduled: calendar.makeupCloses }).week, 6);
});

test("the eight-team league releases both Swiss rounds and produces five conference playoff matches", async (t) => {
  const weeks = calendarWeeks(UVA_CALENDAR);
  t.mock.timers.enable({ apis: ["Date"], now: weeks[0].opens - 3600000 });
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const { db } = app;
  const password = "StagedLeagueFixture!";
  const owner = register(db, { name: "League organizer", handle: "league_organizer" }, await passwordHash(password), null, true);
  const fill = db.prepare("INSERT INTO players(name,created) VALUES(?,?)");
  const playerIds = [owner.player_id, ...Array.from({ length: 31 }, (_, index) => Number(fill.run("Player " + index, Date.now()).lastInsertRowid))];
  const signIn = async () => {
    const login = await app.inject({ method: "POST", url: "/api/login", headers: { "x-mimelo-request": "1" },
      payload: { identity: owner.handle, password } });
    assert.equal(login.statusCode, 200);
    return {
      "x-mimelo-request": "1", "x-csrf-token": login.json().csrf,
      cookie: login.cookies.map((cookie) => cookie.name + "=" + cookie.value).join("; "),
    };
  };
  let auth = await signIn();
  const api = async (method, path, payload) => {
    const response = await app.inject({ method, url: "/api/" + path, headers: auth, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const league = await api("POST", "competitions", {
    name: "UVA schedule test", game: "pickleball", format: "doubles", kind: "league",
    entries: Array.from({ length: 8 }, (_, index) => playerIds.slice(index * 2, index * 2 + 2)),
  });
  const path = "competitions/" + league.id;
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.request.post(base + "/api/login", {
      headers: { "x-mimelo-request": "1" }, data: { identity: owner.handle, password },
    });
    await page.goto(base + "/competition.html?game=pickleball&id=" + league.id);
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    await page.getByRole("button", { name: "Conferences and schedule" }).click();
    const dialog = page.getByRole("dialog", { name: "Conferences and schedule" });
    await dialog.getByLabel("Schedule", { exact: true }).selectOption(STAGED_LEAGUE);
    assert.equal(await dialog.getByLabel("Other conference", { exact: true }).inputValue(), "2");
    assert.equal(await dialog.getByLabel("Other divisions in conference", { exact: true }).inputValue(), "6");
    await dialog.getByRole("button", { name: "Add conference", exact: true }).click();
    await dialog.getByLabel("Conference 3", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Remove last conference" }).click();
    await dialog.getByLabel("Swiss pairing order").selectOption("elo");
    await dialog.getByLabel("Swiss pairing order").selectOption("standings");
    await dialog.getByLabel("Playoffs", { exact: true }).selectOption("combined");
    await dialog.getByLabel("Playoffs", { exact: true }).selectOption("conference");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "League calendar" }).waitFor();
    await page.getByRole("rowheader", { name: "Week 9 · Makeup week" }).waitFor();
  } finally {
    await browser.close();
  }
  let c = await api("POST", path + "/draw", {});
  assert.equal(c.fixtures.length, 40);
  assert.equal(c.fixtures.filter((match) => match.status === "unreleased").length, 8);
  assert.equal(c.settings.bestOf, 1);
  assert.deepEqual(c.settings.tieBreaks, ["pct", "points_difference", "points_for"]);
  const opening = c.fixtures.find((match) => match.status === "ready");
  const postponement = c.fixtures.find((match) => match.round === 6);
  await api("PATCH", "fixtures/" + postponement.id + "/schedule", { scheduled: weeks[8].opens + 3600000 });
  assert.throws(() => submit(db, "pickleball", { fixture: opening.id, score: { games: [{ a: 11, b: 3 }] } }, owner), /scheduled window/);
  const details = () => serializeCompetition(db, getCompetition(db, c.id));
  const clearTies = () => {
    for (let i = 0; i < 32; i++) {
      advanceStagedLeagues(db);
      const pending = details().qualificationPending[0];
      if (!pending) return;
      const chosen = [...pending.fixed, ...pending.allowed].slice(0, pending.count);
      db.prepare("INSERT INTO qualifications(competition_id,pool,entries,reason,actor,created) VALUES(?,?,?,?,?,?)")
        .run(c.id, pending.pool, JSON.stringify(chosen), "Organizer decision", owner.id, Date.now());
    }
    assert.fail("Expected all seeding ties to resolve.");
  };
  const post = (fixture, score) => {
    const match = submit(db, "pickleball", { fixture: fixture.id, score: { games: [score] } }, owner);
    accept(db, match.id, owner, 1);
  };
  for (const week of weeks) {
    t.mock.timers.setTime(week.opens + 3600000);
    clearTies();
    const fixtures = details().fixtures.filter((fixture) =>
      fixture.id === postponement.id ? week.kind === "makeup" : fixture.round === week.week);
    assert(fixtures.every((fixture) => fixture.status === "ready"), week.label);
    for (const fixture of fixtures) {
      if (fixture.id === opening.id) {
        forfeit(db, fixture.id, fixture.a, owner);
        const recorded = details().fixtures.find((row) => row.id === fixture.id);
        assert.deepEqual(recorded.score.games, [{ a: 11, b: 0, winner: 0 }]);
        continue;
      }
      const points = (fixture.id * 7) % 10;
      post(fixture, fixture.a < fixture.b ? { a: 11, b: points } : { a: points, b: 11 });
    }
  }
  clearTies();
  c = details();
  const swiss = c.fixtures.filter((f) => f.stage === "league" && weeks[f.round - 1].kind === "swiss");
  assert.equal(new Set(swiss.map(({ a, b }) => a + "/" + b)).size, 8);
  const playoff = c.fixtures.filter((f) => f.stage !== "league");
  assert.equal(playoff.length, 5);
  auth = await signIn();
  await api("PATCH", path + "/playoff-attendance", { attending: true });
  assert.equal(details().settings.playoffAttendance[1], true);
  await api("PATCH", path + "/playoff-day", { rain: true });
  assert.equal(details().leagueCalendar.playoffs.opens, easternMidnight(UVA_CALENDAR.rainDay));
  await api("PATCH", path + "/playoff-day", { rain: false });
  for (const [index, seeds] of c.settings.publishedPlayoffSeeds.entries()) {
    assert.equal(seeds.length, 3);
    assert.equal(new Set(seeds).size, 3);
    const playIn = playoff.find((fixture) => fixture.round === 1 && fixture.label.startsWith(c.settings.conferenceLayout.conferences[index].name));
    assert.deepEqual([playIn.a, playIn.b], seeds.slice(1));
    const conferenceFinal = playoff.find((fixture) => fixture.round === 2 && fixture.label.startsWith(c.settings.conferenceLayout.conferences[index].name));
    assert.equal(conferenceFinal.a, seeds[0]);
  }
  t.mock.timers.setTime(easternMidnight(UVA_CALENDAR.playoffDay) + 3600000);
  for (const fixture of playoff) assert.equal(fixture.bestOf, 1);
  while (c.state !== "completed") {
    const next = c.fixtures.find((fixture) => fixture.status === "ready");
    assert(next);
    post(next, { a: 11, b: 4 });
    c = details();
  }
  assert(c.champion);

  for (const playoffMode of ["conference", "combined"]) {
    t.mock.timers.setTime(weeks[0].opens - 3600000);
    auth = await signIn();
    const competition = await api("POST", "competitions", {
      name: "Expanded league " + playoffMode, game: "pickleball", format: "doubles", kind: "league",
      entries: Array.from({ length: 12 }, (_, index) => playerIds.slice(index * 2, index * 2 + 2)),
    });
    const ids = competition.entries.map((entry) => entry.id);
    const path = "competitions/" + competition.id;
    await api("PATCH", path + "/conferences", { layout: {
      preset: STAGED_LEAGUE,
      conferences: ["Blue", "Orange", "Green"].map((name, index) => ({ name, divisions: [
        { name: "Main", entries: ids.slice(index * 4, index * 4 + 4) },
      ] })),
      divisionQualifiers: 1, wildcards: 1, games: { division: 3, conference: 0, cross: 0 }, crossovers: [],
      calendar: { ...UVA_CALENDAR, weeks: [UVA_CALENDAR.weeks[0]], playoffMode },
    } });
    c = await api("POST", path + "/draw", {});
    t.mock.timers.setTime(weeks[0].opens + 3600000);
    for (const fixture of c.fixtures)
      post(fixture, fixture.a < fixture.b ? { a: 11, b: 4 } : { a: 4, b: 11 });
    clearTies();
    c = details();
    assert.equal(c.fixtures.filter((fixture) => fixture.stage !== "league").length, 5);
    assert.equal(c.settings.publishedPlayoffSeeds.length, playoffMode === "conference" ? 3 : 1);
    assert.equal(c.settings.publishedPlayoffSeeds.flat().length, 6);
  }
});
