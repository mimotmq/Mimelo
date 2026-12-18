APP.run(async () => {
  const { $, $$, esc, text, button, field, select } = UI;
  if (!APP.me) return APP.login();
  if (!APP.me.site_admin && !APP.me.admin_of.length)
    throw new Error("Admin access is required.");
  const { countryList, profileNationalities } =
    await import("./profile-flairs.js");
  const { mountMatchPhotoEditor } = await import("./match-photo-editor.js");
  const countries = await countryList();
  $("#adt-themes").remove();
  $("#adp-themes").remove();
  $("#adp-games .form-actions").remove();
  text(
    ".page-head .sub",
    "Manage players, game roles, team catalogs, and Elo rules.",
  );
  text(
    "#adp-games > .sub",
    `${APP.games.length} independent game books. Adding a game or changing its appearance requires a code change.`,
  );
  text(
    ".settings-side .notice-card p",
    "Accepted results and admin Elo checkoff are separate. Downstream submissions lock earlier tournament results.",
  );
  const danger = $$(".settings-side .notice-card").at(-1);
  danger.innerHTML =
    "<h3>Record book export</h3><p>Export public records for an offline copy. Passwords, sessions and private links are excluded.</p>" +
    (APP.me.site_admin
      ? button("Export records", "export")
      : "<p>Site admins can export the record book.</p>");
  $("[data-action=export]")?.addEventListener("click", async () => {
    try {
      const data = await APP.api("admin/export"),
        blob = new Blob([JSON.stringify(data, null, 2)], {
          type: "application/json",
        }),
        a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "mimelo-records.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      UI.toast(e.message);
    }
  });
  const games = await APP.api("games");
  const playerTags = ["UVA", "DC"];
  const tagFields = (tags = []) => `<fieldset class="ranking-filters"><legend>Player tags</legend>${playerTags.map((tag) => `<label class="check"><input type="checkbox" name="markers" value="${tag}" ${tags.includes(tag) ? "checked" : ""}>${tag}</label>`).join("")}</fieldset>`;
  const accountLabel = (player) => player.handle ? "@" + player.handle : player.account_removed ? "Account removed" : "Fill-in";
  const rolePanel = $("#adp-roles");
  let loadRoles = async () => {};
  if (APP.me.site_admin) {
    $("#adt-roles").hidden = false;
    $("#role-choice").innerHTML = select("Role", "admin-role", [
      ...playerTags.map((tag) => ["marker:" + tag, tag + " tag"]),
      ...games.map((game) => [game.slug, game.name + " admin"]),
    ], "marker:UVA");
    const role = $("#field-admin-role"), query = $("#role-search"), status = $("#role-status");
    const candidates = $("#role-candidates"), members = $("#role-members");
    const addTag = $("#role-tag-add"), removeTag = $("#role-tag-remove");
    const selectPage = $("#role-tag-select"), clearSelection = $("#role-tag-clear");
    const selected = new Set();
    const tag = () => role.value.startsWith("marker:") ? role.value.slice("marker:".length) : "";
    let request = 0, timer, saving = false;

    function updateSelection() {
      const boxes = $$("[data-tag-player]", candidates);
      boxes.forEach((box) => { box.checked = selected.has(Number(box.value)); });
      addTag.disabled = removeTag.disabled = clearSelection.disabled = saving || !selected.size;
      selectPage.disabled = saving || !boxes.some((box) => !box.checked);
      text("#role-selection", UI.count(selected.size, "player") + " selected");
    }

    function renderTagPlayers(rows, marker) {
      candidates.innerHTML = rows.length ? rows.map((player) => {
        const account = accountLabel(player);
        const tagged = player.profile?.markers?.includes(marker);
        return `<label class="flair-item role-tag-player"><span class="check"><input type="checkbox" data-tag-player value="${player.id}"><span><b>${esc(player.name)}</b><small class="muted">${esc(account)}</small></span></span><span class="muted">${tagged ? "Tagged" : "Untagged"}</span></label>`;
      }).join("") : UI.empty("No matching players.");
      $$("[data-tag-player]", candidates).forEach((box) => {
        box.onchange = () => {
          const id = Number(box.value);
          if (box.checked) selected.add(id);
          else selected.delete(id);
          updateSelection();
        };
      });
      updateSelection();
    }

    function showRoleControls() {
      const marker = tag();
      $("#role-assignments").hidden = Boolean(marker);
      $("#role-bulk-actions").hidden = !marker;
      text("#role-candidates-title", marker ? "Players" : "Add accounts");
      text('label[for="role-search"]', marker ? "Search players" : "Search accounts");
      addTag.textContent = `Add ${marker}`;
      removeTag.textContent = `Remove ${marker}`;
      if (marker) updateSelection();
    }

    selectPage.onclick = () => {
      $$("[data-tag-player]", candidates).forEach((box) => selected.add(Number(box.value)));
      updateSelection();
    };
    clearSelection.onclick = () => {
      selected.clear();
      updateSelection();
    };
    async function saveTags(enabled) {
      const marker = tag();
      saving = role.disabled = query.disabled = candidates.inert = true;
      updateSelection();
      try {
        const { changed } = await APP.api("admin/players/markers", {
          marker, players: [...selected], enabled,
        }, "PATCH");
        selected.clear();
        await Promise.all([loadRoles(), people()]);
        const players = UI.count(changed, "player");
        status.textContent = !changed ? "No tags changed." : enabled
          ? `Added ${marker} to ${players}.` : `Removed ${marker} from ${players}.`;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        saving = role.disabled = query.disabled = candidates.inert = false;
        updateSelection();
        query.focus();
      }
    }
    addTag.onclick = () => saveTags(true);
    removeTag.onclick = () => saveTags(false);

    const renderAccounts = (target, rows, add) => {
      target.innerHTML = rows.length ? rows.map((account) =>
        `<article class="flair-item"><div><b>${esc(account.name)}</b><p>@${esc(account.handle)}</p></div>${button(add ? "Add" : "Remove", "role-change", `data-account="${account.account_id}" aria-label="${add ? "Add" : "Remove"} ${esc(account.name)}"`)}</article>`,
      ).join("") : UI.empty(add ? "No matching accounts." : "No accounts assigned.");
      $$("[data-account]", target).forEach((control) => {
        control.onclick = async () => {
          control.disabled = true;
          const game = role.value;
          try {
            await APP.api("admin/roles", { game, account: Number(control.dataset.account), enabled: add });
            await Promise.all([loadRoles(), people()]);
            const next = $(`[data-account="${control.dataset.account}"]`, add ? members : candidates);
            if (role.value === game) (next || query).focus();
            status.textContent = add ? "Role assigned." : "Role removed.";
          } catch (error) {
            status.textContent = error.message;
            control.disabled = false;
          }
        };
      });
    };
    loadRoles = async (offset = 0) => {
      const current = ++request;
      const marker = tag();
      const params = new URLSearchParams({ q: query.value, offset });
      if (!marker) params.set("game", role.value);
      try {
        const result = await APP.api((marker ? "admin/people?" : "admin/roles?") + params);
        if (current !== request) return;
        if (marker) renderTagPlayers(result.rows, marker);
        else {
          renderAccounts(members, result.members, false);
          renderAccounts(candidates, result.rows, true);
        }
        if (result.total > result.limit || offset) UI.pager(candidates, result, loadRoles);
      } catch (error) {
        if (current === request) status.textContent = error.message;
      }
    };
    role.onchange = () => {
      clearTimeout(timer);
      status.textContent = "";
      members.replaceChildren();
      candidates.replaceChildren();
      selected.clear();
      showRoleControls();
      loadRoles();
    };
    query.oninput = () => {
      clearTimeout(timer);
      request++;
      timer = setTimeout(() => loadRoles(), 200);
    };
    showRoleControls();
  } else rolePanel.remove();
  $("#admin-games-body").innerHTML = games
    .map(
      (g) =>
        `<tr><td><b>${esc(g.name)}</b></td><td>${esc(g.kind)}</td><td>Template</td><td>${g.players}</td><td>${g.matches}</td><td><span class="status status-live">Live</span></td><td><a class="btn btn-outline btn-sm" href="game.html?game=${g.slug}">Open</a>${APP.me.site_admin || APP.me.admin_of.includes(g.slug) ? button("Administer", "game-admin", `data-game="${g.slug}"`) : ""}</td></tr>`,
    )
    .join("");
  $$("[data-action=game-admin]").forEach(
    (b) => (b.onclick = () => gameAdmin(b.dataset.game)),
  );
  $("#adp-people .form-actions").innerHTML = button(
    "Create fill-in player",
    "fill-in",
  ) + (APP.me.site_admin ? button("Generate signup link", "invite") : "");
  $("[data-action=invite]")?.addEventListener("click", async (event) => {
    const control = event.currentTarget;
    control.disabled = true;
    try {
      const { url } = await APP.api("admin/links", { kind: "invite" });
      showLink(url);
    } catch (error) {
      UI.toast(error.message);
    } finally {
      control.disabled = false;
    }
  });
  $("[data-action=fill-in]").onclick = () =>
    UI.formDialog(
      "Create shared fill-in profile",
      field("Display name", "name", "", "text", "required") + tagFields() +
        "<p>This player can participate across all games before claiming an account.</p>",
      async (f) => {
        const p = await APP.api("players", { name: f.get("name"), markers: f.getAll("markers") });
        showLink(p.url);
        await people();
      },
    );
  const search = document.createElement("input");
  search.className = "input";
  search.type = "search";
  search.placeholder = "Search people";
  search.setAttribute("aria-label", "Search people");
  $("#adp-people .table-wrap").before(search);
  let timer;
  search.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => people().catch((e) => UI.toast(e.message)), 200);
  };
  function showLink(url) {
    const d = UI.dialog(
      "Private account link",
      field(
        "Copy this link",
        "private-link",
        location.origin + url,
        "text",
        "readonly",
      ) +
        "<p>Share it directly with the intended person. It expires and can only be used once.</p>" +
        button("Copy link", "copy"),
    );
    $("[data-action=copy]", d).onclick = async () => {
      try {
        await navigator.clipboard.writeText(location.origin + url);
        UI.toast("Copied.");
      } catch {
        $("input", d).select();
        UI.toast("Select and copy the link.");
      }
    };
  }
  async function people(offset = 0) {
    const r = await APP.api(
      "admin/people?offset=" +
        offset +
        "&q=" +
        encodeURIComponent(search.value),
    );
    $("#admin-people-body").innerHTML = r.rows
      .map(
        (p) =>
          `<tr><td>${UI.playerLink(p)}</td><td>${esc(accountLabel(p))}</td><td>${playerTags.filter((tag) => p.profile?.markers?.includes(tag)).join(", ") || "—"}</td><td>${p.site_admin ? "Site admin" : p.admin_of.map((g) => esc(games.find((x) => x.slug === g)?.name)).join(", ") || "Player"}</td><td>${UI.date(p.created)}</td><td>${button("Manage", "person", `data-person="${p.id}"`)}</td></tr>`,
      )
      .join("");
    UI.pager($("#adp-people"), r, people);
    $$("[data-person]").forEach(
      (b) =>
        (b.onclick = () =>
          manage(r.rows.find((p) => p.id === Number(b.dataset.person)))),
    );
    $(".settings-side .summary-meta").innerHTML =
      `<div><span>Players</span><b>${r.total}</b></div><div><span>Games</span><b>${games.length}</b></div><div><span>Starting Elo</span><b>1000</b></div><div><span>K factor</span><b>124 → 24</b></div>`;
  }
  function manage(p) {
    const canSetAccess = APP.me.site_admin && p.account_id;
    const canRemove = canSetAccess && p.account_id !== APP.me.id;
    const access = canSetAccess
      ? `<section data-account-access><h3>Account access</h3><label class="check"><input type="checkbox" data-account-approval ${p.approved ? "checked" : ""}>Record matches and view profile pictures</label>${canRemove ? '<button type="button" class="btn btn-ghost btn-sm btn-danger-quiet" data-action="remove-account">Remove account</button>' : ""}</section>`
      : "";
    const accountActions = canSetAccess
      ? button("Change username", "change-username") + button("Generate password-reset link", "reset")
      : !p.account_id && !p.account_removed ? button("Generate claim link", "claim") : "";
    const d = UI.dialog(
      "Manage " + p.name,
      `${access}<p data-account-label>${esc(accountLabel(p))}</p><div class="form-actions">${accountActions}</div>${canSetAccess ? "<h3>Game admin roles</h3>" + games.map((g) => `<label class="check"><input type="checkbox" data-role="${g.slug}" ${p.admin_of.includes(g.slug) ? "checked" : ""}>${esc(g.name)}</label>`).join("") : ""}<p class="hint" role="alert"></p>`,
    );
    $("[data-action=change-username]", d)?.addEventListener("click", () =>
      UI.formDialog(
        "Change username",
        field("Username", "username", p.handle, "text", 'required maxlength="24" autocapitalize="none" spellcheck="false"'),
        async (form) => {
          const { handle } = await APP.api(`admin/accounts/${p.account_id}/handle`, {
            handle: form.get("username"),
          }, "PATCH");
          p.handle = handle;
          if (p.account_id === APP.me.id) APP.me.handle = handle;
          $("[data-account-label]", d).textContent = accountLabel(p);
          UI.toast("Username saved.");
          await Promise.all([people(), requests(), loadRoles()]).catch((error) => UI.toast(error.message));
        },
      ),
    );
    $("[data-action=remove-account]", d)?.addEventListener("click", () => {
      const confirmation = UI.dialog(
        "Remove account",
        `<p>Remove <b>@${esc(p.handle)}</b> and end all its sessions? The player profile, results and ratings will stay in the record book.</p>
        <p class="hint" role="alert"></p>
        <div class="form-actions"><button type="button" class="btn btn-outline" data-action="cancel" autofocus>Cancel</button><button type="button" class="btn btn-danger" data-action="confirm">Remove account</button></div>`,
      );
      $("[data-action=cancel]", confirmation).onclick = () => confirmation.close();
      const remove = $("[data-action=confirm]", confirmation);
      remove.onclick = async () => {
        remove.disabled = true;
        try {
          await APP.api(`admin/accounts/${p.account_id}`, undefined, "DELETE");
        } catch (error) {
          $("[role=alert]", confirmation).textContent = error.message;
          remove.disabled = false;
          return;
        }
        confirmation.close();
        d.close();
        UI.toast("Account removed.");
        await Promise.all([people(), requests(), loadRoles()]).catch((error) => UI.toast(error.message));
      };
    });
    const approval = $("[data-account-approval]", d);
    if (approval) {
      approval.onchange = async () => {
        approval.disabled = true;
        const message = $(".hint[role=alert]", d);
        try {
          const result = await APP.api(
            `admin/accounts/${p.account_id}/approval`,
            { approved: approval.checked },
            "PATCH",
          );
          p.approved = result.approved;
          if (p.account_id === APP.me.id) {
            location.reload();
            return;
          }
          message.textContent = p.approved ? "Access granted." : "Access revoked.";
          await requests();
        } catch (error) {
          message.textContent = error.message;
        } finally {
          approval.checked = p.approved;
          approval.disabled = false;
        }
      };
    }
    const photo = document.createElement("section");
    photo.className = "avatar-editor";
    const inputId = "admin-player-photo-" + p.id;
    photo.innerHTML = `<span data-admin-photo-preview>${UI.avatar(p.name, "", p.photo)}</span><div class="avatar-editor-copy"><b>Profile picture</b><p>PNG, JPEG, or WebP, up to 5 MB.</p><div class="avatar-editor-actions"><label class="btn btn-outline btn-sm" for="${inputId}">Upload photo</label><input id="${inputId}" type="file" accept="image/png,image/jpeg,image/webp" hidden>${button("Remove photo", "remove-photo", p.has_photo ? "" : "disabled")}</div></div>`;
    if (approval) approval.closest("[data-account-access]").after(photo);
    else $(".dialog-body", d).prepend(photo);
    const markers = document.createElement("form");
    markers.className = "settings-form";
    markers.innerHTML = tagFields(p.profile?.markers) + '<div><button class="btn btn-outline btn-sm" type="submit">Save tags</button></div>';
    photo.after(markers);
    if (APP.me.approved) mountMatchPhotoEditor(photo, `admin/players/${p.id}/match-portraits`);
    markers.onsubmit = async (event) => {
      event.preventDefault();
      const save = $("button", markers), message = $(".hint[role=alert]", d);
      save.disabled = true;
      try {
        const result = await APP.api(`admin/players/${p.id}/markers`, {
          markers: new FormData(markers).getAll("markers"),
        }, "PATCH");
        p.profile.markers = result.markers;
        message.textContent = "Player tags saved.";
        UI.toast(message.textContent);
        await Promise.all([people(), loadRoles()]);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    if (APP.me.site_admin) {
      const profile = p.profile || {};
      const nationalities = profileNationalities(profile);
      const choices = [
        ["", "None"],
        ...countries.map((country) => [country.name, country.name]),
      ];
      for (const nationality of nationalities)
        if (!countries.some((country) => country.name === nationality))
          choices.push([nationality, nationality + " (existing entry)"]);
      const form = document.createElement("form");
      form.className = "settings-form";
      form.innerHTML = `<h3>Display name and flairs</h3>${field("Display name", "admin-name", p.name, "text", "required")}${select("Nationality", "admin-nationality", choices, nationalities[0] || "")}${select("Second nationality", "admin-nationality-2", choices, nationalities[1] || "")}${field("Favourite team", "admin-team", profile.favoriteTeam || "")}${field("Smash tag", "admin-tag", profile.tag || "")}${field("Smash mains", "admin-mains", profile.mains || "")}<button class="btn btn-primary" type="submit">Save profile</button>`;
      markers.after(form);
      form.onsubmit = async (event) => {
        event.preventDefault();
        const value = (id) => $("#field-" + id, form).value;
        try {
          await APP.api(
            `admin/players/${p.id}/profile`,
            {
              ...(value("admin-name") !== p.name ? { name: value("admin-name") } : {}),
              nationalities: [
                value("admin-nationality"),
                value("admin-nationality-2"),
              ].filter(Boolean),
              favoriteTeam: value("admin-team"),
              tag: value("admin-tag"),
              mains: value("admin-mains"),
            },
            "PATCH",
          );
          UI.toast("Profile saved.");
          await people();
        } catch (error) {
          $(".hint[role=alert]", d).textContent = error.message;
        }
      };
    }
    async function updatePhoto(file) {
      const input = $("input", photo),
        remove = $("[data-action=remove-photo]", photo);
      input.disabled = remove.disabled = true;
      try {
        const body = file ? new FormData() : undefined;
        if (file) body.append("photo", file);
        const result = await APP.api(
          "admin/players/" + p.id + "/photo",
          body,
          file ? "POST" : "DELETE",
        );
        p.photo = result.photo;
        p.has_photo = !!file;
        $("[data-admin-photo-preview]", photo).innerHTML = UI.avatar(
          p.name,
          "",
          p.photo,
        );
        $(".hint[role=alert]", d).textContent = file
          ? "Profile picture saved."
          : "Profile picture removed.";
        await people();
      } catch (error) {
        $(".hint[role=alert]", d).textContent = error.message;
      } finally {
        input.disabled = false;
        input.value = "";
        remove.disabled = !p.has_photo;
      }
    }
    $("input", photo).onchange = (event) => {
      if (event.target.files[0]) updatePhoto(event.target.files[0]);
    };
    $("[data-action=remove-photo]", photo).onclick = () => updatePhoto(null);
    for (const kind of ["claim", "reset"])
      $(`[data-action=${kind}]`, d)?.addEventListener("click", async () => {
        try {
          const r = await APP.api("admin/links", {
            kind,
            target: kind === "claim" ? p.id : p.account_id,
          });
          showLink(r.url);
        } catch (e) {
          $(".hint", d).textContent = e.message;
        }
      });
    $$("[data-role]", d).forEach(
      (box) =>
        (box.onchange = async () => {
          try {
            await APP.api("admin/roles", {
              game: box.dataset.role,
              account: p.account_id,
              enabled: box.checked,
            });
            UI.toast("Role saved.");
            await Promise.all([people(), loadRoles()]);
          } catch (e) {
            box.checked = !box.checked;
            $(".hint", d).textContent = e.message;
          }
        }),
    );
  }
  async function gameAdmin(slug) {
    const g = games.find((g) => g.slug === slug),
      d = UI.dialog(
        g.name + " administration",
        `<div class="form-actions"><a class="btn btn-primary" href="game.html?game=${slug}&view=review">Result & Elo review</a>${button("Recalculate Elo", "recalculate")}</div><h3>Elo weights</h3><form id="weight-form" class="settings-form"><div class="form-grid">${Object.entries(
          g.weights,
        )
          .map(([k, v]) =>
            field(k, k, v, "number", 'min="0" max="3" step="0.01"'),
          )
          .join(
            "",
          )}</div><button class="btn btn-outline">Save weights for future competitions</button></form>${APP.kinds.isTeamKind(g.kind) ? '<hr><h3>Team catalog</h3><div class="form-actions">' + button("Add team", "add-team") + '<label class="btn btn-outline">Import CSV / XLSX<input type="file" id="catalog-import" accept=".csv,.xlsx" hidden></label>' + button("Remove teams", "remove-teams") + '</div><p class="hint">' + (g.kind === "madden" ? 'Columns: code, name, overall, nation (conference), league (division), category (current, all-time, classic or pro-bowl). Codes must be unique, for example KC, KC-AT, CHI-85. Empty overall values block Elo checkoff until supplied.' : 'Columns: code, name, overall, nation, league, gender. Empty overall values block Elo checkoff until supplied.') + '</p><input class="input" type="search" id="catalog-search" placeholder="Search teams" aria-label="Search team catalog">' + select("Catalog view", "catalog-view", [["0", "Active teams"], ["1", "Removed teams"]], "0") + '<div id="catalog-table"></div>' : ""}<p id="admin-message" class="hint" role="alert"></p>`,
      );
    $("[data-action=recalculate]", d).onclick = async () => {
      try {
        await APP.api("games/" + slug + "/recalculate", {});
        $("#admin-message", d).textContent =
          "Checked-off results recalculated by played date, or entry date when omitted.";
      } catch (e) {
        $("#admin-message", d).textContent = e.message;
      }
    };
    $("#weight-form", d).onsubmit = async (e) => {
      e.preventDefault();
      try {
        g.weights = await APP.api(
          "games/" + slug + "/weights",
          Object.fromEntries(
            [...new FormData(e.target)].map(([k, v]) => [k, Number(v)]),
          ),
          "PATCH",
        );
        UI.toast("Future competition weights saved.");
      } catch (e) {
        $("#admin-message", d).textContent = e.message;
      }
    };
    if (["fc", "madden", "smash"].includes(g.kind)) {
      const images = document.createElement("section");
      images.innerHTML = `<hr><h3>Match images</h3><p class="sub">${APP.kinds.isTeamKind(g.kind) ? "Upload a badge once and reuse it for any team in the catalog." : "Upload character stock icons by character ID and stage photos by stage ID. Stage photos also apply to team matches."}</p><div class="form-actions">${button("Manage images", "manage-images")}</div>`;
      $("#weight-form", d).after(images);
      $("[data-action=manage-images]", images).onclick = () => manageImages(g);
    }
    if (!APP.kinds.isTeamKind(g.kind)) return;
    const madden = g.kind === "madden";
    const teamForm = (t) =>
      UI.formDialog(
        t ? "Edit team" : "Add team",
        field(
          "Code",
          "code",
          t?.code || "",
          "text",
          t ? "readonly" : "required",
        ) +
          field("Name", "name", t?.name || "", "text", "required") +
          field(
            "Average overall",
            "overall",
            t?.overall ?? "",
            "number",
            'min="0" max="100" step="0.1"',
          ) +
          field(madden ? "Conference" : "Nation", "nation", t?.nation || "") +
          field(madden ? "Division" : "League", "league", t?.league || "") +
          select(
            "Category",
            "gender",
            APP.kinds.teamCategories(g.kind).map((value) => [value, APP.kinds.categoryLabel(value)]),
            t?.gender || APP.kinds.teamCategories(g.kind)[0],
          ),
        async (f) => {
          await APP.api("teams/" + slug, Object.fromEntries(f));
          await catalog();
        },
      );
    $("[data-action=add-team]", d).onclick = () => teamForm();
    const catalogView = $("#field-catalog-view", d);
    async function removalDialog(team) {
      const { removeTeams } = await import("./team-removal.js");
      removeTeams(slug, async (changed) => {
        UI.toast("Removed " + UI.count(changed, "team", "teams") + ".");
        await catalog();
      }, team);
    }
    $("[data-action=remove-teams]", d).onclick = () => removalDialog().catch((error) => UI.toast(error.message));
    let catalogRequest = 0;
    async function catalog(offset = 0) {
      const request = ++catalogRequest;
      const archived = catalogView.value === "1";
      const r = await APP.api(
        "teams/" +
          slug +
          "?offset=" +
          offset +
          "&archived=" + catalogView.value +
          "&q=" +
          encodeURIComponent($("#catalog-search", d).value),
      );
      if (request !== catalogRequest || !d.isConnected) return;
      $("#catalog-table", d).innerHTML =
        '<div class="table-wrap"><table><thead><tr><th>Team</th><th>Overall</th><th></th></tr></thead><tbody>' +
        r.rows
          .map(
            (t) =>
              `<tr><td>${esc(t.name)}<small> · ${esc(t.code)}</small></td><td>${t.overall ?? "<b>Needed for Elo</b>"}</td><td>${button("Edit", "edit-team", `data-team="${t.id}"`)}${button(archived ? "Restore" : "Remove", archived ? "restore-team" : "remove-team", `data-team="${t.id}"`)}</td></tr>`,
          )
          .join("") +
        "</tbody></table></div>";
      UI.pager($("#catalog-table", d), r, catalog);
      for (const control of $$("[data-team]", d)) {
        const team = r.rows.find((t) => t.id === Number(control.dataset.team));
        control.onclick = async () => {
          try {
            if (control.dataset.action === "edit-team") teamForm(team);
            if (control.dataset.action === "remove-team") await removalDialog(team);
            if (control.dataset.action === "restore-team") {
              control.disabled = true;
              await APP.api(`teams/${slug}/removal`, {
                gender: team.gender.toLowerCase(), ids: [team.id], archived: false,
              }, "PATCH");
              await catalog();
              UI.toast("Team restored.");
            }
          } catch (error) {
            control.disabled = false;
            UI.toast(error.message);
          }
        };
      }
    }
    catalogView.onchange = () => catalog().catch((error) => UI.toast(error.message));
    $("#catalog-search", d).oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => catalog().catch((e) => UI.toast(e.message)),
        200,
      );
    };
    $("#catalog-import", d).onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const f = new FormData();
        f.append("file", file);
        const r = await APP.api("teams/" + slug + "/import", f);
        $("#admin-message", d).textContent = `Imported ${r.imported} teams.`;
        await catalog();
      } catch (x) {
        $("#admin-message", d).textContent = x.message;
      }
      e.target.value = "";
    };
    await catalog();
  }
  async function manageImages(g) {
    const d = UI.dialog(
      g.name + " match images",
      `<p>Choose an entry and upload a PNG, JPEG, or WebP image (up to 5 MB). Transparent PNGs work well for badges and stock icons.</p>${APP.kinds.isTeamKind(g.kind) ? "<p>Use an existing badge for teams that share a crest. Uploading or unlinking changes every edition with this team code and category; other linked teams keep their badge.</p>" + button(g.kind === "madden" ? "Bulk import logos" : "Bulk import crests", "bulk-badges") : ""}${select(
        "Image type",
        "image-kind",
        APP.kinds.isTeamKind(g.kind)
          ? [["team", g.kind === "madden" ? "Team logos" : "Team badges"]]
          : [
              ["fighter", "Character stock icons"],
              ["stage", "Stage photos"],
            ],
      )}<div class="field"><label for="image-search">Search by name, code, or ID</label><input id="image-search" class="input" type="search"></div><p id="image-message" class="hint" role="status"></p><div id="image-catalog"></div>`,
    );
    let request = 0,
      searchTimer;
    $("[data-action=bulk-badges]", d)?.addEventListener("click", () =>
      bulkBadges(g, () => load()),
    );
    async function load(offset = 0) {
      const current = ++request,
        kind = $("#field-image-kind", d).value;
      try {
        const r = await APP.api(
          `games/${g.slug}/images?kind=${kind}&offset=${offset}&q=${encodeURIComponent($("#image-search", d).value)}`,
        );
        if (current !== request || !d.isConnected) return;
        const list = $("#image-catalog", d);
        list.innerHTML =
          r.rows
            .map(
              (item, index) =>
                `<article class="catalog-image-row">${UI.catalogVisual(item, kind === "stage")}<div class="catalog-image-copy"><b>${esc(item.name)}</b><p>${kind === "team" ? "Team code" : "ID"}: <code>${esc(item.key)}</code>${kind === "fighter" ? " · " + esc(item.code) : kind === "team" ? " · " + esc(item.gender) : ""}</p><div class="form-actions">${button(kind === "team" ? "Upload new badge" : item.image ? "Replace image" : "Upload image", "choose-image", `data-index="${index}" aria-label="${item.image ? "Replace" : "Upload"} image for ${esc(item.name)}"`)}<input type="file" data-upload="${index}" accept="image/png,image/jpeg,image/webp" aria-label="Upload image for ${esc(item.name)}" hidden>${kind === "team" ? button("Use existing badge", "reuse-badge", `data-index="${index}"`) : ""}${item.image && (kind === "team" || item.custom_image) ? button(kind === "team" ? "Unlink badge" : "Use default image", "remove-image", `data-index="${index}"`) : ""}</div></div></article>`,
            )
            .join("") ||
          UI.empty(
            APP.kinds.isTeamKind(g.kind)
              ? "No teams found. Add or import teams in the team catalog first."
              : "No matching entries.",
          );
        UI.pager(list, r, load);
        const save = async (index, file, method) => {
          const item = r.rows[index],
            controls = $$("input,button,select", d);
          controls.forEach((c) => (c.disabled = true));
          try {
            let body = {};
            if (file) {
              if (file.size > 5 * 1024 * 1024)
                throw new Error("Choose an image under 5 MB.");
              body = new FormData();
              body.append("image", file);
            }
            await APP.api(
              `games/${g.slug}/images/${kind}/${encodeURIComponent(item.key)}`,
              body,
              method,
            );
            $("#image-message", d).textContent =
              `${item.name}: image ${method === "DELETE" ? "removed" : "saved"}.`;
          } catch (e) {
            $("#image-message", d).textContent = e.message;
          } finally {
            controls.forEach((c) => (c.disabled = false));
            await load(offset);
          }
        };
        $$("[data-action=reuse-badge]", list).forEach(
          (b) =>
            (b.onclick = () =>
              chooseBadge(g, r.rows[Number(b.dataset.index)], () =>
                load(offset),
              )),
        );
        $$("[data-action=choose-image]", list).forEach(
          (b) =>
            (b.onclick = () =>
              $(`[data-upload="${b.dataset.index}"]`, list).click()),
        );
        $$("[data-upload]", list).forEach(
          (input) =>
            (input.onchange = () => {
              if (input.files[0])
                save(Number(input.dataset.upload), input.files[0], "POST");
            }),
        );
        $$("[data-action=remove-image]", list).forEach(
          (b) =>
            (b.onclick = () => save(Number(b.dataset.index), null, "DELETE")),
        );
      } catch (e) {
        if (current === request) $("#image-message", d).textContent = e.message;
      }
    }
    $("#field-image-kind", d).onchange = () => {
      clearTimeout(searchTimer);
      $("#image-search", d).value = "";
      load();
    };
    $("#image-search", d).oninput = () => {
      clearTimeout(searchTimer);
      request++;
      searchTimer = setTimeout(() => load(), 200);
    };
    await load();
  }
  function bulkBadges(g, saved) {
    const base = `games/${g.slug}/badge-import`,
      d = UI.dialog(
        g.name + (g.kind === "madden" ? " bulk logo import" : " bulk crest import"),
        g.kind === "madden"
          ? `<p>Import logos into the ${UI.esc(g.name)} catalog. Existing logo assignments are kept.</p>
        <ol><li>Run <code>npm run madden-logos</code> on the server machine. It downloads the NFL franchise logos and writes <code>artifacts/madden27-logos.zip</code>; Current and All-Time teams share each franchise logo.</li>
        <li>Classic teams are listed without images. Add throwback logos to the ZIP's <code>mapping.csv</code> by filename, or upload them one at a time under Manage images.</li></ol>
        <p>Match by exact team code and category. Limits: 25 MB ZIP, 5 MB per image.</p>
        <div class="field"><label for="badge-zip">Logo ZIP</label><input id="badge-zip" type="file" accept=".zip,application/zip"></div>
        <div class="form-actions">${button("Preview ZIP", "preview-badges", "disabled")}${button("Apply ready logos", "apply-badges", "disabled")}</div>
        <p id="bulk-message" class="hint" role="status" aria-live="polite"></p><div id="bulk-preview"></div>`
          : `<p>Import crests into the EA FC catalog. Existing badge assignments are kept.</p>
        <ol><li><a class="btn btn-outline btn-sm" href="/api/${base}/template" download>Download team mapping CSV</a></li>
        <li><a class="btn btn-outline btn-sm" href="/api/${base}/helper" download>Download browser helper</a> Unzip it, open <code>chrome://extensions</code> or <code>edge://extensions</code>, enable Developer mode, then choose <b>Load unpacked</b> and select the helper folder.</li>
        <li>Open the helper from your browser's extension menu. Load the mapping, enter SoFIFA image IDs or URLs, and download a crest ZIP. Name suggestions from open SoFIFA pages need confirmation. You can also add images already downloaded. Browser access is required; downloads may still be blocked by SoFIFA.</li>
        <li>To reuse an uploaded crest for a women's team, copy its <code>badge_id</code> into that team's mapping row. To share a new crest, use the same URL or image filename for both rows.</li></ol>
        <p>A manual ZIP can contain <code>mapping.csv</code> and the named PNG, JPEG, or WebP files. Match by exact team code and gender. Limits: 25 MB ZIP, 5 MB per image.</p>
        <div class="field"><label for="badge-zip">Crest ZIP</label><input id="badge-zip" type="file" accept=".zip,application/zip"></div>
        <div class="form-actions">${button("Preview ZIP", "preview-badges", "disabled")}${button("Apply ready crests", "apply-badges", "disabled")}</div>
        <p id="bulk-message" class="hint" role="status" aria-live="polite"></p><div id="bulk-preview"></div>`,
      );
    const input = $("#badge-zip", d),
      previewButton = $("[data-action=preview-badges]", d),
      applyButton = $("[data-action=apply-badges]", d),
      message = $("#bulk-message", d);
    d.style.overflowWrap = "anywhere";
    input.style.width = "100%";
    $(".form-actions", d).style.flexWrap = "wrap";
    $$("ol .btn", d).forEach((link) => {
      link.style.whiteSpace = "normal";
    });
    let file, preview;
    input.onchange = () => {
      file = input.files[0];
      preview = null;
      previewButton.disabled = !file;
      applyButton.disabled = true;
      $("#bulk-preview", d).replaceChildren();
      message.textContent = "";
    };
    previewButton.onclick = async () => {
      input.disabled = previewButton.disabled = applyButton.disabled = true;
      preview = null;
      try {
        if (file.size > 25 * 1024 * 1024)
          throw new Error("Choose a ZIP under 25 MB.");
        message.textContent = "Checking team matches and crest images…";
        const body = new FormData();
        body.append("file", file);
        preview = await APP.api(base + "/preview", body);
        message.textContent = `${preview.ready} ready · ${preview.existing} existing badges kept · ${preview.issues} rows need attention. Applying imports only ready rows. Preview has not changed any badges.`;
        $("#bulk-preview", d).innerHTML = preview.rows
          .map(
            (r) =>
              `<article class="catalog-image-row">${r.image ? UI.catalogVisual(r) : ""}<div class="catalog-image-copy"><b>${esc(r.name || r.code)}</b><p>${esc(r.code)} · ${esc(r.gender)}</p><p>${esc(r.message)}</p></div></article>`,
          )
          .join("");
        applyButton.textContent = `Apply ${preview.ready} ready crests`;
      } catch (e) {
        message.textContent = e.message;
      } finally {
        input.disabled = previewButton.disabled = false;
        applyButton.disabled = !preview?.ready;
      }
    };
    applyButton.onclick = async () => {
      input.disabled = previewButton.disabled = applyButton.disabled = true;
      try {
        message.textContent = "Saving crests…";
        const body = new FormData();
        body.append("file", file);
        const result = await APP.api(
          base + "/apply?preview=" + encodeURIComponent(preview.preview),
          body,
        );
        preview = null;
        $("#bulk-preview", d).replaceChildren();
        message.textContent = `${result.imported} crests applied · ${result.existing} existing badges kept · ${result.issues} rows skipped. Shared EA FC editions now use these badges.`;
        await saved();
      } catch (e) {
        preview = null;
        message.textContent =
          e.message + " Preview the ZIP again before applying.";
      } finally {
        input.disabled = previewButton.disabled = false;
      }
    };
  }
  async function chooseBadge(g, team, saved) {
    const d = UI.dialog(
      "Choose a badge for " + team.name,
      `<p>This badge will be used for ${esc(team.code)} · ${esc(team.gender)} in all EA FC editions.</p><div class="field"><label for="badge-search">Search saved badges</label><input id="badge-search" class="input" type="search"></div><p class="hint" role="status"></p><div id="badge-library"></div>`,
    );
    let request = 0,
      timer;
    async function load(offset = 0) {
      const current = ++request;
      try {
        const result = await APP.api(
          `team-badges?offset=${offset}&q=${encodeURIComponent($("#badge-search", d).value)}`,
        );
        if (current !== request || !d.isConnected) return;
        const list = $("#badge-library", d);
        list.innerHTML =
          result.rows
            .map(
              (badge) =>
                `<article class="catalog-image-row">${UI.catalogVisual(badge)}<div class="catalog-image-copy"><b>${esc(badge.name)}</b><div class="form-actions">${button(badge.id === team.badge_id ? "Current badge" : "Use this badge", "select-badge", `data-badge="${badge.id}" ${badge.id === team.badge_id ? "disabled" : ""}`)}</div></div></article>`,
            )
            .join("") ||
          UI.empty(
            "No saved badges found. Upload a badge for any team to add it to this library.",
          );
        UI.pager(list, result, load);
        $$("[data-badge]", list).forEach(
          (b) =>
            (b.onclick = async () => {
              const controls = $$("input,button", d);
              controls.forEach((c) => (c.disabled = true));
              try {
                await APP.api(
                  `games/${g.slug}/images/team/${encodeURIComponent(team.code)}`,
                  { badge_id: Number(b.dataset.badge) },
                  "PATCH",
                );
                await saved();
                d.close();
                UI.toast("Badge linked.");
              } catch (e) {
                $(".hint", d).textContent = e.message;
                controls.forEach((c) => (c.disabled = false));
              }
            }),
        );
      } catch (e) {
        if (current === request) $(".hint", d).textContent = e.message;
      }
    }
    $("#badge-search", d).oninput = () => {
      clearTimeout(timer);
      request++;
      timer = setTimeout(() => load(), 200);
    };
    await load();
  }
  async function requests() {
    if (!APP.me.site_admin) return;
    let panel = $("#requests-panel");
    if (!panel) {
      panel = document.createElement("section");
      panel.className = "panel settings-card";
      panel.id = "requests-panel";
      $("#adp-people").append(panel);
    }
    const rows = await APP.api("admin/requests");
    const accountRequests = rows.filter((row) => row.kind !== "game");
    const gameRequests = rows.filter((row) => row.kind === "game");
    panel.innerHTML =
      "<h3>Account requests</h3>" +
      accountRequests
        .map(
          (r) =>
            `<article class="flair-item"><div><b>${esc(r.name)} · ${esc(r.kind)}</b><p>${r.kind === "participation" ? "Requests permission to participate, record matches, and view profile pictures." : r.kind === "handle" ? "Requested handle: " + esc(r.payload.handle) : "Merge fill-in #" + r.payload.source + " into player #" + r.payload.target}</p></div><div>${button("Approve", "approve", `data-request="${r.id}"`)}${button("Reject", "reject", `data-request="${r.id}"`)}</div></article>`,
        )
        .join("") +
      (accountRequests.length ? "" : UI.empty("No account requests.")) +
      '<section id="game-requests"><h3>Game requests</h3>' +
      (gameRequests.map((r) =>
        `<article class="flair-item"><div><b>${esc(r.payload.name)}</b><p>Requested by ${esc(r.name)} (@${esc(r.handle)})</p>${r.payload.note ? `<p>${esc(r.payload.note)}</p>` : ""}</div>${button("Mark reviewed", "approve", `data-request="${r.id}"`)}</article>`,
      ).join("") || UI.empty("No game requests.")) + "</section>";
    $$("[data-request]", panel).forEach(
      (b) =>
        (b.onclick = async () => {
          try {
            await APP.api("admin/requests/" + b.dataset.request, {
              approve: b.dataset.action === "approve",
            });
            await requests();
            await people();
          } catch (e) {
            UI.toast(e.message);
          }
        }),
    );
  }
  await Promise.all([people(), requests(), loadRoles()]);
  if (APP.params.get("view") === "people") {
    $("#adt-people").click();
    if (location.hash === "#game-requests") $("#game-requests")?.scrollIntoView();
  }
});
