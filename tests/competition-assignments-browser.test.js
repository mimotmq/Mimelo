import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { createApp } from "../server/app.js";
import { register, passwordHash } from "../server/auth.js";

test("organizers can drag teams into groups and divisions before the draw and rename a drawn team", async (t) => {
  const app = await createApp({ database: ":memory:" });
  t.after(() => app.close());
  const password = "AssignmentBrowser!";
  const admin = register(app.db, { name: "Draw Admin", handle: "drawadmin" },
    await passwordHash(password), null, true);
  const players = [admin.player_id];
  for (const name of ["Bea", "Cam", "Dev", "Eve", "Flo", "Gio", "Hal"]) {
    players.push(Number(app.db.prepare("INSERT INTO players(name,created) VALUES(?,?)")
      .run(name, Date.now()).lastInsertRowid));
  }
  await app.listen({ host: "127.0.0.1", port: 0 });
  const base = "http://127.0.0.1:" + app.server.address().port;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const login = await page.request.post(base + "/api/login", {
    headers: { "x-mimelo-request": "1" },
    data: { identity: "drawadmin", password },
  });
  assert.equal(login.status(), 200);
  const headers = { "x-mimelo-request": "1", "x-csrf-token": (await login.json()).csrf };
  async function call(path, data, method = "POST", status = 200) {
    const response = await page.request.fetch(base + "/api/" + path, { headers, method, data });
    assert.equal(response.status(), status, await response.text());
    return response.json();
  }
  const setup = {
    game: "pickleball", format: "doubles",
    entries: Array.from({ length: 4 }, (_, i) => players.slice(i * 2, i * 2 + 2)),
    settings: { groupCount: 2, advance: 1, seeding: "random" },
  };
  const cup = await call("competitions", { ...setup, name: "Group Cup", kind: "groups" });
  const [a, b, c, d] = cup.entries.map((entry) => entry.id);
  const path = `competitions/${cup.id}`;
  const entryPath = `${path}/entries/${a}/team-name`;
  await call(entryPath, { name: "Court Cats" }, "PATCH");
  await call(`${path}/groups`, { groups: [[a], [a]] }, "PATCH", 400);
  await call(`${path}/groups`, { groups: [[a], []] }, "PATCH");
  await call(`${path}/draw`, {}, "POST", 400);
  const visit = (id) => page.goto(`${base}/competition.html?game=pickleball&id=${id}&view=overview`);
  await visit(cup.id);
  await page.getByRole("button", { name: "Assign groups" }).click();
  const groupBoard = page.getByRole("dialog", { name: "Assign groups" });
  const card = (board, entry) => board.locator(`[data-assignment-entry="${entry}"]`);
  const lane = (board, name) => board.getByRole("list", { name, exact: true }).locator("..");
  const save = async (dialog) => {
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  assert.match(await card(groupBoard, a).innerText(), /Court Cats/);
  await card(groupBoard, b).locator("strong").dragTo(lane(groupBoard, "Group A"));
  await page.setViewportSize({ width: 390, height: 844 });
  await card(groupBoard, c).getByRole("combobox").selectOption({ label: "Group B" });
  await card(groupBoard, d).getByRole("combobox").selectOption({ label: "Group B" });
  await save(groupBoard);
  await page.setViewportSize({ width: 1280, height: 900 });
  const drawn = await call(`${path}/draw`, {});
  assert.deepEqual(drawn.fixtures.map(({ pool, a, b }) => [pool, ...[a, b].sort((x, y) => x - y)]),
    [["A", a, b], ["B", c, d]]);
  await call(`${path}/groups`, { groups: null }, "PATCH", 409);
  await visit(cup.id);
  await page.locator("#registration-panel summary").click();
  await page.getByRole("row").filter({ hasText: "Court Cats" }).getByRole("button", { name: "Edit team name" }).click();
  const rename = page.getByRole("dialog", { name: "Team name" });
  await rename.getByRole("textbox", { name: "Team name" }).fill("Kitchen Cats");
  await save(rename);
  assert.equal((await call(path, undefined, "GET")).entries.find((entry) => entry.id === a).team_name, "Kitchen Cats");
  await page.goto(`${base}/competition.html?game=pickleball&id=${cup.id}&view=table`);
  await page.locator("#cp-table").getByText("Kitchen Cats", { exact: true }).waitFor();

  const league = await call("competitions", { ...setup, name: "Division League", kind: "league" });
  const [first, second, third, fourth] = league.entries.map((entry) => entry.id);
  await visit(league.id);
  await page.getByRole("button", { name: "Conferences and schedule" }).click();
  const leagueBoard = page.getByRole("dialog", { name: "Conferences and schedule" });
  await leagueBoard.getByLabel("Wild cards per conference").fill("0");
  await leagueBoard.getByLabel("In division", { exact: true }).fill("1");
  await leagueBoard.getByLabel("Other conference", { exact: true }).fill("0");
  // A new division is named in place.
  await leagueBoard.getByRole("button", { name: "Add division to AFC" }).click();
  const added = leagueBoard.getByLabel("Division name, AFC · New division", { exact: true });
  await added.fill("West");
  await added.press("Enter");
  await card(leagueBoard, first).locator("strong").dragTo(lane(leagueBoard, "AFC · West"));
  await card(leagueBoard, second).getByRole("combobox").selectOption({ label: "AFC · West" });
  await card(leagueBoard, third).getByRole("combobox").selectOption({ label: "NFC · North" });
  // A division with teams cannot be removed; an empty one can.
  assert(await leagueBoard.getByRole("button", { name: /^Remove AFC · West/ }).isDisabled());
  await leagueBoard.getByRole("button", { name: "Remove AFC · North", exact: true }).click();
  await lane(leagueBoard, "AFC · North").waitFor({ state: "detached" });
  // Renaming keeps every team in the division, and a duplicate name is refused.
  const north = leagueBoard.getByLabel("Division name, NFC · North", { exact: true });
  await north.fill("Sonnet");
  await north.press("Enter");
  await lane(leagueBoard, "NFC · Sonnet").waitFor();
  await leagueBoard.getByRole("button", { name: "Add division to NFC" }).click();
  const extra = leagueBoard.getByLabel("Division name, NFC · New division", { exact: true });
  await extra.fill("Sonnet");
  await extra.press("Enter");
  assert.match(await extra.evaluate((input) => input.validationMessage), /already a division/);
  await leagueBoard.getByRole("button", { name: "Remove NFC · New division", exact: true }).click();
  await save(leagueBoard);
  const layout = (await call(`competitions/${league.id}`, undefined, "GET")).settings.conferenceLayout;
  assert.deepEqual(layout.conferences.map(({ divisions }) => divisions),
    [[{ name: "West", entries: [first, second] }], [{ name: "Sonnet", entries: [third, fourth] }]]);
});
