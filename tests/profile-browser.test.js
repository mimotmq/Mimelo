import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";

test("global profiles show real game records, nationalities use flags, and admins manage player photos", async (t) => {
  const uploads = mkdtempSync(join(tmpdir(), "mimelo-profile-browser-"));
  const app = await createApp({ database: ":memory:", uploads });
  const hash = await passwordHash("ProfileBrowserPassword!");
  const users = ["Alex Morgan", "Jordan Smith", "No Games Yet"].map((name, i) =>
    register(
      app.db,
      { name, handle: "profilebrowser" + i },
      hash,
      null,
      i === 0,
    ),
  );
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await app.close();
    rmSync(uploads, { recursive: true, force: true });
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const login = await context.request.post(base + "/api/login", {
    headers: { "x-mimelo-request": "1" },
    data: { identity: users[0].handle, password: "ProfileBrowserPassword!" },
  });
  const headers = {
    "x-mimelo-request": "1",
    "x-csrf-token": (await login.json()).csrf,
  };
  async function call(path, data, method = "POST") {
    const response = await context.request.fetch(base + "/api/" + path, {
      method,
      headers,
      ...(data === undefined ? {} : { data }),
    });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  }
  await call(
    "me",
    {
      profile: {
        nationalities: ["Lebanon", "Syria"],
        favoriteTeam: "Manchester United",
        tag: "ExampleTag",
        mains: "Link, Kirby",
      },
    },
    "PATCH",
  );
  app.db
    .prepare("UPDATE players SET profile=? WHERE id=?")
    .run(
      JSON.stringify({ nationalities: ["Canada"], nationality: "Canada", markers: ["UVA"] }),
      users[1].player_id,
    );
  for (const game of ["tennis", "tt", "pickleball"]) {
    const match = await call(`games/${game}/matches`, {
      format: "singles",
      sides: [[users[0].player_id], [users[1].player_id]],
      score: {
        bestOf: 1,
        ...(game === "tennis" ? {} : { target: 11 }),
        games: [{ a: game === "tennis" ? 6 : 11, b: 2 }],
      },
    });
    await call(`matches/${match.id}/accept`, { revision: 1 });
    await call(`matches/${match.id}/elo`, { revision: 1 });
  }
  const fill = await call("players", { name: "Photo Fill-in" });
  mkdirSync("artifacts", { recursive: true });
  async function visit(path) {
    await page.goto(base + path);
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator("#load-error").count(), 0);
  }
  async function fits() {
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      page.url() + " overflows the viewport",
    );
  }
  for (const width of [1440, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await visit("/");
    const geometry = await page
      .locator(".games-grid .game-card")
      .evaluateAll((cards) =>
        cards.map((card) => ({
          width: card.getBoundingClientRect().width,
          height: card.getBoundingClientRect().height,
          cta: card
            .querySelector(".game-card-cta")
            .getBoundingClientRect()
            .toJSON(),
          transform: getComputedStyle(card.querySelector(".game-card-cta"))
            .textTransform,
          arrows: card.querySelectorAll(".game-card-cta svg").length,
        })),
      );
    assert.equal(geometry.length, 6);
    for (const card of geometry) {
      assert(Math.abs(card.width - geometry[0].width) <= 1);
      assert(Math.abs(card.height - geometry[0].height) <= 1);
      assert.equal(card.cta.width, geometry[0].cta.width);
      assert.equal(card.transform, "none");
      assert.equal(card.arrows, 1);
    }
    await fits();
    await page
      .locator(".games-grid")
      .screenshot({ path: `artifacts/uniform-home-games-${width}.png` });
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await visit(`/player.html?player=${users[0].player_id}`);
    assert.equal(await page.locator(".game-identity,.sidebar [data-view=matches]").count(), 0);
    assert.match(await page.locator(".breadcrumb").innerText(), /Home/);
    assert.equal(await page.locator("[data-profile-game]").count(), 3);
    assert.equal(
      await page.locator('.profile-game-card[href*="eafc"]').count(),
      0,
    );
    assert.equal(await page.locator("#player-flairs .country-flag").count(), 2);
    await fits();
    await page.screenshot({
      path: `artifacts/player-all-games-${width}.png`,
      fullPage: true,
    });
    await page.locator('[data-profile-game="tennis"]').click();
    await page.waitForFunction(() => document.body.dataset.ready === "true");
    assert.equal(
      await page
        .locator(
          '[data-profile-flair="favoriteTeam"],[data-profile-flair="mains"]',
        )
        .count(),
      0,
    );
    assert(!/Peak/.test(await page.locator(".player-hero").innerText()));
    assert.equal(await page.locator("#recent-body .country-flag").count(), 3);
    await fits();
    await page.screenshot({
      path: `artifacts/player-tennis-flags-${width}.png`,
      fullPage: true,
    });
    await visit(`/player.html?player=${users[2].player_id}`);
    assert.match(
      await page.locator("main").innerText(),
      /No recorded games yet/,
    );
    assert(!/1,000|1000|Peak/.test(await page.locator("main").innerText()));
    await visit(`/player.html?player=${users[2].player_id}&game=tennis`);
    assert.match(await page.locator("main").innerText(), /No matches recorded/);
    assert.equal(await page.locator("#spark-wrap").isVisible(), false);
    await visit("/account.html");
    assert.equal(await page.locator(".game-identity,.sidebar [data-view=matches]").count(), 0);
    assert(!/EA FC 27/.test(await page.locator(".breadcrumb").innerText()));
    assert.equal(await page.locator("#field-nationality option").count(), 250);
    await page
      .locator("#field-nationality-secondary")
      .selectOption("United States");
    assert.equal(
      await page
        .locator('#field-nationality option[value="United States"]')
        .isDisabled(),
      true,
    );
    await page.locator("#profile-form button[type=submit]").click();
    await page.locator("#toast").filter({ hasText: "Profile saved" }).waitFor();
    assert.deepEqual(
      JSON.parse(
        app.db
          .prepare("SELECT profile FROM players WHERE id=?")
          .get(users[0].player_id).profile,
      ).nationalities,
      ["Lebanon", "United States"],
    );
    assert(
      !/EA FC 27|1,000/.test(
        await page.locator(".settings-side .summary-meta").innerText(),
      ),
    );
    await fits();
    await page.evaluate(() => {
      document.activeElement?.blur();
      scrollTo({ top: 0, behavior: "instant" });
    });
    await page.screenshot({
      path: `artifacts/account-global-${width}.png`,
      fullPage: true,
    });
    for (const game of ["tennis", "tt", "pickleball"]) {
      await visit(`/game.html?game=${game}`);
      assert.equal(await page.locator("[data-view-panel=overview] .ranking-filters").count(), 0);
      assert.equal(await page.locator("#overview-table").innerText(), "No established ratings yet.");
      await visit(`/game.html?game=${game}&view=rankings`);
      const filters = page.locator("#ranking-filters");
      const provisional = filters.getByRole("checkbox", { name: "Provisional" });
      assert.equal(await provisional.isVisible(), true);
      assert.equal(await provisional.isChecked(), false);
      await provisional.check();
      await page.locator("#elo-body .country-flag").first().waitFor({ state: "attached" });
      assert.equal(await page.locator("#elo-body .country-flag").count(), 3);
      assert.doesNotMatch(await page.locator("#elo-body").innerText(), /\bUVA\b/);
      assert.deepEqual(
        await page.locator('#elo-body td[data-label="Peak"]').allTextContents(),
        ["—", "—"],
      );
      const cavaliers = filters.getByRole("checkbox", { name: "Cavaliers", exact: true });
      const markedPlayer = page.locator("#elo-body").getByText("Jordan Smith", { exact: true });
      await cavaliers.uncheck();
      await markedPlayer.waitFor({ state: "detached" });
      await cavaliers.check();
      await markedPlayer.waitFor({ state: "attached" });
      await page.getByRole("tab", { name: "League table" }).click();
      assert.equal(await filters.isVisible(), false);
      await page.getByRole("tab", { name: game === "tt" ? "Elo ratings" : "Doubles" }).click();
      assert.equal(await provisional.isVisible(), true);
      assert.equal(await provisional.isChecked(), true);
      await visit(`/game.html?game=${game}&view=matches`);
      assert.equal(
        await page.locator("#matches-body .country-flag").count(),
        3,
      );
      await fits();
    }
  }
  const fcRankings = /\/api\/games\/eafc27\/rankings\?/;
  await page.route(fcRankings, (route) => {
    const provisional = new URL(route.request().url()).searchParams.get("provisional");
    const rows = [{
      rank: 1,
      player_id: users[1].player_id,
      name: "Jordan Smith",
      elo: 1200,
      provisional: false,
      profile: { markers: ["UVA"] },
    }];
    if (provisional !== "0")
      rows.push({
        rank: 2,
        player_id: users[0].player_id,
        name: "Alex Morgan",
        elo: 1100,
        provisional: true,
      });
    return route.fulfill({ json: { rows, total: rows.length, offset: 0, limit: 5 } });
  });
  await visit("/game.html?game=eafc27");
  const overview = page.locator("#overview-table");
  assert.match(await overview.innerText(), /Jordan Smith/);
  assert.doesNotMatch(await overview.innerText(), /Alex Morgan/);
  assert.doesNotMatch(await overview.innerText(), /\bUVA\b/);
  await visit("/game.html?game=eafc27&view=rankings");
  assert.match(await page.locator("#elo-body").innerText(), /Jordan Smith/);
  assert.doesNotMatch(await page.locator("#elo-body").innerText(), /\bUVA\b/);
  await page.getByRole("tab", { name: "Elo ratings" }).press("End");
  assert.equal(await page.locator("#panel-league").isVisible(), true);
  assert.equal(await page.locator("#ranking-filters").isVisible(), false);
  await page.getByRole("tab", { name: "League table" }).press("Home");
  assert.equal(await page.locator("#ranking-filters").isVisible(), true);
  await page.unroute(fcRankings);
  await visit(`/player.html?player=${users[1].player_id}`);
  assert.doesNotMatch(await page.locator("#player-flairs").innerText(), /\bUVA\b/);

  for (const fighter of ["Mario", "Link", "Samus", "Zelda"]) {
    const match = await call("games/smash/matches", {
      format: "singles",
      sides: [[users[0].player_id], [users[1].player_id]],
      score: { bestOf: 1, games: [{ a: 3, b: 1, fighters: [fighter, "Kirby"], stage: "Battlefield" }] },
    });
    await call(`matches/${match.id}/accept`, { revision: 1 });
  }
  const clubs = [];
  for (const code of ["BLU", "GLD", "GRN", "RED"]) {
    await call("teams/eafc27", { name: `${code} Club`, code, overall: 80 });
    clubs.push((await call(`teams/eafc27?q=${code}`, undefined, "GET")).rows[0].id);
  }
  for (const teamA of clubs) {
    const match = await call("games/eafc27/matches", {
      format: "singles",
      sides: [[users[0].player_id], [users[1].player_id]],
      score: { a: 3, b: 1, teamA, teamB: clubs.find((id) => id !== teamA) },
    });
    await call(`matches/${match.id}/accept`, { revision: 1 });
  }
  for (const [game, singular] of [["smash", "character"], ["eafc27", "club"]]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await visit(`/player.html?player=${users[0].player_id}&game=${game}`);
    const position = () => page.locator(".player-recent-panel").evaluate((panel) => panel.getBoundingClientRect().top + scrollY);
    const original = await position();
    const trigger = page.getByRole("button", { name: `1 more ${singular}` });
    const more = page.locator("#player-usage-more");
    assert.equal(await page.locator("#player-teams .team-usage:visible").count(), 3);
    await trigger.hover();
    assert.equal(await more.isVisible(), game === "eafc27");
    await trigger.click();
    await more.hover();
    assert.equal(await more.isVisible(), true);
    assert.equal(await position(), original);
    await page.mouse.move(0, 0);
    if (game === "smash") await page.keyboard.press("Escape");
    await more.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 844 });
    await trigger.press("Enter");
    assert.equal(await more.isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await more.isVisible(), false);
    await fits();
  }
  await visit("/admin.html");
  await page.getByRole("tab", { name: "Roles" }).click();
  const roleSearch = page.getByRole("searchbox", { name: "Search players" });
  const alexTag = page.getByRole("checkbox", { name: /Alex Morgan/ });
  const fillTag = page.getByRole("checkbox", { name: /Photo Fill-in/ });
  await roleSearch.fill("Alex");
  await fillTag.waitFor({ state: "detached" });
  await alexTag.check();
  await roleSearch.fill("Photo Fill-in");
  await fillTag.check();
  assert.equal(await page.locator("#role-selection").innerText(), "2 players selected");
  await page.getByRole("button", { name: "Add UVA", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Added UVA to 2 players." }).waitFor();
  for (const id of [users[0].player_id, fill.id])
    assert.deepEqual((await call(`players/${id}`, undefined, "GET")).profile.markers, ["UVA"]);
  await roleSearch.clear();
  await alexTag.check();
  await fillTag.check();
  await page.getByRole("button", { name: "Remove UVA", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Removed UVA from 2 players." }).waitFor();
  await page.getByLabel("Role", { exact: true }).selectOption("marker:DC");
  assert.equal(await page.getByRole("button", { name: "Add DC", exact: true }).isVisible(), true);
  await page.getByLabel("Role", { exact: true }).selectOption("tt");
  await page.getByRole("button", { name: "Add Jordan Smith" }).click();
  const removeRole = page.getByRole("button", { name: "Remove Jordan Smith" });
  await removeRole.waitFor();
  assert.equal((await call("admin/roles?game=tt", undefined, "GET")).members[0].id, users[1].player_id);
  await removeRole.click();
  await page.getByRole("button", { name: "Add Jordan Smith" }).waitFor();
  assert.equal((await call("admin/roles?game=tt", undefined, "GET")).members.length, 0);
  await page.locator("#adt-people").click();
  await page.locator(`[data-person="${fill.id}"]`).click();
  const dialog = page.locator("dialog[open]");
  await dialog.getByLabel("UVA", { exact: true }).check();
  await dialog.getByRole("button", { name: "Save tags" }).click();
  await page.locator("#toast").filter({ hasText: "Player tags saved." }).waitFor();
  assert.deepEqual((await call(`players/${fill.id}`, undefined, "GET")).profile.markers, ["UVA"]);
  const image = await sharp({
    create: { width: 30, height: 30, channels: 4, background: "#4682b4" },
  })
    .png()
    .toBuffer();
  await dialog.locator("input[type=file]").setInputFiles({
    name: "profile.png",
    mimeType: "image/png",
    buffer: image,
  });
  await dialog
    .locator("[role=alert]")
    .filter({ hasText: "Profile picture saved." })
    .waitFor();
  assert(
    app.db.prepare("SELECT photo FROM players WHERE id=?").get(fill.id).photo,
  );
  assert.deepEqual(await dialog.locator(".avatar-editor img").evaluate((photo) => [
    getComputedStyle(photo).borderRadius, getComputedStyle(photo.parentElement).borderRadius,
  ]), ["0px", "0px"]);
  await page.screenshot({
    path: "artifacts/admin-player-photo-mobile.png",
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Remove photo", exact: true })
    .click();
  await dialog
    .locator("[role=alert]")
    .filter({ hasText: "Profile picture removed." })
    .waitFor();
  assert.equal(
    app.db.prepare("SELECT photo FROM players WHERE id=?").get(fill.id).photo,
    null,
  );
  await page.keyboard.press("Escape");
  await page.locator(`[data-person="${users[1].player_id}"]`).click();
  const approval = dialog.getByRole("checkbox", {
    name: "Record matches and view profile pictures",
  });
  assert.equal(await approval.isChecked(), true);
  await approval.uncheck();
  await dialog.getByText("Access revoked.", { exact: true }).waitFor();
  assert.equal(app.db.prepare("SELECT approved FROM accounts WHERE id=?").get(users[1].id).approved, 0);
  await approval.check();
  await dialog.getByText("Access granted.", { exact: true }).waitFor();
  assert.equal(app.db.prepare("SELECT approved FROM accounts WHERE id=?").get(users[1].id).approved, 1);
  await dialog.getByRole("button", { name: "Remove account", exact: true }).click();
  const removal = page.getByRole("dialog", { name: "Remove account", exact: true });
  await removal.getByRole("button", { name: "Cancel", exact: true }).click();
  assert.equal(await removal.count(), 0);
  await page.getByRole("dialog", { name: /Manage Jordan/ })
    .getByRole("button", { name: "Remove account", exact: true }).click();
  await removal.getByRole("button", { name: "Remove account", exact: true }).click();
  await page.locator("#toast").filter({ hasText: "Account removed." }).waitFor();
  await page.locator("#admin-people-body").getByText("Account removed", { exact: true }).waitFor();

  await page.getByRole("button", { name: "Create fill-in player" }).click();
  const fillDialog = page.getByRole("dialog", { name: "Create shared fill-in profile" });
  await fillDialog.getByLabel("Display name").fill("Tagged Fill-In");
  await fillDialog.getByLabel("DC", { exact: true }).check();
  await fillDialog.getByRole("button", { name: "Save", exact: true }).click();
  const privateLink = page.getByRole("dialog", { name: "Private account link" });
  await privateLink.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("row").filter({ hasText: "Tagged Fill-In" }).getByText("DC", { exact: true }).waitFor();

  await page.getByRole("button", { name: "Generate signup link" }).click();
  const inviteUrl = await privateLink.getByLabel("Copy this link").inputValue();
  const guest = await browser.newPage();
  await guest.goto(base + "/login.html");
  await guest.getByText("New accounts require a signup link from an admin.").waitFor();
  assert.equal(await guest.getByRole("tab", { name: "Create account" }).count(), 0);
  await guest.goto(inviteUrl);
  await guest.getByRole("heading", { name: "Join the group" }).waitFor();
  assert.equal(await guest.getByRole("button", { name: "Create account" }).isVisible(), true);
  await guest.goto(base + "/login.html?invite=invalid");
  await guest.getByText("This link has expired or has already been used.").waitFor();
  assert.equal(await guest.getByRole("button", { name: "Log in" }).isVisible(), true);
  assert.deepEqual(errors, []);
});

test("a site admin can change a player's username in the People dialog", async (t) => {
  const app = await createApp({ database: ":memory:" });
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await app.close();
  });
  const password = "UsernameBrowserPassword!";
  const hash = await passwordHash(password);
  const admin = register(app.db, { name: "Admin Player", handle: "usernameadmin" }, hash, null, true);
  const player = register(app.db, { name: "Jordan Smith", handle: "jordan_old" }, hash);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const login = await page.request.post(base + "/api/login", {
    headers: { "x-mimelo-request": "1" },
    data: { identity: admin.handle, password },
  });
  assert.equal(login.status(), 200);
  await page.goto(base + "/admin.html");
  await page.locator("#adt-people").click();
  await page.locator(`[data-person="${player.player_id}"]`).click();
  const manage = page.getByRole("dialog", { name: "Manage Jordan Smith" });
  await manage.getByRole("button", { name: "Change username" }).click();
  const rename = page.getByRole("dialog", { name: "Change username", exact: true });
  assert.equal(await rename.getByLabel("Username").inputValue(), player.handle);
  await rename.getByLabel("Username").fill("jordan_new");
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await rename.waitFor({ state: "detached" });
  await manage.getByText("@jordan_new", { exact: true }).waitFor();
  await page.locator("#admin-people-body").getByText("@jordan_new", { exact: true }).waitFor();
});
