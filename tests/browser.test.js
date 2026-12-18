import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/app.js";
import { issueLink, passwordHash, register } from "../server/auth.js";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.MIMELO_PLAYWRIGHT_MODULE || "@playwright/test",
);
async function choosePlayer(page, selector, id) {
  const player = await page.evaluate((id) => APP.api("players/" + id), id);
  const search = page.locator(selector + "-search");
  await search.fill(player.name);
  await page
    .locator(selector + "-search-results")
    .getByRole("option")
    .filter({ hasText: player.name })
    .click();
  assert.equal(await page.locator(selector).inputValue(), String(id));
}
async function openNavigation(page) {
  if (
    (await page.locator(".app-body").getAttribute("data-nav-open")) === "true"
  )
    return;
  const menu = page.locator(".navigation-menu");
  // These flows test the destination screens. Keep setup stable under CI load;
  // actual pointer/touch behavior is exercised by navigation.test.js.
  if (await menu.isVisible()) {
    await menu.focus();
    await page.keyboard.press("Enter");
  } else await page.locator(".navigation-edge").focus();
  try {
    await page.waitForFunction(
      () => document.querySelector(".app-body").dataset.navOpen === "true",
    );
  } catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href,
      viewport: [innerWidth, innerHeight],
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      touchNavigation: matchMedia("(max-width: 1024px), (hover: none)").matches,
      navigation: { ...document.querySelector(".app-body").dataset },
      menuVisible: !!document.querySelector(".navigation-menu").getClientRects()
        .length,
      menuExpanded: document
        .querySelector(".navigation-menu")
        .getAttribute("aria-expanded"),
      sidebarHidden: document
        .querySelector(".sidebar")
        .getAttribute("aria-hidden"),
      activeElement: document.activeElement.className,
    }));
    error.message += "\nNavigation state: " + JSON.stringify(state);
    throw error;
  }
}

