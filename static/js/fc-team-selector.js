import { teamCategories, categoryLabel } from "./game-kinds.js";

const key = (value) => String(value || "").normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const categoryOf = (team) => team.gender.toLowerCase();

export function footballStars(overall) {
  if (overall == null) return "";
  const rating = Math.max(0.5, Math.min(5, Math.floor((overall - 35) / 5) / 2));
  const stars = Array.from({ length: 5 }, (_, index) => {
    const filled = Math.max(0, Math.min(1, rating - index));
    return `<i aria-hidden="true" style="--star-fill:${filled * 100}%">★</i>`;
  }).join("");
  return `<span class="fc-team-stars" role="img" aria-label="${rating} out of 5 stars">${stars}</span>`;
}

export function showTeamSelector(dialog, { catalog, sides, focusSide, flagFor, apply, kind = "fc" }) {
  // Madden catalogs store the conference in nation and the division in league.
  const madden = kind === "madden";
  const known = teamCategories(kind);
  const { $, esc, select } = UI;
  const root = $("#team-selector", dialog);
  const confirm = $("#team-apply", dialog);
  root.innerHTML = '<div class="fc-team-matchup"><section class="fc-team-side" aria-label="Home team"></section><span class="fc-team-versus" aria-hidden="true">VS</span><section class="fc-team-side fc-team-away" aria-label="Away team"></section></div>';
  const selected = [null, null];
  function update(side, team) {
    selected[side] = team;
    confirm.disabled = selected.some((item) => !item);
  }
  const controls = [...root.querySelectorAll(".fc-team-side")].map((section, side) => {
    const { player, team: initial } = sides[side];
    const label = side === 0 ? "Home" : "Away";
    const name = label.toLowerCase();
    const clubs = initial?.archived ? [...catalog, initial] : catalog;
    const genders = [...new Set([...known, ...clubs.map(categoryOf)])];
    const fieldName = (field) => `team-${name}-${field}`;
    section.innerHTML = `
      <header class="fc-team-side-head"><strong>${label}</strong><span>${esc(player || "Player " + (side + 1))}</span></header>
      <div class="fc-team-filters">
        ${select("Category", fieldName("category"), genders.map((item) => [item, categoryLabel(item)]),
          initial ? categoryOf(initial) : known[0])}
        ${select(madden ? "Conference" : "Country", fieldName("country"), [], "")}
        ${select(madden ? "Division" : "League", fieldName("league"), [], "")}
      </div>
      <div class="fc-team-stage">
        <button class="fc-team-arrow" type="button" data-club-step="-1" aria-label="Previous ${name} club">‹</button>
        <div class="fc-team-club" aria-live="polite">
          <div class="fc-team-crest"></div><h3></h3><p></p>
        </div>
        <button class="fc-team-arrow" type="button" data-club-step="1" aria-label="Next ${name} club">›</button>
      </div>
      <div class="fc-team-rating">
        <div><strong data-overall></strong><span>Overall</span></div>
        <span data-stars></span>
      </div>
      <details class="fc-team-find">
        <summary>Find a team</summary>
        <label class="sr-only" for="${fieldName("search")}">Search ${name} teams by name or code</label>
        <input id="${fieldName("search")}" class="input" type="search" placeholder="Team name or code" autocomplete="off">
        <div data-club-results></div>
      </details>`;
    const [category, country, league] = section.querySelectorAll("select");
    const flag = document.createElement("img");
    flag.alt = "";
    flag.hidden = true;
    flag.className = "fc-team-country-flag";
    country.closest(".field").append(flag);
    const search = `#${fieldName("search")}`;
    const result = $("[data-club-results]", section);
    const filters = { country: "", league: "" };
    const categoryClubs = () => clubs.filter((club) => categoryOf(club) === category.value);
    const countryClubs = () => categoryClubs().filter((club) => !filters.country || club.nation === filters.country);
    const filtered = () => countryClubs().filter((club) => !filters.league || club.league === filters.league);
    let selection, choices = [];
    function options(control, values, current, any) {
      control.replaceChildren(new Option(any, ""), ...[...new Set(values.filter(Boolean))]
        .sort((a, b) => a.localeCompare(b)).map((value) => new Option(value, value)));
      control.value = values.includes(current) ? current : "";
      return control.value;
    }
    const arrows = [...section.querySelectorAll("[data-club-step]")];
    function show(team) {
      selection = team;
      $(".fc-team-crest", section).innerHTML = team ? UI.catalogVisual(team) : "";
      $(".fc-team-club h3", section).textContent = team?.name || "No teams in this category";
      $(".fc-team-club p", section).textContent = team?.league || team?.nation || "";
      $("[data-overall]", section).textContent = team?.overall ?? "—";
      $("[data-stars]", section).innerHTML = footballStars(team?.overall);
      for (const arrow of arrows) arrow.disabled = choices.length < 2;
      const image = filters.country && !madden ? flagFor({ nation: filters.country }) : "";
      flag.hidden = !image;
      if (image) flag.src = image;
      country.classList.toggle("has-team-flag", Boolean(image));
      update(side, team);
    }
    function refresh(preferred) {
      filters.country = options(country, categoryClubs().map((team) => team.nation), filters.country, "All");
      filters.league = options(league, countryClubs().map((team) => team.league), filters.league, madden ? "All divisions" : "All leagues");
      choices = filtered();
      show(choices.find((team) => team.id === preferred?.id) || choices[0]);
    }
    function choose(team) {
      category.value = categoryOf(team);
      filters.country = team.nation;
      filters.league = team.league;
      refresh(team);
    }
    category.onchange = () => {
      refresh();
      renderSearch();
    };
    country.onchange = () => {
      filters.country = country.value;
      filters.league = "";
      refresh();
    };
    league.onchange = () => {
      filters.league = league.value;
      refresh();
    };
    for (const arrow of arrows) arrow.onclick = () => {
      const index = choices.indexOf(selection) + Number(arrow.dataset.clubStep);
      show(choices[(index + choices.length) % choices.length]);
    };
    function renderSearch() {
      const query = key($(search, section).value.trim());
      result.replaceChildren();
      if (!query) return;
      const matches = categoryClubs().filter((team) => !team.archived && key(team.name + " " + team.code).includes(query));
      if (!matches.length) {
        result.textContent = "No matching teams.";
        return;
      }
      for (const team of matches.slice(0, 12)) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = team.name;
        button.onclick = () => {
          choose(team);
          $(search, section).value = "";
          result.replaceChildren();
          $("details", section).open = false;
          $("summary", section).focus();
        };
        result.append(button);
      }
    }
    $(search, section).oninput = renderSearch;
    if (initial && clubs.some((team) => team.id === initial.id)) choose(initial);
    else {
      if (!categoryClubs().length && clubs.length) category.value = categoryOf(clubs[0]);
      refresh();
    }
    return category;
  });
  confirm.onclick = () => {
    if (selected.some((item) => !item)) return;
    apply(selected);
    dialog.close();
  };
  dialog.showModal();
  controls[focusSide].focus();
}