test("template screens and live workflows at desktop and mobile widths", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const pw = await passwordHash("BrowserPassword!");
  const admin = register(
      app.db,
      { name: "Test Admin", handle: "testadmin" },
      pw,
      null,
      true,
    ),
    other = register(app.db, { name: "Test Opponent", handle: "opponent" }, pw);
  const browser = await chromium.launch({ headless: true });
  t.after(async () => {
    await browser.close();
  });
  const ctx = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await ctx.newPage(),
    errors = [],
    failed = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log("Browser error:", e.message);
  });
  page.on("response", (r) => {
    if (r.status() >= 500) failed.push(r.url());
    if (r.status() === 429) console.log("Rate limited", r.url());
  });
  page.on("dialog", (d) => d.accept());
  mkdirSync("artifacts", { recursive: true });
  async function ready() {
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    assert.equal(
      await page.locator(".demo-note,.sample-tag").count(),
      0,
      "Template notices never remain in the live UI.",
    );
    assert(
      !/demo only|static mockup|sample account|sample data/i.test(
        await page.locator("body").innerText(),
      ),
      "Live screens do not claim to be a demo.",
    );
  }
  async function visit(path) {
    await page.goto(base + path);
    await ready();
    assert.equal(
      await page.locator("#load-error").count(),
      0,
      await page.locator("body").textContent(),
    );
  }
  async function noOverflow() {
    const ok = await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    );
    if (!ok) {
      await page.screenshot({ path: "artifacts/overflow.png", fullPage: true });
      console.log(
        await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
          items: [...document.querySelectorAll("body *")]
            .filter(
              (e) =>
                e.getBoundingClientRect().right > innerWidth + 1 &&
                e.getBoundingClientRect().width > 0,
            )
            .slice(0, 12)
            .map((e) => ({
              tag: e.tagName,
              cls: e.className,
              width: e.getBoundingClientRect().width,
              right: e.getBoundingClientRect().right,
            })),
        })),
      );
    }
    assert(ok, "Overflow " + page.url());
  }
  await visit("/login.html");
  assert.equal(await page.locator(".auth-visual").count(), 1);
  await page.screenshot({
    path: "artifacts/login-desktop.png",
    fullPage: true,
  });
  await page.locator("#login-email").fill("testadmin");
  await page.locator("#login-password").fill("BrowserPassword!");
  await page.locator("#login-form button[type=submit]").click();
  await page.waitForURL(base + "/");
  await ready();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const path of [
      "/",
      "/players.html",
      "/account.html",
      "/admin.html",
      "/player.html?player=" + admin.player_id + "&game=tennis",
    ]) {
      await visit(path);
      await noOverflow();
    }
    for (const game of ["eafc27", "madden27", "tennis", "tt", "smash"]) {
      await visit("/game.html?game=" + game);
      await noOverflow();
      await page.screenshot({
        path: `artifacts/${game}-${width}.png`,
        fullPage: true,
      });
      for (const view of [
        "matches",
        "rankings",
        "competitions",
        "record",
        "review",
      ]) {
        await openNavigation(page);
        await page.locator(`.sidebar [data-view="${view}"]`).click();
        assert.equal(
          await page.locator(".app-body").getAttribute("data-nav-open"),
          "false",
        );
        await noOverflow();
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await visit("/game.html?game=tennis&view=record");
  await choosePlayer(page, "#field-p00", admin.player_id);
  await choosePlayer(page, "#field-p10", other.player_id);
  await page.locator("#field-bestOf").selectOption("1");
  await page.locator("#field-score0a").fill("6");
  await page.locator("#field-score0b").fill("2");
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/match=/);
  await ready();
  await page.locator("dialog[open] [data-action=accept]").click();
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM ratings").get().n, 0);
  const m = app.db.prepare("SELECT * FROM matches").get();
  await page.locator(`[data-match="${m.id}"]`).first().click();
  await page.locator("dialog[open] [data-action=elo]").click();
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM ratings").get().n, 2);
  await visit("/player.html?game=tennis&player=" + admin.player_id);
  assert.match(await page.locator("[data-player-elo]").innerText(), /\?$/);
  assert.equal(
    await page.locator(".player-elo .label").textContent(),
    "Provisional · 1 of 8 rated matches",
  );
  assert.equal(await page.locator("#match-count").innerText(), "1 match");
  await visit("/game.html?game=tennis&view=rankings");
  assert.equal(await page.locator("#elo-body .num").count(), 0);
  await page.locator('#ranking-filters input[value="Provisional"]').check();
  await page.locator("#elo-body .num").first().waitFor();
  assert.match(await page.locator("#elo-body .num").first().innerText(), /\?$/);
  assert.equal(
    await page.evaluate(() =>
      UI.elo({ elo: 1200, provisional: false }).endsWith("?"),
    ),
    false,
  );

  await visit("/game.html?game=tennis&view=competitions");
  await page.locator("#comp-new").click();
  await page.locator("#comp-name").fill("Browser Cup");
  await page.locator("input[name=comp-format][value=knockout]").check();
  await page.locator("#comp-next").click();
  await page.locator("#comp-players input").first().check();
  await page.locator("#comp-players input").nth(1).check();
  await page.locator("#comp-create").click();
  await page.waitForURL(/competition.html/);
  await ready();
  await page.locator("[data-action=draw]").click();
  await page.locator("#ct-fixtures").click();
  await page.locator("#fixture-groups summary").first().click();
  await page.locator("#fixture-groups [data-fixture-preview]").first().click();
  const preview = page.getByRole("dialog", { name: "Pre-match summary" });
  const recordResult = preview.getByRole("link", { name: "Record result" });
  await recordResult.waitFor();
  assert.equal(await preview.locator(".match-main-score").innerText(), "vs");
  await recordResult.click();
  await page.waitForURL(/view=record/);
  await ready();
  await page.locator("#field-score0a").fill("6");
  await page.locator("#field-score0b").fill("0");
  await page.locator("#field-score1a").fill("6");
  await page.locator("#field-score1b").fill("0");
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/competition\.html.*view=bracket/);
  await ready();
  assert.equal(new URL(page.url()).searchParams.get("view"), "bracket");
  await noOverflow();
  await page.screenshot({
    path: "artifacts/competition-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 1000 });
  await visit("/game.html?game=tennis&view=review");
  const acceptAll = page.getByRole("button", { name: "Accept all matches" });
  const checkAll = page.getByRole("button", { name: "Check off all Elo" });
  assert(await checkAll.isDisabled());
  await acceptAll.click();
  await page.locator("#toast").filter({ hasText: "1 match accepted." }).waitFor();
  await page.locator("#locked-body [data-match]").waitFor();
  assert(await acceptAll.isDisabled());
  assert(await checkAll.isEnabled());
  await noOverflow();
  await checkAll.click();
  await page.locator("#toast").filter({ hasText: "1 Elo checkoffs completed." }).waitFor();
  await page.locator("#locked-body [data-match]").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await visit("/account.html");
  await page.locator("#acct-name").fill("Renamed Admin");
  await page.locator("#profile-form button[type=submit]").click();
  await page.locator("#toast").filter({ hasText: "Profile saved" }).waitFor();
  assert.equal(
    app.db.prepare("SELECT name FROM players WHERE id=?").get(admin.player_id)
      .name,
    "Renamed Admin",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
});

test("public browsing, optional-email invited signup and all sport recording forms", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const pw = await passwordHash("BrowserPassword!"),
    users = [];
  for (let i = 0; i < 4; i++)
    users.push(
      register(
        app.db,
        { name: "Browser Player " + i, handle: "sportplayer" + i },
        pw,
        null,
        i === 0,
      ),
    );
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({
      viewport: { width: 390, height: 1000 },
    }),
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const ready = () =>
    page.waitForFunction(() => document.body.dataset.ready === "true");
  const visit = async (path) => {
    await page.goto(base + path);
    await ready();
    assert.equal(await page.locator("#load-error").count(), 0);
  };
  for (const path of [
    "/",
    "/players.html",
    "/game.html?game=smash",
    "/player.html?game=tennis&player=" + users[1].player_id,
  ])
    await visit(path);
  await visit("/login.html");
  assert.equal(await page.locator("#lt-register").count(), 0);
  const invitation = issueLink(app.db, "invite", 0, users[0]);
  await visit(invitation.url);
  await page.locator("#reg-name").fill("Invited Player");
  await page.locator("#reg-handle").fill("invitedplayer");
  await page.locator("#reg-password").fill("InvitedPassword!");
  await page.locator("#register-form button[type=submit]").click();
  await page.waitForURL(base + "/");
  await ready();
  assert.equal(
    app.db
      .prepare("SELECT email FROM accounts WHERE handle=?")
      .get("invitedplayer").email,
    null,
  );
  await page.evaluate(() => APP.api("logout", {}));
  await visit("/login.html");
  await page.locator("#login-email").fill("sportplayer0");
  await page.locator("#login-password").fill("BrowserPassword!");
  await page.locator("#login-form button[type=submit]").click();
  await page.waitForURL(base + "/");
  await ready();
  await page.evaluate(async () => {
    await APP.api("teams/eafc27", {
      code: "ALP",
      name: "Alpha Club",
      overall: 85,
      gender: "Men",
      league: "Premier League",
      nation: "England",
    });
    await APP.api("teams/eafc27", {
      code: "BET",
      name: "Beta Club",
      overall: 87,
    });
    await APP.api("teams/eafc27", {
      code: "WOM",
      name: "Women's Club",
      overall: 84,
      gender: "Women",
    });
  });
  await visit("/game.html?game=eafc27&view=record");
  await choosePlayer(page, "#r-p1", users[0].player_id);
  assert.equal(await page.locator("#r-p2").isVisible(), false);
  await page.locator("#r-p2-search").fill("Nobody matches this name");
  await page
    .locator("#r-p2-search-results")
    .getByText("No matches found. Try another name.")
    .waitFor();
  assert.equal(await page.locator("#r-p2").inputValue(), "");
  assert.equal(
    await page.locator("#r-p2-search").evaluate((el) => el.validity.valid),
    false,
  );
  await page.locator("#r-p2-search").fill("sportplayer1");
  await page.locator("#r-p2-search-results [role=option]").waitFor();
  await page.locator("#r-p2-search").press("ArrowDown");
  await page.locator("#r-p2-search").press("Enter");
  assert.equal(
    await page.locator("#r-p2").inputValue(),
    String(users[1].player_id),
  );
  assert.equal(
    await page.locator("#r-p2-search").getAttribute("aria-expanded"),
    "false",
  );
  const selector = page.getByRole("dialog", { name: "Select teams" });
  const home = selector.getByRole("region", { name: "Home team" });
  const away = selector.getByRole("region", { name: "Away team" });
  const applyTeams = selector.getByRole("button", { name: "Use these teams" });
  await page.locator("#team-btn1").click();
  await selector.waitFor({ state: "visible" });
  assert.match(await home.locator("header").innerText(), /Browser Player 0/);
  assert.match(await away.locator("header").innerText(), /Browser Player 1/);
  await home.getByLabel("Country").selectOption("England");
  await home.getByRole("heading", { name: "Alpha Club" }).waitFor();
  assert.match(await home.locator(".fc-team-country-flag").getAttribute("src"), /flags\/england\.svg/);
  await home.getByRole("img", { name: "5 out of 5 stars" }).waitFor();
  assert.equal(await home.locator("[data-overall]").textContent(), "85");
  await away.getByRole("button", { name: "Next away club" }).click();
  await away.getByRole("heading", { name: "Beta Club" }).waitFor();
  await home.getByRole("heading", { name: "Alpha Club" }).waitFor();
  assert.equal(await selector.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), true);
  await page.screenshot({ path: "artifacts/fc-team-selector-mobile.png", fullPage: true });
  await applyTeams.click();
  assert.match(await page.locator("#team-btn1").innerText(), /Alpha Club/);
  assert.match(await page.locator("#team-btn2").innerText(), /Beta Club/);

  await page.locator("#team-btn2").click();
  await selector.waitFor({ state: "visible" });
  await away.getByRole("heading", { name: "Beta Club" }).waitFor();
  await away.getByLabel("Category").selectOption("women");
  await away.getByRole("heading", { name: "Women's Club" }).waitFor();
  await away.getByRole("img", { name: "4.5 out of 5 stars" }).waitFor();
  await away.getByText("Find a team", { exact: true }).click();
  const search = away.getByRole("searchbox", { name: "Search away teams by name or code" });
  await search.fill("no such club");
  await away.getByText("No matching teams.").waitFor();
  await search.fill("WOM");
  await away.getByRole("button", { name: "Women's Club", exact: true }).click();
  await home.getByRole("heading", { name: "Alpha Club" }).waitFor();
  await selector.getByRole("button", { name: "Cancel" }).click();
  await page.locator("#team-btn2").click();
  await away.getByRole("heading", { name: "Beta Club" }).waitFor();
  await away.getByText("Find a team", { exact: true }).click();
  assert.equal(await search.inputValue(), "");
  await selector.getByRole("button", { name: "Close" }).click();
  await page.locator("#r-s1").fill("6");
  await page.locator("#r-s2").fill("1");
  assert.equal(
    await page.locator("#record-fc-score").innerText(),
    "Browser Player 0\nALP\n6 - 1\nBET\nBrowser Player 1",
  );
  await page.screenshot({
    path: "artifacts/fc-record-mobile.png",
    fullPage: true,
  });
  await openNavigation(page);
  assert.equal(
    await page.locator(".navigation-menu").getAttribute("aria-expanded"),
    "true",
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator(".navigation-menu").getAttribute("aria-expanded"),
    "false",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(
    await page.locator(".navigation-menu").getAttribute("aria-expanded"),
    "false",
  );
  await page.screenshot({
    path: "artifacts/fc-record-desktop.png",
    fullPage: true,
  });
  await page.waitForFunction(() =>
    document.querySelector("#sum-elo-note").textContent.includes("Estimate"),
  );
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/match=/);
  await ready();
  assert.equal(
    app.db.prepare("SELECT a_score FROM matches WHERE game='eafc27'").get()
      .a_score,
    6,
  );
  const scoreline = page.locator("dialog[open] .match-overview-identities");
  assert.match(await scoreline.locator(".score").innerText(), /^6\s+-\s+1$/);
  assert.equal(
    (await page.locator("dialog[open]").innerText()).match(/6\s+-\s+1/g)?.length,
    1,
  );
  assert.deepEqual(await scoreline.locator(".match-overview-person").allTextContents(), [
    "Browser Player 0",
    "Browser Player 1",
  ]);
  assert.deepEqual(await scoreline.locator(".match-overview-club-name").allTextContents(), [
    "Alpha Club",
    "Beta Club",
  ]);
  assert.deepEqual(await scoreline.locator(".match-overview-overall").allTextContents(), [
    "85 OVR",
    "87 OVR",
  ]);
  const scoreBox = await scoreline.locator(".score").boundingBox();
  const lineBox = await scoreline.boundingBox();
  assert(Math.abs(scoreBox.x + scoreBox.width / 2 - lineBox.x - lineBox.width / 2) < 2);
  await page.locator('dialog[open] [data-action="edit"]').click();
  await page.waitForURL(/edit=/);
  await ready();
  assert.equal(
    await page.locator("#r-p2-search").inputValue(),
    "Browser Player 1",
  );
  assert.equal(await page.locator("#r-p2-search").isDisabled(), true);
  await page.setViewportSize({ width: 390, height: 1000 });
  await visit("/game.html?game=tt&view=record");
  await choosePlayer(page, "#field-p10", users[1].player_id);
  await page.locator("#field-bestOf").selectOption("1");
  await page.locator("#field-target").selectOption("21");
  await page.locator("#field-score0a").fill("23");
  await page.locator("#field-score0b").fill("21");
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/match=/);
  await ready();
  assert.equal(
    JSON.parse(
      app.db.prepare("SELECT score FROM matches WHERE game='tt'").get().score,
    ).target,
    21,
  );
  await visit("/game.html?game=smash&view=record");
  await page.locator("#field-record-format").selectOption("doubles");
  await page.locator("#field-p01-search").waitFor();
  for (let side = 0; side < 2; side++)
    for (let i = 0; i < 2; i++)
      await choosePlayer(
        page,
        `#field-p${side}${i}`,
        users[side * 2 + i].player_id,
      );
  await page.locator("#field-bestOf").selectOption("1");
  await page.locator("#field-score0a").fill("6");
  await page.locator("#field-score0b").fill("4");
  for (let i = 0; i < 4; i++) {
    await page.locator(`[data-game="0"][data-pick="fighter${i}"]`).click();
    await page.locator(".smash-roster-tile").nth(i).click();
  }
  await page.locator('[data-game="0"][data-pick="stage"]').click();
  await page.getByRole("button", { name: "Battlefield", exact: true }).click();
  assert.equal(await page.locator("#jv0").count(), 0);
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/match=/);
  await ready();
  assert.equal(
    app.db.prepare("SELECT format FROM matches WHERE game='smash'").get()
      .format,
    "doubles",
  );
  assert.equal(await page.locator("dialog[open] .smash-scoreboard").count(), 1);
  await page.screenshot({
    path: "artifacts/smash-result-mobile.png",
    fullPage: true,
  });
  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Temporarily unavailable" }),
    }),
  );
  await page.goto(base + "/");
  await page.locator("#load-error").waitFor();
  assert.equal(
    await page.locator(".home-players,.result-line,.auth-board").count(),
    0,
  );
  assert.deepEqual(errors, []);
});

test("long EAFC names stay readable in mobile match cards and dialogs", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const match = {
    id: 99,
    format: "singles",
    context: {
      kind: "fc",
      competition: null,
      sides: [0, 1].map((side) => ({
        side,
        elo: 1000,
        provisional: true,
        form: [],
      })),
      h2h: { meetings: 0, a: 0, draws: 0, b: 0 },
      odds: {
        provisional: true,
        draw_history: 0,
        outcomes: [
          { side: 0, probability: 0.4, decimal: 2.5 },
          { side: null, probability: 0.2, decimal: 5 },
          { side: 1, probability: 0.4, decimal: 2.5 },
        ],
      },
    },
    game: "eafc27",
    submitted: Date.now(),
    status: "accepted",
    a_score: 6,
    b_score: 1,
    score: { a: 6, b: 1 },
    participants: [
      { id: 1, side: 0, name: "Bashar Ibrahimi" },
      { id: 2, side: 1, name: "Mimo" },
    ],
    teams: [
      { name: "Hull City", code: "HUL" },
      { name: "Aston Villa", code: "AVL" },
    ],
    elo_enabled: true,
    elo_checked: true,
    ledger: [],
    permissions: {},
  };
  await page.route("**/api/matches**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).pathname.endsWith("/99")
        ? match
        : { rows: [match], total: 1, limit: 50, offset: 0 },
    }),
  );
  for (const width of [320, 390, 640, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + "/game.html?game=eafc27&view=matches");
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    const row = page.locator("#matches-body tr");
    assert.equal(await row.locator(".score").innerText(), "6 - 1");
    assert.deepEqual(
      await page.locator('[data-view-panel="matches"] th').allTextContents(),
      ["Date", "Match", "Competition", "Status"],
    );
    assert.equal(
      await row.locator('[data-label="Status"]').innerText(),
      "Accepted · Elo checked",
    );
    assert(
      await row.evaluate((el) => {
        const wrap = el.closest(".table-wrap");
        return wrap.scrollWidth <= wrap.clientWidth + 1;
      }),
      `Match summaries should fit at ${width}px`,
    );
    if (width <= 640) {
      assert(
        await row.evaluate((el) => el.getBoundingClientRect().height < 330),
        "A name must not turn a match into a tall column of letters",
      );
    }
    const checkName = async (scope, expected) => {
      const name = scope.locator(".fc-player .match-score-person > span:last-child").first();
      assert.equal(await name.innerText(), expected);
      assert(
        await name.evaluate(
          (el) =>
            el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) * 3,
        ),
        `Names should fit in at most three lines at ${width}px`,
      );
    };
    await checkName(row, "Bashar Ibrahimi");
    if (width === 768) continue;
    await row.locator("[data-match]").click();
    const dialog = page.locator("dialog[open]");
    const identity = dialog.locator('.match-overview-side[data-side="0"] .match-overview-person > span').first();
    assert.equal(await identity.innerText(), "Bashar Ibrahimi");
    assert(
      await identity.evaluate((el) => el.clientHeight <= 3 * parseFloat(getComputedStyle(el).lineHeight)),
      `The full name should fit in at most three lines at ${width}px`,
    );
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.screenshot({
      path: `artifacts/long-name-match-${width}.png`,
      fullPage: true,
    });
    await dialog.locator(".dialog-close").click();
  }
});

test("game banners adapt to the view and dark mode shares neutral surfaces", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let darkSurfaces;
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const game of [
        "eafc27",
        "smash",
        "tennis",
        "tt",
        "pickleball",
      ]) {
        await page.goto(base + "/game.html?game=" + game);
        await page.waitForFunction(
          () => document.body.dataset.ready === "true",
        );
        assert.equal(await page.locator("#load-error").count(), 0);
        const banner = page.locator(".game-identity"),
          logo = banner.locator("img");
        assert.equal(await banner.getAttribute("data-size"), "large");
        await logo.evaluate((img) => img.decode());
        const largeHeight = await banner.evaluate(
          (el) => el.getBoundingClientRect().height,
        );
        assert(
          width <= 700
            ? largeHeight >= 100 && largeHeight < 150
            : largeHeight >= 150,
        );
        assert(
          await logo.evaluate(
            (img) =>
              img.naturalWidth > 0 &&
              getComputedStyle(img).objectFit === "contain",
          ),
        );
        assert.equal(
          await page
            .locator(".logo-plate")
            .first()
            .evaluate((el) => getComputedStyle(el).backgroundColor),
          "rgba(0, 0, 0, 0)",
        );
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        );
        if (colorScheme === "dark") {
          const surfaces = await page.evaluate(() => {
            const style = getComputedStyle(document.body);
            return ["--bg", "--surface", "--surface-2", "--line", "--ink"].map(
              (key) => style.getPropertyValue(key).trim(),
            );
          });
          darkSurfaces ||= surfaces;
          assert.deepEqual(
            surfaces,
            darkSurfaces,
            "Only accents should vary by game in dark mode",
          );
        }
        await page.screenshot({
          path: `artifacts/banner-${game}-${colorScheme}-${width}.png`,
          fullPage: true,
        });
        await openNavigation(page);
        await page.locator('.sidebar [data-view="matches"]').click();
        assert.equal(await banner.getAttribute("data-size"), "compact");
        await page.waitForFunction(
          (height) =>
            document.querySelector(".game-identity").getBoundingClientRect()
              .height < height,
          largeHeight,
        );
        assert(
          (await banner.evaluate((el) => el.getBoundingClientRect().height)) <
            largeHeight,
          `${game} ${colorScheme} ${width}: compact header must shrink from ${largeHeight}px`,
        );
        assert.equal(await page.locator(".game-identity").count(), 1);
        await page.screenshot({
          path: `artifacts/header-${game}-${colorScheme}-${width}.png`,
        });
      }
    }
  }
  assert.deepEqual(errors, []);
});

test("Madden appears after EA FC and records a final score with teams and overtime", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const pw = await passwordHash("MaddenPassword!");
  const users = [0, 1].map((i) =>
    register(app.db, { name: "Madden Player " + i, handle: "madden" + i }, pw, null, i === 0));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const ready = () => page.waitForFunction(() => document.body.dataset.ready === "true");
  await page.goto(base + "/");
  await ready();
  const cards = await page.locator(".games-grid a.game-card").evaluateAll((links) =>
    links.map((link) => new URL(link.href).searchParams.get("game") || "eafc27"));
  assert.deepEqual(cards.slice(0, 2), ["eafc27", "madden27"]);
  await page.evaluate(async () => {
    const session = await APP.api("login", { identity: "madden0", password: "MaddenPassword!" });
    APP.csrf = session.csrf;
    // The 66 catalog teams are seeded; classic teams are added by admins.
    await APP.api("teams/madden27", { code: "CHI-85", name: "1985 Chicago Bears", overall: 95, nation: "NFC", league: "NFC Central", category: "classic" });
  });
  await page.goto(base + "/game.html?game=madden27&view=record");
  await ready();
  assert.equal(await page.evaluate(() => document.body.dataset.game), "madden27");
  assert.equal(await page.locator("#r-pens").count(), 0);
  assert.equal(await page.locator("#r-red1").count(), 0);
  assert.match(await page.locator("#r-aet + .check-copy").innerText(), /overtime/i);
  await choosePlayer(page, "#r-p2", users[1].player_id);
  const selector = page.getByRole("dialog", { name: "Select teams" });
  const home = selector.getByRole("region", { name: "Home team" });
  const away = selector.getByRole("region", { name: "Away team" });
  await page.locator("#team-btn1").click();
  await selector.waitFor({ state: "visible" });
  assert.deepEqual(await home.getByLabel("Category").locator("option").allTextContents(),
    ["Current", "All-Time", "Classic", "Pro Bowl"]);
  await home.getByLabel("Conference").selectOption("AFC");
  await home.getByRole("heading", { name: "Baltimore Ravens" }).waitFor();
  await home.getByText("Find a team", { exact: true }).click();
  await home.getByRole("searchbox", { name: "Search home teams by name or code" }).fill("Chiefs");
  await home.getByRole("button", { name: "Kansas City Chiefs", exact: true }).click();
  await home.getByRole("heading", { name: "Kansas City Chiefs" }).waitFor();
  // Bundled franchise logo and EA launch overall.
  assert.match(await home.locator(".fc-team-crest img").getAttribute("src"), /assets\/madden\/kc\.webp$/);
  assert.match(await home.locator(".fc-team-rating").innerText(), /84/);
  await away.getByLabel("Category").selectOption("classic");
  await away.getByRole("heading", { name: "1985 Chicago Bears" }).waitFor();
  await away.getByLabel("Category").selectOption("current");
  await away.getByLabel("Conference").selectOption("NFC");
  await away.getByText("Find a team", { exact: true }).click();
  await away.getByRole("searchbox", { name: "Search away teams by name or code" }).fill("49ers");
  await away.getByRole("button", { name: "San Francisco 49ers", exact: true }).click();
  await away.getByRole("heading", { name: "San Francisco 49ers" }).waitFor();
  await selector.getByRole("button", { name: "Use these teams" }).click();
  await page.locator("#r-s1").fill("27");
  await page.locator("#r-s2").fill("24");
  await page.locator("#r-aet").check();
  await page.waitForFunction(() =>
    document.querySelector("#sum-elo-note").textContent.includes("Estimate"));
  await page.locator("#record-form button[type=submit]").click();
  await page.waitForURL(/match=/);
  await ready();
  const saved = app.db.prepare("SELECT a_score,b_score,score FROM matches WHERE game='madden27'").get();
  assert.deepEqual([saved.a_score, saved.b_score, JSON.parse(saved.score).ot], [27, 24, true]);
  const overview = page.locator("dialog[open]");
  assert.match(await overview.innerText(), /84\s*OVR/);
  assert.match(await overview.innerText(), /OT/);
});
