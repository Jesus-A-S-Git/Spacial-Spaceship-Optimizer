# Ship Layout Optimizer (web)

A static website that runs the Python ship layout optimizer in your browser using
[Pyodide](https://pyodide.org). No server and no build step, so it hosts on GitHub Pages.

## Folder layout

```
ship-optimizer-site/
├── index.html                   optimizer page
├── analyze.html                 Top 100 analysis page
├── battle.html                  Ship vs ship page
├── editor.html                  Layout editor (hand edits with the engine's live score)
├── sw.js                        service worker: offline use, fresh pages after a deploy, update notice
├── manifest.webmanifest         web app manifest (install the site as an app)
├── icons/                       app icons (SVG, 192 and 512 px PNG)
├── css/
│   ├── theme.css                shared design system (all pages)
│   ├── style.css                styling
│   ├── analyze.css              Top 100 page
│   ├── analyzetypes.css         Top 100 page: Layout types, Room pairs, Player changes, Closest ship tabs
│   ├── players.css              Top 100 page: Players and Alliances tabs
│   ├── search.css               the search box in every page's header
│   ├── battle.css               Ship vs ship page
│   ├── editor.css               Layout editor page
│   ├── tuner.css                optimizer page: Room list tuner, Compare matrix, Setup history
│   └── extras.css               Projects tab, presets, guided tour, shortcut sheet, tap tooltips (optimizer and Top 100 pages)
├── js/
│   ├── theme.js                 every page, in <head>: colour theme (dark, light, system), the theme button
│   ├── util.js                  small helpers every page shares (HTML escaping, elements, base64url, downloads, CSV)
│   ├── app.js                   settings forms, start/stop, SVG layout drawing, downloads
│   ├── hulls.js                 "Find a ship hull" box (browser version of tools/grab_hull.py)
│   ├── gamerooms.js             room-name autocomplete with real game sizes and types
│   ├── categories.js            room types and colours (shared by both pages)
│   ├── top.js                   top-100 data: hull matching, starting layouts
│   ├── recommend.js             room recommender: rooms for a build, scaled to the hull, limited to its ship level
│   ├── layoutio.js              layout text: Copy coordinates and its inverse (Import a layout), room-list matching
│   ├── share.js                 share links (layout in the URL hash) and the search history store
│   ├── overlays.js              layout overlays (walking time, armor coverage, cut-off rooms) and the two-layout diff
│   ├── results.js               results-area extras: overlays, Compare two layouts, share link, PNG / print, history
│   ├── roomwhy.js               "Why is this room here?": click a room for a plain explanation from the score terms
│   ├── pwa.js                   every page: registers sw.js, "update available" bar, reduced-motion scrolling
│   ├── projects.js              projects: storage, export file and its strict reader (no page code)
│   ├── projectsui.js            Projects tab: save, open, rename, duplicate, delete, export / import, storage readout
│   ├── presets.js               settings presets, reset to defaults, what differs from the defaults
│   ├── runkit.js                run experience, pure parts: run advisor numbers, batch queue storage, run summary
│   ├── runkitui.js              run experience on the page: advice, run summary card, Polish now, done notice, queue
│   ├── taptip.js                tap a picture for its hover text (phones); bigger labels on small pictures
│   ├── roomtuner.js             Room list tuner: what one room more or fewer is worth, apply a change
│   ├── comparematrix.js         Compare matrix: up to six layouts side by side, CSV download
│   ├── setupundo.js             Setup history: restore points of the hull, room list and settings
│   ├── tour.js                  first-visit guided tour, Help links, keyboard shortcuts ("?")
│   ├── analyze.js               Top 100 page charts and layout gallery
│   ├── analyzeguides.js         Top 100 page: Room guide, Hull guide and Trends tabs (line charts)
│   ├── shipmeasures.js          per-layout measures of one ship (Top 100 page, Compare your ship)
│   ├── layouttypes.js           layout-type measures, likeness and differences of two layouts, undo of a player's change
│   ├── analyzetypes.js          Top 100 page: Layout types, Room pairs, Player changes and Closest ship tabs
│   ├── analyzeloadouts.js       Top 100 page: Loadouts tab, hull gallery, Copy to optimizer links, Download CSV
│   ├── analyzeinsights.js       Top 100 page: Room list planner, What changed and Score vs rank tabs
│   ├── analyzeroute.js          Top 100 page: an address for every tab and pick (#players/<name>, #hullguide/<id>), back / forward
│   ├── analyzeplayers.js        Top 100 page: Players and Alliances tabs, rebuilding a player's earlier layouts
│   ├── search.js                every page: the search box in the header (players, alliances, hulls, rooms, tabs)
│   ├── battle.js                Ship vs ship page and its mock battle model
│   ├── battletour.js            Ship vs ship: tournament standings, ratings, CSV, your stored layouts
│   ├── battletune.js            Ship vs ship: loadout tuner, model rules, assumptions, sensitivity
│   ├── battlelab.js             Ship vs ship: the tournament, tuner and rules panels
│   ├── battleworker.js          Ship vs ship: worker that runs the long fights
│   ├── editorcore.js            Layout editor logic: rooms in engine order, edits, legality checks, undo / redo, setup signatures,
│   │                            room list edits, shoves, deck copy / paste, What if spots
│   ├── editor.js                Layout editor page: drawing, mouse / touch / keyboard, live score, suggestions, save / send,
│   │                            tabs, Layout check, Stamps
│   ├── editorstamps.js          Layout editor stamps: place a deck pattern where it is legal, save a selection as a stamp
│   ├── editorlint.js            Layout editor check: plain-language notes on a layout, each with a fix where it can
│   └── worker.js                Web Worker: loads Pyodide and runs the optimizer off the main thread
├── python/
│   ├── ship_layout_finder.py    YOUR optimizer, unmodified
│   └── web_driver.py            glue: injects web settings, runs the search loop, returns JSON
├── data/
│   ├── ships.json               every ship hull, built by tools/build_ship_list.py
│   ├── rooms.json               every room design (size, type), built by tools/build_room_list.py
│   ├── top_layouts.json         top-100 ladder layouts (compact), built by tools/analyze_top.py
│   ├── top_analysis.json        top-100 statistics, learned patterns and calibrated weights (Top 100 page)
│   ├── top_page.json            the part of top_analysis.json the optimizer and Ship vs ship pages use (~60 KB)
│   ├── top_ships.json           every top ship's per-layout measures (Compare your ship tab, loaded on open)
│   ├── top_engine.json          Engine vs top 100 (Optimizer check tab, loaded on open)
│   ├── top_rooms.json           room guide per room type and design (Room guide tab, loaded on open)
│   ├── top_hulls.json           hull guide per hull flown (Hull guide tab, loaded on open)
│   ├── top_history.json         every saved top-100 snapshot, measured (Trends tab, loaded on open)
│   ├── top_stamps.json          deck patterns many top ships build the same way (Layout editor stamps)
│   ├── top_types.json           layout types, room pairs against chance, every top ship's type measures (loaded on open)
│   ├── top_changes.json         what each player changed between two refreshes (Player changes tab, loaded on open)
│   ├── top_players.json         player pages, alliances, names for the search box (Players and Alliances tabs, ~65 KB)
│   ├── top_timeline.json        each player's layout changes, snapshot to snapshot (loaded when a player card opens)
│   ├── top_loadouts.json        loadouts by rank and hull size, rank tests, hull placement consensus (loaded on open)
│   ├── top_planner.json         room lists per hull and rank bracket: typical list, variants (Room list planner tab)
│   ├── top_digest.json          the latest refresh against the one before (What changed tab)
│   ├── top_digest.md            the same summary as markdown, ready to post
│   └── top_score_rank.json      the engine's score of every top layout against rank and trophies (Score vs rank tab)
├── tools/
│   ├── grab_hull.py             command-line hull grabber
│   ├── build_ship_list.py       writes data/ships.json (reuses grab_hull.py)
│   ├── build_room_list.py       writes data/rooms.json
│   ├── pixyship_fetch_layouts.py   fetches the top-100 ladder layouts from PixyShip
│   ├── analyze_top.py           analyses them (patterns, priors, room and hull guides)
│   ├── history_top.py           measures every top-100 snapshot in the git history (Trends tab)
│   ├── stamps_top.py            writes top_stamps.json (deck patterns of the top 100, for the Layout editor's Stamps)
│   ├── layout_types_top.py      writes top_types.json and top_changes.json (Layout types, Room pairs, Player changes, Closest ship)
│   ├── players_top.py           writes top_players.json and top_timeline.json (Players, Alliances, site search)
│   ├── loadouts_top.py          writes top_loadouts.json (Loadouts tab, Hull guide gallery and placement consensus)
│   ├── insights_top.py          writes top_planner.json, top_digest.json / .md and top_score_rank.json
│   ├── benchmark_top.py         measures how close the optimizer gets to real top ships (16 ships, 4 setups); --save / --compare check engine changes; --armor reports armor vs players
│   ├── test_layout_tools.py     checks the layout tools (score an imported layout, suggested edits, clean-up only)
│   ├── test_cleanup_report.py   checks that a timed search shows each clean-up gain at once, with consistent scores
│   ├── test_run_report.py       checks the clean-up report of a run (time, finished, proven) the run summary reads
│   ├── test_runkit.js           checks js/runkit.js (advisor numbers, queue rules and storage, summary helpers)
│   ├── test_layoutio.js         checks that Import a layout reads Copy coordinates (and variations) back exactly
│   ├── test_layout_details.py   checks the overlays' walking times and the score split (web_driver.layout_details)
│   ├── test_share.js            checks share links, the search history and the overlays / diff helpers
│   ├── test_shipmeasures.js     checks js/shipmeasures.js against the Python measures on every top layout
│   ├── test_recommend.js        checks the room recommender
│   ├── test_history_guides.py   checks the Trends, Room guide and Hull guide data against the main analysis
│   ├── test_layout_types.py     checks layout_types_top.py (grouping, room pairs, change diffs, real snapshots, data files)
│   ├── test_layout_types.js     checks js/layouttypes.js against the Python numbers on every top layout
│   ├── test_players.py          checks players_top.py (history, timeline chain, alliance shuffle tests, the data file)
│   ├── test_search.js           checks the search ranking, the page addresses and the timeline's layout rebuild
│   ├── test_loadouts.py         checks loadouts_top.py (rank tests, size classes, consensus, the data file)
│   ├── test_insights.py         checks insights_top.py (typical lists, variants, digest, score vs rank, the data files)
│   ├── test_insights.js         checks the optimizer's room-list links (#rooms=) for every hull in top_planner.json
│   ├── test_top_paths.py        checks how top layouts are read (one-tile lifts, stacked vents, command rooms, power band)
│   ├── test_battle.js           checks the Ship vs ship mock model, tournament, tuner and sensitivity
│   ├── test_projects.js         checks projects (round trip, strict import of untrusted files, storage) and presets
│   ├── test_editor.js           checks the Layout editor logic (moves, swaps, lifts, vents, undo / redo, legality vs the engine, score terms,
│   │                            arrange tools, stamps, layout check)
│   ├── test_stamps.py           checks stamps_top.py (a pattern of three ships found once, mirror images, the data file)
│   ├── test_top_scores.js       every top-100 layout scores the same in the Layout editor and in the optimizer (Copy to optimizer)
│   ├── test_pwa.js              checks sw.js in a fake browser (install list, network first, stale-while-revalidate, offline)
│   ├── test_roomwhy.js          checks the "Why is this room here?" text and helpers
│   ├── test_util.js             checks js/util.js and that every page loads it before the scripts that use it
│   ├── test_optimizer_extras.js checks the Room list tuner, Compare matrix, Setup history, theme and CSV logic
│   ├── test_variants.py         checks web_driver.score_variants (tuner and matrix: rooms added / removed, scores, errors)
│   ├── run_tests.py             runs every check above with a summary table (see Running the tests)
│   ├── find_unused.py           lists functions nothing calls (a quick dead-code check)
│   ├── jsonout.py               write_json for the data files (shared by layout_types_top.py and loadouts_top.py)
│   ├── smoke_pages.js           browser check: the four pages load on desktop and phone with no errors (needs Playwright)
│   ├── build_sw_version.py      sets sw.js VERSION from the site files (optional before a deploy)
│   └── check_a11y.js            browser check of all pages: contrast, names, keyboard, focus (needs Playwright)
├── .github/workflows/refresh-ships.yml   rebuilds all data every two weeks (ships, rooms, top 100)
├── .github/workflows/tests.yml  runs the tests, the browser smoke test and the accessibility check on pull requests
├── .nojekyll                    tells GitHub Pages to serve files as-is
└── README.md
```

To update the optimizer, replace `python/ship_layout_finder.py` with the new version and push.
The driver only needs the `# ---- END CONFIG -` marker line and the config constant names to stay as they are.

Hull rows may use `x` (usable), `r` (resource space, only resource rooms go there) and `.` (outside).
The optional `--top50` and `--learn` (numpy) modes of the optimizer are command-line only and are not used by the web page.

## Using the page

**Optimizer page.** The settings panel follows three steps, shown as tabs and in the steps bar at the top:
**1 Hull** (type the ship's name and press *Use this hull*; editing the grid by hand is folded away),
**2 Rooms** (the room recommender, then your room list; *Add a room by type* is folded away) and
**3 Search** (time buttons, a *Start search* button and the top-100 options). Each tab has a *Next* button.
**Advanced** holds armor/lift/vent settings, scoring weights and search details. Before the first search the results
area shows a short getting-started guide; afterwards it shows the layout, with *Copy coordinates* first.
The room list can be cleared, copied as text and pasted back (for example to keep several builds).
Under the layout: overlays on the picture (walking time, armor coverage, cut-off rooms), *Why is this room here?*
(see [below](#why-is-this-room-here)), *Compare two layouts*, a
share link, PNG and print, and the search history (see [Overlays, Compare two layouts, share links, pictures,
history](#overlays-compare-two-layouts-share-links-pictures-history)).

Your own layouts: *Import a layout* (beside *Copy coordinates*, or *Import it* in the getting-started guide) reads a
layout pasted as text (your ship as it is in the game, or a result you copied earlier and changed by hand), scores it
and shows it as its own tab (**Imported**). Under every layout, *Find better edits* lists the best single hand edits
with their score gain; *Apply* makes the edit (tab **Edited**, or **Imported +2 edits**; *Undo last edit* goes back)
and looks for the next one. *Search from this layout* starts a search from it; *Clean up this layout (1 min)* runs
only the final clean-up on it. Imported and edited layouts are kept in the browser with their last five edits (up to
four tabs; *Undo last edit* still works after a reload; *Close this tab* removes one). When the scoring settings change
(weights, armor sweet spots, bonus rooms, walking rules, learning from the top 100), your own tabs are scored again
with the new settings a moment later (and when shown); found layouts keep the score they were found with: their tabs
show it with a `*` and a note says so until the next search. Stored tabs or results that do not draw (from an older
page, or damaged) are left out (`LayoutIO.layoutProblem`).

Until a ship is picked the page uses a sample hull: step 1 stays open and results for it carry a note that they are
for the sample hull. The optimizer page loads `data/top_page.json` (patterns, priors, the recommender table and the
benchmark's armor totals), not the whole `top_analysis.json`; it falls back to that file when `top_page.json` is
missing.

**Top 100 page.** Seventeen tabs: **Overview** (key numbers, top 10 vs the rest, trophies), **Compare your ship** (paste
your layout or pick a top one and see where it differs from the top 100), **Builds** (build explorer,
offense/defense builds, power), **Loadouts** (room mix by rank bracket and hull size, which rooms go up or down with
rank), **Ships & layouts** (hulls and the layout gallery), **Room placement** (rooms per ship,
gates, hull edge, neighbours, armor and lifts), **Room guide** (a card per room type and design), **Hull guide** (a
card per hull flown, with its typical layout, placement consensus and every layout side by side), **Room list planner**
(the room list top players fly on a hull, ready for the optimizer), **Trends** (the top 100 over time), **What changed**
(the latest refresh against the one before), **Layout types**, **Room pairs**,
**Player changes**, **Closest ship** (see below), **Optimizer check** (benchmark) and **Score vs rank** (does the
engine's score say anything about rank). Each tab starts with one line on
what it shows; long tabs have quick links to their sections. Links can point at a tab (`analyze.html#builds`) or a
section (`analyze.html#secGates`). Every table has **Download CSV** (the table as shown, for a spreadsheet), and top
layouts have **Copy to optimizer** (see [More on the Top 100 page](#more-on-the-top-100-page)).

**Layout editor page** (`editor.html`, in the top menu of every page): small hand tweaks to a finished layout with
the engine's score after every edit. See [Layout editor](#layout-editor).

## Layout editor

`editor.html` opens a layout from one of three places (*Open a layout*):

* **Optimizer**: the search results and own tabs (Imported, Edited, ...) the optimizer page saved in this browser
  (`shipOptimizerResults.v1`, `shipOptimizerMine.v1`, read only). A layout of the optimizer's current hull and room
  list opens with that list (armor sweet spots included); an older one with the hull drawn in it and its own rooms.
* **Top 100**: any top-100 ship (search by rank, player or hull) on its hull from `data/ships.json`, with its own
  rooms and armor count. Extended hulls have their added tiles as resource space, except the tiles the player put
  other rooms, lifts or vents on (`Top100.hullFor`, the same hull the Top 100 page's *Copy to optimizer* link
  uses), and the room list has one row per room name, type and size in the same order as that link. So a top-100
  layout scores the same in the editor and in the optimizer (`tools/test_top_scores.js` checks every one).
  Before, the editor drew every Extended tile as normal hull as soon as one of them held another room: the engine
  then had more armor spots there (on the 1 Jan data 56 of 95 top layouts scored differently, rank 29 by 10 points,
  all of it armor value).
  `editor.html?rank=5` opens rank 5 directly.
* **Paste**: the *Copy coordinates* text or a layout JSON (`LayoutIO.parse`), matched to the optimizer's room list or,
  when it does not match, a room list made from the layout (`LayoutIO.roomListFrom`). The hull is the one typed, else
  the optimizer's if every tile fits on it, else the ship hull it fills best. This editor's own *Download JSON* opens
  with its hull and room list as they were.

Editing (mouse, touch and keyboard): drag a room, lift or vent (snaps to whole tiles); Shift+click (or *Multi-select*)
and a box drag on an empty spot select several, which move together; *Swap* (S) swaps two rooms the way the engine
does (each takes the other's floor row, left edges lined up); a selected lift has end bars to drag longer or shorter
(or Shift/Alt+arrows, or the *Lift* buttons); *Draw lift* drags a new lift down a free column, *+ Lift* / *+ Vent* (L / E)
add one on the nearest free spot, *Vents* adds and removes vents by tapping, Delete removes the selected rooms, lifts and
vents. On the layout, `]` / `[` select the next / previous piece and the arrows move
it; Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) undo and redo without limit (the last 150 steps are kept with the document in this
browser, `shipEditorSession.v1`, so a reload goes on where you were). *History* lists every step with its score change;
picking one goes back to it. Zoom with - / Fit / + (or Ctrl+wheel); on a phone the zoomed layout scrolls with one finger
on an empty spot while a finger on a piece drags it.

Legality is checked at once in the page (`EditorCore.problems`, a port of `web_driver.layout_problems` with the same
wording: rooms off the grid or sticking out of the hull, other rooms on resource space, resource rooms off it when not
allowed, overlaps, lifts leaving the hull or running through rooms, vents on rooms or lifts, touching vents in the
original vent mode, more vents than allowed; one-tile lifts and stacked game-like vents are legal, as top ships run them). Problem pieces get a red outline and a list with *select* links. A legal layout
is scored a moment after each edit by the engine in a Web Worker (js/worker.js message **`terms`** ->
`web_driver.score_breakdown`, added for the editor: `score_layout` plus the score split into its terms, which always
add up to it; anything not listed is "Other"), with the optimizer page's scoring settings from this browser (weights,
sweet spots, bonus rooms, learning from the top 100) and the document's armor count. The panel shows the score, its
change since the step before and per term, and a few numbers; results are kept per layout, so undo and redo show their
score at once. **Armor and bonus rooms are always placed by the engine**: drawn as it placed them for the layout shown,
faded while a new score is on its way. *Suggest next edit* asks the engine for the best single hand edits
(js/worker.js `edits`, 5 s, *Look longer* 20 s); pointing at one outlines it, *Apply* makes it a step and looks for the
next one. Suggestions for an earlier layout are greyed out.

Saving: *Copy coordinates* (the optimizer's Copy coordinates text, with the engine's armor), *Download JSON* (the engine's
layout JSON, which the optimizer's Import reads, plus the hull and room list for this editor), *Download picture* (PNG
for sharing), *Copy share link* (the document packed into the link's `#l=`: deflated, the hull by ship id when it is a
plain ship hull; about 1.5 KB for a top-100 ship) and **Send to optimizer**: the scored layout becomes an own tab
**Editor** on the optimizer page (`shipOptimizerMine.v1`, in its format, checked with `LayoutIO.layoutProblem`; the
optimizer keeps the last four own tabs). When the optimizer's hull, room list or armor count are not the layout's,
the ticked box sets them to the layout's (the old ones are kept and *Put the optimizer's previous hull and room list
back* restores them); the tab then carries the optimizer's score signature, so it shows there with the same score.

### Room list, shove, decks, What if

* **Rooms** panel: the layout's room list (name, size, count). *+* adds one more of a kind on the nearest free spot
  (near the selection; on a deck floor and beside a room when it can; resource rooms on resource space first), *−* removes
  one (the selected one of that kind, else the last). Type a game room's name (`js/gamerooms.js`, the list offers them)
  and press *Add* to add any room, or *Change selected* to turn the selected room into it (same floor row and left edge
  when it fits, else the nearest free spot). The name of a kind selects all its rooms. A room list edit is a history
  step like any other: the room list rides in the state (`state.rows`), so undo, redo and the saved session take it back
  too, and the score updates. *Send to optimizer* with the box ticked hands the new room list to the optimizer.
* **Shove**: when a drag, an arrow nudge or a swap leaves rooms on top of other rooms, a bar above the layout offers
  *Shove* (Enter): the rooms in the way move sideways along their deck into free tiles, as far as they are in the way,
  and the rooms they bump move on too (`EditorCore.shove`, a port of the engine's `_push_chain`). Lifts, vents, the
  dragged rooms and the hull edge stop it; it tries each room to the side it is mostly on, then all left, then all right,
  and keeps the legal result that moves the fewest tiles. It is only offered when the result is legal (no more problems
  than before, none on the moved rooms). While you drag, dashed outlines show where the rooms would go. A room dropped
  on exactly one other can *Swap instead* (back to before the drag, then the engine's swap).
  **Deck shove**: when no sideways shove works (the deck is full), Shove moves each room in the way (the biggest first)
  to the nearest free spot on another deck: a row some other room stands on, the deck just above or below first, then
  the nearest column (`EditorCore.shoveDecks`). It passes the same legality test. The bar says "to the deck below" (or
  above), and the dashed outlines of rooms that change deck are gold. On 12 top-100 ships, 80 of 401 one-tile drags onto
  a neighbour can be shoved; 11 of those only by moving a room to another deck.
* **Several rooms at once**: Shift+click, *Multi-select* (phones), a box drag on an empty spot or Ctrl+A select several
  pieces; dragging one moves them all. **Copy deck** (Ctrl+C) copies the rows the selected rooms cover: the rooms wholly
  inside them and their vents. The bar then lists every other deck of the same height and width (first to last hull
  tile on those rows) where every copied room lands on the hull; hovering *Paste* outlines it, and *Paste* (Ctrl+V)
  replaces that deck's rooms and vents by copies of the copied ones (the room list follows: copies join their kind's
  row). Lifts stay as they are. **Before pasting**, the editor checks what the paste would leave
  (`EditorCore.pastePlan`): copied rooms that would land on a room reaching into the deck from above or below, on a lift,
  a vent or resource space are drawn red in the preview, and *Paste* shows a warning with the first problem instead of
  pasting. It offers *Shove* (the rooms in the way move aside, sideways or to another deck, when that is legal), *Skip N
  rooms* (paste without the copied rooms that do not fit; a skipped room is tried again once the others are out), *Paste
  anyway* (fix the red by hand) or *Cancel*. The history step says which rooms were shoved or left out.
* **Lift ends**: drag either end of any lift (its outer third; or the bars of a selected lift) to make it longer or
  shorter. The end snaps to a deck floor (a room's bottom row beside the lift, on a free tile) when one is within a tile.
  While you drag, each end shows a green bar when it is beside a room's floor and an orange one when it is not (the
  engine's search cuts such an end off, `trim_lifts`), small squares mark each deck the lift reaches, a red dashed outline
  means the lift would not be legal there, and the line under the layout says how long it is and how many decks it
  reaches. Drawing a new lift and dragging a lift show the same.
* **Armor preview** (toolbar box, on by default, remembered in this browser): dashed gold squares show at once, also
  while you drag, where the engine would put the armor on the layout as it is (`EditorCore.armorPreview`, a JS port of
  the engine's `armor_pick`: greedy by each tile's gain over the rooms it touches, with the same sweet spots, weights,
  first-tile bonus and "armor beside non-combat rooms" rule). When the score arrives the engine's own armor replaces it,
  and the numbers under the score say how many preview tiles match it. The preview does not know the walking corridors
  the engine keeps free or the learned top-100 sweet spots; on the checked top-100 layouts and edits it matched every
  engine tile (578 of 578 in `tools/test_editor.js`, 68 of 68 in the browser check).
* **Compare with opened** (History panel): the layout now against the one that was opened (kept with the session).
  Rooms are matched by their room list entry, the same spot first and then the nearest pairs, so two identical rooms that
  trade places are no move (`EditorCore.layoutDiff`). On the layout: each moved room's old spot dashed gold with an
  arrow to where it is now, added rooms outlined green, removed rooms, lifts and vents crossed out red. The panel counts
  the moves (and tiles), added and removed rooms, lifts and vents; lists each move (a click selects the room); and shows
  the score when opened, now, and the change by term, biggest first (`EditorCore.termDiff`; the opened layout is scored
  once if it is not in the cache).
* **What if**: select one room and press *Show heatmap* (H). The tools engine scores the layout with that room moved to
  every legal spot within 6 tiles (at most 400; untick the box for every spot of the hull, at most 1200), nothing else
  changed (js/worker.js **`many`** -> `web_driver.score_many`, which sends partial results so the squares fill in as they
  come). Each square sits where the room's top-left tile would go and is coloured by the score change: green better, red
  worse, grey about the same; the four one-tile moves have a white edge. Pointing at a square shows the room there and
  the change; a click moves it. The panel lists the one-tile moves and the best five spots. On a full top-100 hull a
  room often has only a few legal spots: remove or move a room first to see more.
* **Two engines**: the score has its own worker; suggestions and What if run in a second one (started 1.5 s after the
  first is ready). Scoring never waits for them, and *Cancel* restarts only the second worker, so the score cannot be
  left stuck by a cancelled run (checked: a vent added while suggestions run is scored in about 1 s).

### Tabs, arrange, layout check, stamps

* **Tabs**: every layout you open (from the optimizer, the top 100, a paste, a share link or `?rank=N`) gets a tab
  above the layout, with its own undo history and selection. Click a tab (or use the arrow keys on it) to switch;
  *&times;* closes it; *Duplicate* opens a copy with its history, to try something without losing the original. At
  most 8 tabs (opening a 9th closes the oldest one that is not shown). All tabs stay in this browser
  (`shipEditorSession.v2`; the shown tab keeps 150 steps of history, the others 40, fewer when storage is short), and
  a `?rank=N` link adds its tab to them instead of replacing them. The copied deck (Copy deck) stays when you switch, so
  a deck can be pasted into another tab's layout of the same width. The score cache knows the hull, so two tabs with
  the same rooms on different hulls never share a score.
* **Arrange** (tool bar, for the selection): *Mirror* (M) flips it left-right in its own box (each piece stays on its
  rows, so the rooms swap sides in place); *Mirror across* (Shift+M) moves it to the other side of the ship, across
  the hull's width on those rows; *Align floors* puts the selected rooms on one floor row (the one most of them
  already use); *Distribute* keeps the left-most and right-most room and gives the ones between equal gaps. Each one
  is refused, with the reason ("Not done (it would not be legal): Laser (2x2) at 12, 5 overlaps Bedroom."), when it
  would add a problem the layout did not have (`EditorCore.mirror`, `alignFloors`, `distribute`).
* **Layout check** (panel, `js/editorlint.js`): plain notes on a legal layout, grouped by kind, updated after every
  edit. *Select* selects the pieces (and marks the tiles) it is about; *Fix* first scores the fix (the score engine
  for a local edit or another armor count, the tools engine's `many` for a move) and shows "score 812.4 -> 830.1
  (+17.7)" with *Apply*; nothing changes before that. The checks:
  * **Cut off**: combat or priority rooms crew cannot walk to from the main group (the engine's walking: floor rows,
    lift tiles, vents; `tools/test_editor.js` checks it gives the engine's unreachable room pairs on every scored
    layout). One note per group cut off together, with the missing link: the empty tiles on the floor row (fix: vents
    there) or the shortest lift from beside the group to the main group (fix: add it).
  * **No armor**: combat and priority rooms with no armor beside them (the engine's armor once scored, else the
    armor preview). Fix: the armor count that gives it armor (the preview decides), else a move to the best nearby spot
    with a free tile beside it.
  * **On the hull edge**: reactors and shields with a side on the hull edge. Fix: the best spot within 6 tiles that is
    off the edge (the engine scores each).
  * **Lift end**: a lift end beside no room floor (and no vent). Fix: cut it to the decks it reaches, or remove it
    when it reaches one deck or none.
  * **Vent**: vents that link nothing (the engine's `useless_vents`). Fix: remove them.
  * **Far from lifts**: rooms more than 14 tiles' walk from the nearest lift. Fix: a lift beside its row of rooms to
    another deck, when there is a free column.
  * **Wasted tiles**: groups of 3 or more empty hull tiles (no room, armor, lift, vent or bonus room). Fix: a higher
    armor count when some of them are beside a combat room.
  Every local fix must keep the layout legal and cut no room off. On the top 40 layouts the fixes gained
  points in 50 of 57 cases (cut-off links -50 to +3100, vents -3 to +350, lift ends -6 to +220; the two armor count
  fixes changed nothing), which is why the score change is shown before a fix is applied.
* **Stamps** (panel, `js/editorstamps.js`, `data/top_stamps.json`): small pictures of deck patterns many top-100
  ships build the same way, made by `tools/stamps_top.py` every two weeks (in the GitHub Action): rows of 2-4 rooms
  side by side ("Reactor + Weapon", 49 top ships), rows with a lift at one end, rows with an armor belt above or below,
  and two stacked rows. Weapons (lasers, missiles, cannons, hangars) count as one kind, a pattern and its mirror
  image are one pattern, and only patterns at least 3 ships build are kept (28 stamps now). *Show* picks a kind.
  Drag a stamp onto the layout with the mouse, or press it (on a phone: tap) and tap the layout: green corners mark
  every legal spot, the stamp snaps to the nearest one within 2 tiles, and the ghost turns red with the reason where it
  cannot go. Placing it moves rooms of your room list into its slots (the same size and kind; a room already in the
  way first, then the nearest); a room in the way that fits no slot takes the spot one of those left (the same size),
  else the stamp is refused; a slot your list has no room for is added to the room list (untick *Add rooms the room
  list lacks* to leave it empty). Its lifts are added (joined to a lift in the same column), its armor is only drawn
  (the engine places armor). One step of the history. *Save selection as my stamp* keeps the selected rooms (and the
  lifts and vents with them) as a stamp of your own in this browser (`shipEditorStamps.v1`, 30 at most; *&times;*
  deletes one).

`node tools/test_editor.js` checks the editor's logic: its defaults and `setupSig` against `js/app.js`, top-100
layouts read in the engine's room order, moves, swaps, lifts and vents, undo / redo, every legality check, the instant
check against `layout_problems` on random edits (python3), that the score terms add up to the score, share links and
that the copied text reads back; room list edits (add, join a kind's row, remove, change, back to the start, nothing
else moves, resource rooms on resource space, undo with the room list), shoves (legal, rooms stay on their deck, the
fewest tiles, around a lift, none without spare tiles, and every one-tile drag onto a neighbour on 12 top-100 ships),
`legalMoves` (every legal spot and only those), deck copy / paste and `score_many` against single scores; deck
shoves (a full deck sends the room below; only when no sideways shove works), the paste plan (clean paste, a room
reaching into the deck: warn, skip leaves it legal, shove moves it aside), lift ends (decks reached, snapping, no snap
into a room), the armor preview (free tiles, shared tiles first, priority rooms, the non-combat rule, and against the
engine's armor on scored layouts), and the layout diff (swapped twins are no move, added, removed, vents, term changes)
the arrange tools (mirror in the box and across the deck, lifts too, align, distribute, refusals, and every result legal
on top layouts), stamps (the data file, reuse, add or leave out a missing room, trade places, refusals, every spot
legal, a selection saved and read back) and the layout check (a cut-off room and its lift, a vent gap, lift ends,
vents, armor, the hull edge, empty tiles, every local fix legal on top layouts, and its walking model against the
engine) (`--quick` skips the python part). `python3 tools/test_stamps.py` checks the stamp miner.

## Import a layout

*Import a layout* takes the exact text *Copy coordinates* gives (`js/layoutio.js` `parse` is the inverse of
`coordsText`; `node tools/test_layoutio.js` checks that it gives back the very same layout on real top-100 hulls),
or the JSON of *Download layout*, or a file with either (*Load file*):

```
Small Reactor #1 [Reactor] (3x2) -> 4, 7
Bedroom #2 [Bedroom] (3x2) -> 12, 1
Lift column x=9: y 1-6
Vent (1x1) -> 15, 4
Armor (45): (3,4) (4,4) ...
```

Small variations are read too: no `[type]`, no `(WxH)` (the size then comes from the room list), `at`, `:` or `=`
instead of `->`, `(4, 7)` or `x 4 y 7`, list bullets, lines in any order, `Lift x=9 y 1 to 6`, `Vent: 9, 3`. A line
that starts with *Lift* but has no lift range is read as a room (`Lift Room (2x2) -> 3, 4`). Lines that are not
understood are left out and the message says why for the first one (more than two numbers for a position, as in
`Vent -> 3, 4, 5`; a size with no room name, as in `3x2 -> 1, 1`; ...). A number used twice (`Bedroom #1` on two lines)
keeps both rooms and says so. *Check and score* also runs with Ctrl+Enter; Escape closes the box. Rooms are matched to
the room list by name and size (`Bedroom #2` is the second Bedroom), then a renamed room by type and size. If the
layout and the room list do not match, the page says which rooms are unknown or how the counts differ, and offers
*Use this layout's room list* (the room list is replaced by the layout's rooms, types from the `[type]` labels or the
game room list; *Undo the room list change* after the import puts the old list back). The engine then checks the layout against
the hull (`web_driver.score_layout`: rooms off the hull or on the wrong kind of tile, rooms on top of each other,
lifts through rooms, vents on rooms or touching), names each problem, or scores it and shows it as the **Imported**
tab with the same picture, numbers and downloads as a search result. **Armor and bonus rooms are always placed by
the engine** (the message says how many of its armor tiles are where your text had armor). From there,
*Search from this layout* starts a normal search (Search tab time and cores) from it alone (no top-100 or deck
starts beside it), and *Clean up this layout* runs only the final clean-up on one core for a minute (`polish_only`:
every clean-up pass until none gains, then kick and repolish); both show their result as **Best** next to your tab.

## Suggested edits (Find better edits)

*Find better edits* asks the engine for the best single hand edits of the layout shown
(`web_driver.suggest_edits`, in its own Web Worker so the page never freezes): every edit the clean-up's small-edit
pass tries (`room_tweaks`: move a room to a free spot, nudge it 1-3 tiles and shove what is in the way, swap it with
another room; `lift_tweaks`: move, stretch, shorten, add or remove a lift, open a new lift column through full decks,
split a tall lift or merge two; `vent_tweaks`: move, add or remove a vent, set two rooms apart with a vent between them),
each scored in full, never one that cuts off more combat rooms. It stops after 5 seconds and lists the best five, one
per room, best first, with the score gain and a short description ("Swap Shield Generator with Small Reactor #2",
"Move Bridge 2 right (shoves Car Garage 3 left)", "Remove the lift at x=6"). Cheap edits (moves, nudges, lifts,
vents) go first, so every room is tried within the first seconds; the swaps follow (priority rooms first). When it
did not get through every edit, *Look longer (20 s)* goes on from where it stopped (the counts and seconds shown are
for all the calls on this layout together; a job cut off by the time limit is counted once). *Cancel* stops a running
edit search (the tool worker is ended, Python cannot be interrupted, and a new one starts loading at once); *Import*
while an edit search runs stops it the same way, so the import is not held up. *Reset everything* and *Load settings
file* end the tool worker too. Pointing at an edit (or
tabbing to its *Apply*) dims the picture and outlines the rooms, lifts and vents it moves: dashed gold where they are,
blue where they go, with an arrow. *Apply* switches to the edited layout (already scored) and looks for the next edit,
so a few clicks do what a long session of hand tweaks used to; *Undo last edit* steps back. When no single edit
helps, *Clean up this layout* still can: it also tries several edits in a row.

`python3 tools/test_layout_tools.py` checks both engine entry points on real top-100 layouts: scores equal the
engine's, problems are named, every listed edit re-scores to its gain, *Look longer* goes on, and the clean-up only
run never ends worse than the imported layout.

## Overlays, Compare two layouts, share links, pictures, history

Everything here is in the results area under the layout and only reads layouts: the engine's search is unchanged.

**Overlays.** The buttons above the picture (*Show: Rooms / Walking time / Armor coverage / Cut-off & detours*,
remembered in this browser) draw over the layout; a legend below the picture explains the colours, and pointing at a
room gives its numbers.

* *Walking time*: each room coloured (one blue ramp, dark = short) by its average walking time to the other combat
  rooms; the number on it is that time. Hover: average trip, worst trip and where to, worst detour, combat rooms it has
  no route to. A combat room with no route at all is red; a non-combat room crew cannot reach is grey and dashed.
* *Armor coverage*: the armor tiles touching each room (sides, not corners, as the engine counts) against its sweet
  spot: below (orange, `-`), in it (green), above (blue, `+`); non-combat rooms grey.
* *Cut-off & detours*: combat rooms cut off from others (red, `x3` = no route to 3 combat rooms), rooms with a worst
  detour of 20+ tiles (yellow), short detours (plain), non-combat rooms crew cannot reach (grey, dashed).

The walking numbers come from `web_driver.layout_details` (tool worker, `details`): it walks the finished grid exactly
as `finalize()` does for its reach metrics (armor, filler and non-combat rooms block; game-like walking walks through
every room), Dijkstra from every combat room. The per-room worst trips and detours average to the layout's own
`reach_avg` / `detour_avg` and the cut-off counts give its unreachable pairs (`python3 tools/test_layout_details.py`
checks this on real top-100 layouts, with game-like walking on and off). Walking overlays need the layout's own hull
and room list in the settings; armor coverage works for every layout.

**Compare two layouts** (under *Compare the found layouts*, when there are two tabs or more): pick any two tabs (Best,
Alt, Imported, Edited, Shared, History; *Swap* turns them round). It shows the score change and how many rooms moved,
a picture of the second layout with each moved room's old place dashed (gold), its new place (blue) and an arrow,
lifts and vents added or removed, the list of moved rooms, the numbers of both side by side with the change (better
in green), and the **score by term**: the engine's score split into its parts (`web_driver.score_split`, the same
split as `tools/analyze_top.py` `score_terms`; armor value, rooms without armor, sweet spot misses, detours, empty
tiles, learned patterns ...; *bonus rooms (shown score only)* is the 2x2 / bonus-room reward the shown score adds),
biggest change first, totals = the shown scores. Identical rooms are paired by position, so two Bedrooms that swapped
places are no move.

**Copy share link** (beside *Copy coordinates*): a link to this page with the layout in the hash
(`index.html#layout=z...`): hull (grid rows, run-length coded, and the ship's name), room list (name, type, size,
count, armor sweet spot, level), armor count and the layout (room positions, lifts, vents), as compact JSON,
compressed (`deflate-raw`, base64url; about 650 characters for a 28-room ship, 1,250 for 62 rooms on a 62x24 hull).
Opening it sets the hull, room list and armor count to the link's (a note offers *Undo: put my hull and room list
back*), then imports the layout through *Import a layout* as the **Shared** tab, scored with your scoring settings
(the note says when that differs from the score when shared). Armor and bonus rooms are placed by the engine, as for
any import. A cut-off, changed or foreign link is refused with a plain message (`Share.decode`: checks the version,
the sizes, that every room is on the hull and that the positions match the room list; at most 30,000 characters and
200 KB unpacked); links over 8,000 characters still copy but the message warns that some apps cut long links.
`node tools/test_share.js` checks the round trip (link -> import gives the very same state) on real top-100 hulls.

**Download picture (PNG)**: the picture as shown (with the overlay, if one is on) at twice the size, with a title
line (ship, tab, score, overlay). **Print view** (or the browser's Print): a print-friendly page with a title line,
the picture, its legends, the numbers and the room coordinates; settings, buttons and the other boxes are left out.

**Search history** (above the tabs): the best layout of each finished or stopped search (and clean-up), with date,
time spent, cores and score, kept in this browser (`SearchHistory`, `localStorage` `shipOptimizerHistory.v1`: 8 per
hull, 12 hulls, about 1.5 MB at most; the oldest go first, and when the storage is full only the newer half is kept).
Your hull now is listed first and the best of each hull is starred. *Open* shows one as the **History** tab (an own
tab, re-scored with the current scoring settings when they changed); for another hull or room list it first sets
those (with *Undo*). *Remove* and *Clear history* delete entries. A layout found again replaces its older entry.

## Room list tuner (what if I add or remove a room)

Under the found layouts, *Room list tuner* answers "what is one room more or fewer worth on this hull?".
Press *Try every change*. It works on the shown layout (or the search's best) and tries, one at a time:

- one more room of each row of your room list ("adding a 2nd Shield Generator"),
- one fewer room of each row (the row's last room leaves its spot),
- with *Also try room types not in the list* ticked: one room of each type you do not have yet, at the best level
  your ship level can build (starbux and event rooms are left out).

A room is only tried when it fits the hull's free tiles. The other rooms stay where they are, a new room goes into free
space, then the layout gets a short clean-up (*Time per change*: 2, 4 or 8 seconds). The layout itself first gets the
same clean-up, so every change is compared with the same yardstick. The list shows the score change, best first, and
the three score terms that change most. A change that needs more power than the reactors make is marked.

*Apply* changes the room list and opens that layout as a **Tuned** tab: search from it for a fully optimised layout.
The Setup history can undo it. *Cancel* stops after the change being tried (a few seconds at most); the page stays
usable while it runs (the work runs in the tool worker, `web_driver.score_variants`, `js/worker.js` type `variants`).
The score counts no firepower, so removing a weapon can score higher: use the list to judge space and placement.

## Compare matrix

*Compare matrix* puts up to six layouts side by side. Pick them from the layout tabs, the search history, your projects'
tabs and the top-100 layouts on the same hull. *Compare* scores every layout again with the weights in your settings, each on
its own hull, room list and armor count (top-100 layouts on the ship's plain hull, with the engine's own armor), so the
numbers compare. The table shows a small picture, the score, every score term and key measures (armor, touch points,
lifts, vents, travel, worst trip, cut-off rooms, unused tiles). The best value of each row is marked. *Download table
(CSV)* saves it for a spreadsheet (text that looks like a formula is quoted, so it never runs).

## Setup history (undo for hull, room list and settings)

The settings panel has *Setup history*: restore points of your hull, room list and every setting (not the search
time or the recommender's picks). A point is kept a moment after the setup stops changing, with a short note of what
changed ("+1 Shield Generator; Armor tiles 45 -> 50"). *Undo last change* goes back one point; *Restore* goes back to
any point. A restore keeps a new point too, so it can be undone the same way. *Keep this setup* marks the setup now
as a point that is kept longest. The last 25 points are kept in this browser (`shipOptimizerSetupHistory.v1`).

## Light theme and print

The *Theme* button at the end of the site menu switches every page between **Dark** (the default), **Light** and
**System** (follows your system's light or dark setting). The choice is kept in this browser
(`shipOptimizerTheme.v1`) and applies before the page paints. The colours are the variables in `css/theme.css`:
`:root` is dark, `:root[data-theme="light"]` light. Charts switch their text, lines and dots with the theme, and the PNG
downloads use the page colours of the shown theme. Ship pictures keep their dark "space" look in both themes.
Printing always uses the light colours.

## Run advisor, run summary, batch queue

Short runs leave gains on the table. Measured on the page's timed runs (8 top-100 hulls of 404-438 tiles, 2 or
more cores): after a 20 s run an extra clean-up still gained on 7 of 8 hulls (130 points on average), after 60 s on
4 of 8, after 180 s on 1 of 8. A full clean-up of a search result takes 20-85 CPU seconds.

**Run advisor** (Search tab, under the time limit): suggests a run length for your hull and core count: the
shortest of 30 s, 1, 2, 3, 5, 10 or 15 min after which at most about 3 in 10 runs still leave clean-up undone
(2 min on a top-size hull), and the length for nearly all. It also says how long a full clean-up takes on this
hull. A smaller hull needs less time (the time scales with (tiles / 415)^1.5); with one core it needs 1.5 times as
long (no core cleans up the best layout from round 2 on). The line turns gold when your time limit is shorter, with
a button to use the suggested length. These are rough guides from the numbers above, not a promise.

**Run summary** (a card above the layout when a run ends, also after Stop): best score, the gain over the start
(the first layout found, your layout for *Search from this layout*, or the best of earlier searches with
*Continue*), the time split into search and clean-up (the cores run side by side, so a round's clean-up counts its
longest core; the core that only cleans up is named apart), the three score terms that changed most since the start
(the same split as *Compare two layouts*), and the best layout against the top-100 layouts on the same hull (armor
on reactors and shields, armor on other combat rooms, armor belts, hull tiles used by rooms, lift columns; the
measures of the Top 100 page's *Your ship* tab, no score, as the top players use other room lists).

It says plainly whether the clean-up finished. The engine reports it with each core's last message
(`web_driver.final_cleanup`, `cleanup`: its time, `finished` when its passes ended because a pass gained (almost)
nothing rather than because time ran out, `proven` when a whole pass of every small edit found nothing on the
layout the run ends with). When it did not finish, **Polish now** runs *Find better edits* on the Best layout
(20 s) and **Clean up more (1 min)** runs *Clean up this layout* on it. Tick *Polish the best layout after short
runs* (Search tab, *After the run*) to run Polish now by itself when a run shorter than the suggested length ends
with the clean-up unfinished.

**Done notice**: while a run goes on the tab title shows its progress (`42% · Ship Layout Optimizer`); when it ends
while the tab is in the background the title says `Done · <score> · ...` until you come back. Tick *Tell me when a
long run ends* for a browser notification (the browser asks for permission then, and only then) when a run of 45 s
or more, or a whole batch queue, ends while the tab is in the background. The settings are kept in
`localStorage` `shipOptimizerRunKit.v1`.

**Batch queue** (Search tab): queue several runs to run one after another. Set up a hull (and room list), choose
the length of each run, the presets (each ticked one is a run; *As set now* is your settings as they are) and seeds
(`1, 2, 5-7`; every preset runs with every seed), then *Add to queue*; pick another hull and add it too. *Run queue*
runs them in order, each with its own settings and from scratch (*Continue from earlier searches* is off for
queued runs). Each run's best layout goes to Search history and stays in the queue list (*Open* shows it as a tab;
the Best and Alt tabs show the last run's layouts). Waiting runs move up and down; *Remove*, *Again* (queue a
finished one again), *Pause after this run*, *Cancel queue* (stops the run going on) and *Clear finished*. While
the queue runs, the settings on screen are the queued run's; when it ends, pauses or is cancelled your own settings
come back. Changing the hull or room list, or pressing Stop, pauses the queue. The queue (at most 24 runs) is kept
in `localStorage` `shipOptimizerQueue.v1`: after a reload a queue that was running waits for *Resume the queue*,
and the run that was going on starts again from its beginning (the search itself cannot survive a reload).
`node tools/test_runkit.js` checks the advisor numbers and the queue rules and storage;
`PYTHONHASHSEED=0 python3 tools/test_run_report.py` checks the engine's clean-up report.

## Projects, presets, help

**Projects** (settings tab *Projects*, key `5`): keep several setups in this browser. A project holds the hull, the
room list, every setting (weights, search details, checkboxes, the room recommender's choices), your own layout tabs
(Imported, Edited, Shared, History; at most four) and free-text notes.

* *Save as new project* stores the setup under the name you type (a name already taken gets `(2)`). Tick *Also keep
  the best search layout* to store the search's best layout too, as a tab named **Saved** (only when it belongs to
  this hull and room list). *Save changes to "..."* updates the project you opened last. `Ctrl+S` does the same.
* Each saved project shows its hull, room count, tabs, when it was saved and its size. *Open* makes it the page's
  setup (a running search stops first) and shows its first tab. *Rename*, *Duplicate* and *Delete* (with *Undo*).
  The note at the top says whether the open project changed since it was saved.
* *Export all to a file* writes every project to one JSON file; *Import from a file* adds the projects of such a
  file (or of a settings file from *Advanced > Save all settings to a file*) to your list.
* The readout under the list shows how much this page keeps in the browser (projects, search history, saved layouts
  ...) against the about 5 MB most browsers allow a site. Over 85% it turns red and says what to delete.

Imported files are not trusted. `Projects.parseImport` reads them strictly: at most 8 MB, 50 projects, 4 tabs and
1.5 MB per project, 200 rooms, a hull of at most 200 x 200 tiles; data nested more than 12 levels or with a text
longer than 4,000 characters is refused. Keys like `__proto__` are dropped, and so is every key the page does not
know. A bad number goes back to its default; a bad hull or room skips that project with a plain reason. Layout tabs
must pass the same check as the page's own stored tabs (`LayoutIO.layoutProblem`). Names and notes lose control
characters and are always shown as text. Projects are stored under `localStorage` `shipOptimizerProjects.v1`
(the open one: `shipOptimizerProjectOpen.v1`). `node tools/test_projects.js` checks the round trip and the strict reader.

**Presets** (*Advanced > Presets*): one click sets the scoring weights for a goal. Each preset starts from the
defaults and changes only the weights it names; the hull, rooms and armor tile count stay.

| Preset | What it does | Changes |
|---|---|---|
| Like the top 100 | The default: armor first, starts from top-100 layouts and scores with their habits | default weights; top-100 start, deck starts and learned patterns on |
| Max armor | Every combat room as close to its sweet spot as it gets; crew walk further | more armor reward, bigger shortfall and no-armor penalties, travel and cut-off cheaper |
| Short walks | Shorter trips and detours, one more lift allowed; costs some armor | travel, corner travel, worst trip and detours count more; up to 5 lifts |
| Every room connected | The original style: crew can walk between all combat rooms | the *Original* style weights |
| No wasted space | Fewer empty tiles and corridors, more bonus rooms | empty tile, corridor and empty run penalties up |
| Own rules only | Ignores the top 100: starts from scratch, only the page's own rules | default weights; top-100 start, deck starts and learned patterns off |

*Now:* names the preset the settings match (or says none does). *Reset settings to defaults* puts every weight,
armor rule, search detail and checkbox back, keeping the hull, rooms, armor tile count and recommender choices
(*Reset everything to defaults* above also resets those). *What differs from the defaults (N)* lists each setting
you changed with its default and your value, and a *Use default* button per row. The presets are not benchmarked:
they say what the weights favour, not how much a layout gains.

**Guided tour**: on the first visit a short tour (8 steps) points at the three steps, the result, presets and
projects. It does not block the page. Close it or finish it and it never opens by itself again
(`localStorage` `shipOptimizerTour.v1`); *Help: take the tour* under the page title opens it again. It does not open
by itself when the page opens a share link or a ship from the Top 100 page. Arrow keys move, `Esc` closes.

**Keyboard shortcuts** (`?`, or *Keyboard shortcuts* under the title): `1`-`5` settings tabs, `/` find your ship,
`s` start, `x` stop, `[` `]` previous / next layout tab, `o` next overlay, `z` zoom, `c` copy coordinates,
`e` find better edits, `i` import a layout, `Ctrl+S` save the project, `h` the tour. They do nothing while you type
in a box, and a shortcut for a button that is not shown says so.

**Phones.** Phones show no hover text, so a tap on the layout picture (a room, or an overlay cell) shows that room's
numbers in a small box; a tap elsewhere hides it. When the picture is drawn much smaller than its own size (a wide
hull on a phone), the labels on rooms and overlay cells grow to about 11 px on screen, as far as the room's box
allows (*Zoom in* shows the picture at full size with the normal labels). On the Top 100 page a tap on a Trends chart
shows the values of the nearest snapshot and keeps them until you tap elsewhere (drag sideways to move along the
line); a tap on a heat map, hull map or typical layout shows its hover text.

## Room recommender (rooms for a build)

*Settings > Rooms > Recommend rooms for a build*: pick a main weapon (lasers, missiles, hangars, cannons, boarding) and
optionally a second one (e.g. missiles + hangars = missile/hangar hybrid), or click one of the top-100 builds. The page:

* takes what the top-100 ships of that build run (rooms of each type per 100 hull tiles, the rooms they prefer for each
  type, armor per 100 tiles, lifts and vents; `recommend` in `data/top_analysis.json`). Builds flown by few top ships are
  blended with ships of the same main weapon and the whole top 100;
* scales it to your hull's size and keeps only rooms **your hull's ship level can build**, each at the best level it
  allows (the ship level comes from the hull you picked, or choose one). Rooms that unlock later are listed;
* checks power the way that build's top ships run it (made / needed at full power, e.g. about 51% for missile/hangar
  hybrids and 56% for missile builds; about half overall) and adds reactors when it is lower;
* makes it fit: rooms + armor + space for lifts and vents within the hull, leaving out the least important rooms first;
* skips event and premium rooms (starbux, rewards, one-level rooms) unless you tick *Include event and special rooms*.

*Use these rooms* replaces the room list and armor count (*Undo* puts yours back). The Top 100 page links here with
`index.html?build=missile%2Bhangar&ship=<id>`.

Ship levels (`level` in `data/ships.json`) and room tiers (`minShip`, `power`, `powerGen`, `capacity`, `price` in
`data/rooms.json`) come from the official game API with the data refresh. To refresh only the game data, run the
workflow from the Actions tab with *game_data_only* ticked.

## Rooms

All rooms live in one list (Settings > Rooms). Each room has a name, a type, width, height, quantity and
an optional armor sweet spot (e.g. `4-6`; empty = the default for its kind). The type decides how the
optimizer treats it:

| Kind | Types | Behaviour |
|---|---|---|
| Priority | Reactor, Shield generator, Other priority | gets the most armor |
| Combat | Laser, Anti-air, Missile, Hangar, Anti-missile (engines, ship thrusters), Anti-teleport (teleport interdictors, repulsors, security gates, traps), Boarding (teleports), Crew support (android studios, med bays, revivers), Cloak & radar, Shield support (batteries, capacitors, overchargers), Booster, Other utility, Other combat | armored, linked for crew travel; anti-air is also pulled to the middle of the other combat rooms; a booster earns points for every room it boosts that touches it (Gunnery Core: lasers and cannons, Missile Matrix: missile rooms, Flight Controller: hangars, Auxiliary Booster: any combat room; optimizer `ROOM_BOOSTS` / `W_BOOST`, section 15) |
| Non-combat | Bedroom, Command (command center, computer room, mainframe, bridge), Other non-combat | kept away from armor and lifts; crew may walk through them, but they need no crew path (see *Crew paths and power in the top 100*) |
| Resource | Resource | placed on `r` hull tiles (wholly or partly, see Resource space below) |

Type a game room's name (e.g. `Missile Launcher`) and pick it from the suggestions: its real size and
type are filled in from `data/rooms.json`. The game's room types map to the page's types in `TYPE_CAT` in
`js/gamerooms.js` (only shield *generators* count as priority; batteries and capacitors are utility).

Results show each room in its type's colour, labelled with the initials of its name, and the coordinates
table lists the type. The anti-air pull is `CENTER_GROUPS` / `W_CENTER` (section 9 of the optimizer config); its strength is
*Scoring weights > Anti-air placement* on the page. Types and colours are defined in `ROOM_CATEGORIES` in `js/app.js`.

## Learning from the top 100

On the 1st and 15th of every month the **Refresh game data and top-100 layouts** Action fetches the top 100 ladder ships from
PixyShip and runs `tools/analyze_top.py` (run it by hand from the Actions tab any time). The **Top 100
analysis** page shows the hulls they fly, their layouts, rooms per ship, armor and lifts, and what the
optimizer learned:

* **Start from top layouts** (*Search*): if top-100 players fly your hull, the search starts from their
  layouts, with your rooms put where they placed rooms of the same type and size. Open a hull from the
  Top 100 page to get one of these. If nobody in the top 100 flies your hull, layouts are **borrowed from
  top hulls with a similar shape** (at least 60% overlap after lining the hulls up; many top hulls are the
  same shape under different names), shifted onto your hull; rooms that do not fit go into free space.
* **Learned patterns** (*Search > Score with patterns learned from the top 100*): which room types top ships
  put side by side and on the hull edge (optimizer section 10, `TAG_ADJ` / `TAG_EDGE` / `W_PATTERN`), plus
  the `--top50` habits (edge use per kind, grouped non-combat rooms, lift spacing).
* **Deck-structured starts** (*Search*, on by default): every search also starts from a few layouts built like top
  ships - 2-high decks with a free row between them (where armor goes, touching rooms above and below), combat rooms
  on the middle decks, non-combat rooms outside, lifts reserved first. On 16 top-100 hulls this gave every combat
  room a connection and raised armor value from 146 to 169 from scratch; together with top-player layouts on the
  same hull it reaches 191 against the real ships' 182.
  Those starts had most combat rooms cut off (10 to 35 of about 42 on 8 benchmark hulls, scores -7000 to -23000),
  because rooms were packed from the left edge and the rest went anywhere, so a gap or a stray room broke the deck floor
  between the lift and the rooms beyond it. The search starts now come first from **belt decks**
  (`web_driver.belt_deck_state`): the hull's rows are cut into 2-high decks with about as many single armor rows
  ("belts") between the middle decks as the armor count fills (top ships: one row between two decks 47% of the time,
  none 46%; 71% of their armor in such belts); lift columns go where one straight lift reaches the most decks; every
  room is put beside the walkway (a lift or the floor of a room already on that deck), tall rooms first, combat rooms
  where a belt runs above and below them, non-combat rooms where none does. Rooms go beside the walkway wherever
  there is room for them, so these starts rarely have a room cut off (none in the samples checked); a structure the rooms do not all fit is dropped (the old starts fill up the four). The search also has
  a **deck move** (`apply_op` move 11, "deck"): slide a deck, or the stretch of it between two lifts, one row up or down
  (`shift_band`), opening or closing a belt, sometimes taking the lifts along. Timed benchmark (16 ships x 40 s,
  seeds 1-3, 48 runs per config; the limit counted in CPU seconds of each process, `time.time` replaced by
  `time.process_time`, because another job shared the machine): `top` mean score -811 -> -626 (better on 25, worse on
  23), mean armor value 177.5 -> 186.3 (median 177 -> 192), cut-off pairs 190 -> 41; `top+templates` -545 -> -525
  (better on 22, worse on 26; +299, -37 and -203 by seed), armor 183.3 -> 189.2, cut-off pairs 115 -> 38 (one ship
  in one run each way). Without the deck move (belt decks only, seed 1) the gain was +57 / +177 instead of +221 / +299.
  Fixed-work benchmark (8 ships, 6 restarts, seeds 1-3): mean score -230 -> +37 (better on 15 of 24), armor value
  190.2 -> 197.1, no combat room cut off either way. Together with the search speed-ups and the longer clean-up
  (below), on an idle machine (16 ships x 40 s, seed 1, against main with its own `web_driver`): `top` -824 -> -380
  (better on 11, worse on 5), armor 166.7 -> 187.3; `top+templates` -621 -> -235 (better on 11, worse on 4),
  armor 177.5 -> 192.1; no combat room cut off either way.
* **Top-player style** (*Scoring weights > Style*, the default): armor-first weights. `tools/benchmark_top.py`
  gives the optimizer the same hull, rooms and armor count as real top-100 ships and compares its best layout
  with theirs; the original weights value crew reaching every room so much that layouts end up with about
  25% less armor value than top ships. The top-player style closes most of that gap (results on the Top 100
  page, re-measured every two weeks; armor 5, connectivity 20). Command line: `--style top` or `STYLE = "top"` (optimizer section 12).
  **Armor beside non-combat rooms** (`ARMOR_BESIDE_NONCOMBAT`, part of `TOP_STYLE`): armor may also sit on tiles that
  touch a non-combat room, as long as it touches a combat room (only combat rooms count for armor value), and such
  armor no longer costs the non-combat-room penalty `W_ISO` (a lift beside a bedroom still does). In the game armor
  protects every room it touches, so a belt between a weapon deck and a bedroom deck protects the weapons as well as
  any other belt; 15% of top players' armor touches a non-combat room too. Before, armor was kept off every such tile,
  so the engine moved it to the hull edge, and the players' own layouts paid about 150 points of `W_ISO` per ship
  under the engine's score. Timed benchmark (16 ships x 40 s, seeds 1-4, 64 runs, time limit in CPU seconds, base and
  new side by side for seeds 3-4), each layout scored by the model it was searched with: mean score -448 -> -182
  (better on 45 of 64; +60 without the dropped `W_ISO`), armor value 185.4 -> 187.3, cut-off pairs 161 -> 81 (3 runs
  -> 1, the same 81 on both), travel 27.7 -> 27.7, detour 14.2 -> 12.5, combat rooms with no armor at all 0.97 ->
  1.14 per run. Toward the players (means; players in brackets): armor in belts 53% -> 56% (75%), on the hull edge
  27% -> 26% (15%), touching 2+ rooms 73% -> 76% (86%), elsewhere 13% -> 12% (4%); deck on deck 56% -> 55% (45%),
  one row between decks 37% -> 38% (51%); lift length 73% -> 69% of the hull height (52%), floors per lift 6.3 ->
  5.9 (3.3). Re-scored with the old score the new layouts lose 345 points on average (worse on 41 of 64), almost all
  from the old armor rule itself: it cannot put armor beside a non-combat room, so it moves those tiles elsewhere,
  which leaves rooms without armor (-133) and blocks tiles crew walked through (-152 in cut-off pairs); with the old
  weights and the new armor rule the new layouts gain 267 (better on 40 of 64). The page's top-player style
  (`STYLES.top` in `js/app.js`) sends `ARMOR_BESIDE_NONCOMBAT: 1`; original-style and custom weights keep 0 through a
  one-time settings step, and *Scoring weights > Space and zoning* has a switch for it.
* **Walking** (*Armor, lifts and vents*): game-like walking, on by default. Crew walk through every room
  (optimizer `WALK_NONCOMBAT`), and Service Vents follow the game (optimizer `VENT_GAME_LINKS`, section 13, from the
  Pixel Starships wiki): vents move crew sideways only, connect to a room only where they touch its bottom row, and
  may sit side by side as a passage (a passage beside a lift connects to it). Vents that do not help are removed after
  each search. With these rules the #1 ship of that time was fully connected through its 9 vents.
* **Crew paths and power in the top 100** (what the game data says). Real top layouts copied into the optimizer
  used to come out broken: the #1 ship scored -3117 with 82 cut-off combat room pairs and power 102 / 50 (204%). We
  checked every top-100 layout against the game's own data (the official room list, `RoomService/ListRoomDesigns2`,
  and research list) and the wiki's movement rule (crew enter or leave a room only through its bottom tile on that
  side, which must touch a lift, a vent or another room). The layout data looks complete: 57 of the 99 hulls have no
  free tile at all (every tile is a room, armor, lift or vent) and most others 1-5, so no lift can be missing.
  What changed, each for a game reason:
  * *One-tile lifts are legal.* The game allows them (the wiki: a lift on its own works as a horizontal corridor; it
    links the rooms on its left and right, like a vent); 8 top ships have one, and the page refused to score them ("a lift needs at least 2").
  * *Game-like vents may touch in any direction.* Nothing in the game forbids a vent above another; 15 top ships stack
    them. Each vent still links only sideways on its own row. The reader used to drop 37 real vents.
  * *Command rooms are non-combat* (Command Center, Computer Room, Mainframe, Bridge). In the game they draw no power
    and crew add nothing there (no crew skill bonus), like bedrooms. Top ships treat them so: median 0 armor tiles, and
    80% of them where crew cannot walk (often on the bedroom deck). They no longer count as cut-off combat rooms.
  * *Power above 100% is normal.* Reactors are the only power source in the game data (no hull, research or crew
    power), and every top-100 ship's rooms draw more at full power than its reactors make: 142-234% (all make 50).
    The game shares reactor power between the systems. The page now marks power only beyond the highest top ship's
    share (`recommend.power_range` in `data/top_analysis.json`).
  Measured on the 99 layouts with the optimizer's walking model (before -> after): ships with a cut-off combat room
  80 -> 53, cut-off pairs 24558 -> 20928, cut-off rooms 925 -> 830, layouts the page refused 8 -> 0, vents dropped
  37 -> 0, ships over the power mark 99 -> 0. The #1 ship now scores about +300 with no cut-off room (the site's defaults; the search keeps the one-tile lifts such
  layouts have, it never makes new ones).
  What is left is real: 20 ships have 16 or more combat rooms no crew can walk to, and 8 ships have no lift at all
  (crew cannot change decks). Those 8 hulls have at most 2 free tiles, so no lift system is missing from the data.
  These players most likely place their crew in the rooms before a battle, and cut-off rooms also keep boarders out.
  We did not change the walking rules for them, and the optimizer still connects every combat room by default.
  Engine check against the old code and data (`tools/benchmark_top.py`, top style, engine on the same hull and rooms as
  the real ship): fixed work (`--ships 4 --restarts 6 --seed 1,2,3`, 12 runs) armor value 192.4 -> 196.2 (better on
  7 runs, worse on 2; real ships 177.3), armor on priority rooms 4.09 -> 4.23 (real 2.78), lifts 1.5 -> 1.9 (real
  2.5); time mode (`--ships 8 --seconds 40 --seed 1,2`, 16 runs) armor 184.3 -> 192.1 (better on 10, worse on 4; real
  179.0), priority armor 3.87 -> 4.09, travel 26.5 -> 25.6. Scores are not comparable across the change (command rooms
  no longer count as combat rooms). Every engine layout is connected under the settings it was searched with; the
  benchmark's judge (original weights, armor kept off non-combat rooms) places armor differently and cuts one run in
  each mode (the old code had one in fixed work).
* **Final clean-up** (always on): at the end of each search round the best layouts get a clean-up pass:
  whole decks and columns of rooms are slid by one tile where that scores better (for example moving an armor belt
  from the hull edge to between two decks, where each tile protects two rooms; lifts are stretched with the deck),
  cut-off combat rooms are reconnected, and vents that do not help are removed. A vent passage only counts if it
  serves a combat room or a lift: a bedroom-to-bedroom vent is always removed.
* **Close up empty space** (end of the final clean-up, `compact_polish`): rooms slide until they touch something,
  rooms, decks or the stretch between two lifts fall toward a side, short floor gaps close and a lift may reach one
  more deck. Only moves that raise the score and cut off no room are kept, and the result is kept only if it beats
  the layout before this step. Most unused tiles left after it are 1-tile strips in the armor rows between decks,
  which no room fits.
* **Every small hand edit** (end of the final clean-up, `tweak_polish`): for every room, in random order, the
  optimizer tries each small edit a player would make by hand and keeps the best one that raises the score without
  cutting off a combat room: move the room to any free spot on the hull (the nearest 20 and 20 random far ones),
  nudge it 1-3 tiles and shove what is in the way, swap it with a room of another size (floor rows lined up), or
  swap it with a room of the same size but another type (`TWEAK_SAME_SWAP`);
  move a lift 1-2 columns, make it longer or shorter at either end, remove or add one; stretch a lift 1-4 tiles or
  move it a column through rooms, shoving them aside; open a new lift column through full decks, split a tall lift
  in two or merge two (see *Lift columns and vent gaps in a full hull* below); remove, move or add a vent, or set two
  side-by-side rooms one tile apart with a vent between them.
  This repeats until a whole pass finds nothing.
  On 4 benchmark layouts the old engine had already cleaned up, this still found +19 to +308 points (about 20-30 s
  each). It always gets at least 60% of the clean-up time (`TOUCH_TAIL_SHARE`, was 40%).
  *What short runs left undone*: on the final layouts of 40 s timed runs, single swaps still found +100 to +960
  points (different sizes) and +8 to +265 (same size), because the swaps only ran after the cheap edits (moves,
  nudges, lifts, vents) had found nothing, which a short clean-up never reached. Now every edit kind is tried from
  the first pass (`TWEAK_CHEAP_FIRST` off). Measured on the clean-up alone (32 saved search results of 8 ships,
  8 s clean-up on a virtual clock that counts scorings, so the result does not depend on machine load): mean
  -924 -> -870 with both changes, -846 with the 60% share (better on 23, worse on 8); trying the first improving
  edit instead of the best one (-884), or the cheap edits first with that (-952), or no same-size swap pass at the
  start of the clean-up (-920) were worse. Fixed-work benchmark (8 ships, 6 restarts, seeds 1-3; the clean-up runs
  until no pass gains, so only the order of the edits changes there): mean -267 -> -247, better on 11, worse on 13
  of 24 runs, armor 189.7 -> 190.2, no cut-off rooms either way, 7% less run time.
  On converged layouts (timed results cleaned up until no pass gains: +150 to +1450 points in 80-140 s more)
  further edit kinds found nothing (0 of 4 layouts): a room moved 4-10 tiles onto taken space with the others
  shoved aside, 3-way rotations of same-size rooms, swaps of different-size rooms lined up at the top or centred
  (one +6). What short runs miss is clean-up time, not a kind of edit.
* **Lift columns and vent gaps in a full hull** (search moves 12-14 `lift_open`, `lift_split`, `vent_gap`; clean-up
  edits in `lift_tweaks` / `vent_tweaks`): the search could remove a lift but not add one back once every deck was
  full, because a new lift needs a free column through every deck it serves. `open_column` makes one the way a
  player does: the rooms the column runs through are shoved aside, each to the side its larger part is on, and the
  rooms beyond them on their rows move along as far as they are in the way (`_push_chain`, into the deck's spare
  tiles); when one side has no spare tiles everything goes the other way. `lift_open` opens a column over 2-4 floor
  rows (or moves a lift there at the lift limit), `lift_split` cuts a tall lift at a floor row in its middle and
  opens the other half a few columns to the side (the two meet on that deck), or merges two lifts into one column.
  `open_vent_gap` (`vent_gap`) sets two side-by-side rooms one tile apart with a vent on their floor row, as top
  players do (27% of their vents link two rooms on their floor row): the floor stays walkable and the tiles above the
  vent take armor that touches both rooms. The clean-up tries every such edit: every column and span of 1-3 decks,
  every split and merge (`lift_open_cands`, ~0.1 s, most fail at once for lack of spare tiles: about 1% of
  column/span pairs open on the engine's layouts) and every room and side for a vent gap.
  `tools/test_engine_moves.py` checks that all of them keep layouts legal.
  Measured: on 32 layouts the old clean-up had already finished (no lift or vent edit left to gain), the new edits
  still gain on 7 (+3 to +39 points). Timed benchmark (16 ships x 40 s, seeds 1-4, 64 runs per config, the limit in
  CPU seconds of each process): `top` mean score -95 -> -172 (better on 28, worse on 36; by seed -8, -59, +56,
  -296), `top+templates` -172 -> -80 (better on 28, worse on 33; +180, -221, +67, +342); armor value 185.1 -> 187.6
  and 186.0 -> 187.4; runs with a combat room cut off 3 -> 2 and 4 -> 2. Single runs move by hundreds of points
  either way, so the score change is within the noise. Clean-up alone (the 64 final layouts of the old engine,
  8 CPU seconds more clean-up with each engine): +0.8 on average (better on 20, worse on 12). Toward the players
  (means, `top`; players in brackets): vents 1.1 -> 1.6 (4.6; median 0 -> 1), armor in belts 55% -> 57% (75%),
  armor touching 2+ rooms 76% -> 77% (86%), lift columns 1.41 -> 1.48 (2.1).
  Fixed-work benchmark (8 ships, 6 restarts, seeds 1-3): mean 337.0 -> 335.9 (better on 12, worse on 12), armor value
  192.8 -> 193.6, vents 1.7 -> 2.2, cut-off pairs 304 -> 45 (one run each).
  *Why the engine still runs one tall lift*: it is the score, not the search any more. On the 30 converged layouts
  where a new column can be opened, the best one scores 181 points worse on average (better on 3): it does not
  shorten crew trips (the average combat-room trip gets 0.1 tiles longer, the average detour 1 tile: walking a deck
  costs 1 per tile, a lift step 3, one central lift already serves every deck, and the shoved rooms break floors),
  while the shoved rooms cost armor (-65: rooms out of their armor range or left without armor, less armor value,
  armor touching no combat room), lift placement (-54: the new lift's ends seldom have a combat floor beside them),
  detours (-22), spare tiles split into short runs (-22) and the lift itself (-18). What top players get from a
  second lift (a way round when one is blocked, crew starting near both ends) is not in the walking model.
* **Repeat the clean-up** (`search.touch_passes`, default 3): the whole clean-up runs again on each cleaned candidate
  (the best first, then the two runners-up, which can overtake it) until a pass gains almost nothing (at most 3 more
  passes each, within the clean-up time). Repeating it on the runners-up too raised the benchmark mean from -207 to
  -139 (better on 9 of 24 runs, worse on none) for 2.3x the benchmark time. On the page the clean-up time stays the
  same, so these passes take time that kick and repolish used to get (not measured on the page). Each pass's edits open up new swaps,
  slides and shoves for the next. On the benchmark (8 ships x 3 seeds, fixed work) this raised the mean score from
  -475 to -207, better on all 24 runs, armor value 189.3 -> 193.2, and left no combat room cut off (38 pairs before),
  for about 40% more run time. The reconnect step also no longer accepts a layout that scores worse (its walk check
  ignores armor; one ship went -611 -> -2768); such a reconnect is polished as a second candidate and kept only if it
  then wins.
* **Clean-up core** (page, from the second round on, with 2 or more cores; `search.polish_only`): one core does no
  search and spends the whole round cleaning up the best layout found so far by all cores (every clean-up pass until
  none gains, then kick and repolish). The other cores' clean-up gets only 20% of a round, which on a big hull is not
  enough to finish one pass. Once that core has nothing left to gain on the best layout, it searches like the others
  until a better layout turns up. Simulated page runs (4 cores, 6 rounds of 45 s, 4 ships, twice): about +79 points
  per ship on average, better in 5 of 8 runs, up to +266 on the hardest hull.
* **Kick and repolish** (`deep_polish`; on the page, and in the benchmark only with `search.deep_seconds`): a layout
  for which a whole pass of the step above found nothing left to improve is remembered by the worker, so the next round
  does not check it again (far free spots and new lift spots are sampled, so this is a strong local optimum, not a proof). The clean-up time that frees up goes to
  Iterated Local Search on the best layout: a few random legal moves, a short hill climb and the small-edit pass,
  kept when it beats the best. This finds improvements that need two or three edits at once. The clean-up takes
  20% of each round (at least 4 s, at most 30 s; it was 12%, at most 20 s), and the search stops 15% of the round
  early to give the clean-up that time too (`CLEANUP_EXTRA` in `web_driver.py`; the round is as long as before).
  Timed benchmark below: 15% gave +165 to +501 points per config over the old engine, 0% +136 to +257 (seed 2),
  30% only +166 to +342 and one ship cut off.
* **Clean-up gains shown at once** (`final_cleanup(..., on_best)` in `web_driver.py`): each time the final clean-up
  improves the best layout, the worker sends it to the page right away. The **Best** tab shows the cleaned-up layout
  during the clean-up, not only when the round ends, and a search stopped during the clean-up keeps it. Scores are
  unchanged (`tools/test_cleanup_report.py` checks this and that the page, the editor and the engine score the
  shown layout the same).
* **Hand-tweak gap** (measured, nothing else changed): on page-length runs, how much does the clean-up, run to the
  end on the final Best layout, still gain? That is what a player can still find by hand. Simulated page runs
  (as `js/app.js`: rounds of 45 s, the round's best layouts seed the next; 1 core, the benchmark's 8 top-100
  hulls with their rooms and the site's default settings, CPU seconds so machine load does not matter):

  | Time limit | Mean score | Gap: mean | Gap: median | Ships with a gap | Clean-up to the end takes |
  |---|---|---|---|---|---|
  | 20 s (run takes 26 s) | -249 | 130 | 32 | 7 of 8 | 37 s |
  | 60 s (65 s) | 40 | 111 | 1 | 4 of 8 | 25 s |
  | 180 s (185 s) | 177 | 24 | 0 | 1 of 8 | 18 s |

  So the gap is real on short runs, and small once a run has three or four rounds. Giving the clean-up more of the
  time closes the gap but loses more search than it gains. Tried and dropped (same runs, compared ship by ship with
  the table above): cleaning up the best layout as soon as 2 restarts in a row find nothing better gave gaps of 36
  (60 s) and 2 (180 s) but mean scores -80 (20 s), +38 (60 s), -53 (180 s), worse on 11 of 17 runs; also stopping
  the search early enough for a full clean-up (time measured on the hull) gave gap 0 at 60 s but scores -236 (20 s)
  and -64 (60 s). A short last round that only cleans up instead of searching (1 core, same first round for both):
  +2 points per ship on average, better on 1 of 8, worse on 4. One run of one ship varies by hundreds of points
  between repeats, so small differences are noise. On a 20 s run the clean-up cannot finish anyway: on these hulls
  it needs 20-85 s.
* **Armor placement** (checked, kept as it is): armor goes where it gains the most, one tile at a time (greedy). On
  48 finished layouts (the runs above, before and after the full clean-up) no exchange of one armor tile for another
  free tile raises the armor value: the free tiles beside combat rooms are nearly all used (at most 3 spare, and on
  some hulls fewer than the armor count), so a better armor search has nothing to gain and was not added.
* **Search speed** (same results, faster): the score of a layout (`finalize`, most of the run time) counts lift
  traffic on the shortest-path tree instead of walking every combat-room pair's path, and its Dijkstra keeps
  plain numbers in the heap (same order, same paths); shoving rooms aside (`legalize`) builds no temporary lists;
  a starting layout packed from scratch (`init_state_packed`) only looks for the 4 free spots it picks from (resource
  rooms still check every spot), in a cached list of the spots each room size fits (3-4x faster: it took up to 8 s of a 40 s run on hull #2).
  Counted in machine instructions (valgrind) for one fixed restart (300 steps, from scratch): ship #2 40.1 -> 20.2
  billion, #6 21.3 -> 15.4, #8 16.0 -> 8.7, #14 19.4 -> 15.1 (1.3-2x), same score; `finalize` alone 2-10% fewer. Checked identical on 1800 recorded search layouts and on 2
  ships of the fixed-work benchmark.
* **The last restart of a timed run** (`web_driver.run`): a restart that would not finish before the time limit is
  shortened to the time left (to a short refinement of the best layout when little is left), and the best layout
  of a restart stopped by the time limit is kept. Before, the time limit cut the last restart off and threw it
  away: on a 40 s run with 3-8 restarts that is up to a quarter of the search (hull #2 under load: 0 finished
  restarts before, 2 now).
  Timed benchmark (16 ships x 40 s, top / top+templates, old and new engine at the same time on a busy machine):
  speed-ups and last restart only, seed 1: mean score +274 / +109 (better on 14 and 9 of 16 runs); with the
  clean-up changes above: seed 1 -1648 -> -1147 / -1399 -> -1074 (+501 / +325, better on 14 and 12 of 16),
  seed 2 -920 -> -755 / -694 -> -362 (+165 / +332, better on 14 and 14 of 16); mean armor +4.4 / +4.1 and
  +5.3 / +3.9; cut-off pairs unchanged (0, 114, 79, 0).
* **Connect every combat room** (*Armor, lifts and vents*, on by default; optimizer `CONNECT_ALL`, section 14): after
  each search the optimizer adds the vent or lift, or makes the small move of a cut-off room, that reconnects the
  most cut-off combat rooms; when none helps, it closes a short gap in a floor row by sliding rooms sideways, and
  when that does not help either and at most 3 rooms are cut off, it tries every hand edit on those rooms (move to
  a free spot, nudge and shove, swap with a room of another size or with any room of the same size) and keeps the
  best-scoring of the first 40 edits that reconnect the most. This repeats until all are reachable (if the hull, vent count and lift
  count allow it). A cut-off room in a dead-end corner (no space for a lift or vent there) usually just trades places
  with a non-combat room on a connected deck: on one benchmark ship this took the score from -1557 to -214.
  In the final clean-up the reconnect now runs *first* when the layout has cut-off rooms, so the swaps and slides
  polish the reconnected layout; with the page's short clean-up budget they used to take all the time before the
  reconnect ran. When the best layout still has cut-off rooms, the best connected
  layout of the population is cleaned up second, and the best one's first clean-up gets only half of the time, so the
  connected one always gets its turn (before, the first clean-up used the whole budget on the page). Timed benchmark
  (16 ships x 40 s, like a page round; seeds 1 and 2): cut-off pairs 38 -> 0, 39 -> 0, 290 -> 79 and 194 -> 0 (top,
  top+templates); mean score +34, +164, +415, +410; mean armor about the same (-1.5 to +2.0); same run time. The two
  ships still cut off keep a cut-off layout because it scores higher than every connected one found. Fixed-work benchmark
  (ships 2, 6, 14, 6 restarts, seeds 1-3): unchanged on the 3 seed-2 runs, mean score 188 -> 218 over the 9 runs
  (better on 3, worse on 3), armor 208.7 -> 207.7, no cut-off rooms either way.

## More on the Top 100 page

* **Compare your ship** (tab): paste your layout (the optimizer's *Copy coordinates* text, or the JSON of *Download
  layout*) and see where it differs from the top 100, or start from any top-100 layout (also *Compare with the top
  100* under the layout gallery). The hull is guessed from where the rooms sit (the hull the layout fits and fills
  most; type another name to change it). Every per-layout measure of the page (decks, rows between decks, armor
  belts / hull edge / columns, armor per room, lifts, vents, hull edge per room kind, neighbours, gates, hull use) is
  taken on your layout by `js/shipmeasures.js` and compared with every top ship (median, middle half, where yours
  stands) and with the top players on the same hull; the measures furthest outside the top ships' middle half come
  first, some with a line on what top ships do instead. Crew-path measures (rooms off the path, trips, detours) need
  the optimizer's walking model, so they are only shown for top-100 layouts; import your layout in the optimizer for
  those. The top ships' numbers are `data/top_ships.json` (`analyze_top.py` `ship_measures`, the same
  `layout_measures` as Engine vs top 100); `node tools/test_shipmeasures.js` checks that the JavaScript gives the
  Python numbers on all 99 top layouts (4356 values, none different).
* **Room guide** (tab, `data/top_rooms.json`, `analyze_top.py` `room_guide`): a searchable list of the 18 room types
  and 101 room designs in the top 100 (the number beside each = ships that run it). Each card: ships with it, how many
  per ship (median and middle half), the size most used, the lowest ship level seen with it, armor tiles and hull edge
  on its outline (against the average room), the share beside a lift and off the crew path, the median rank of its
  ships; a heat map of where it sits (every hull stretched to the same 12 x 6 box, plus the left / middle / right and
  top / middle / bottom thirds); what it touches; which builds run it (share of each build's ships); the designs of a
  type; and the three best-ranked layouts with it, its rooms outlined and the rest dimmed.
* **Hull guide** (tab, `data/top_hulls.json`, `analyze_top.py` `hull_guide`): per hull flown in the top 100
  (27 now), players, best and median rank, trophies, ship levels and builds; the **typical layout**: all its players'
  layouts on top of each other, each tile coloured by what most of them put there (stronger = more agree; hover for
  the counts) or by one room type's share of players; median layout measures against the whole top 100 (clear
  differences highlighted: on Fleetbreaker's Wrath Extended, 23 players, 6.5 decks per column against 4 and 11 combat
  rooms off the crew path against 3); rooms per ship by type against the top 100; the **placement consensus** (tiles
  where more than half of the hull's players put the same room type, armor, lift or vent; on Fleetbreaker's Wrath
  Extended 146 of 428 tiles); and **every layout on the hull** side by side, best-ranked first, each with its
  agreement with the consensus and *Copy to optimizer* (on a phone the row swipes sideways). The consensus comes
  from `data/top_loadouts.json`.
  `python3 tools/analyze_top.py --guides` rewrites only these two files from the saved data (a second).
* **Trends** (tab, `data/top_history.json`, `tools/history_top.py`): the Action commits every refresh, so the git
  history of `data/top_layouts.json` holds the earlier top 100s. `history_top.py` reads each version
  (`git show <rev>:data/top_layouts.json`) and the working-tree file, keeps one per day (the day's last; the first
  day had several test fetches), measures it like the other tabs (rooms per type, builds, main weapon, hulls, room
  designs, the per-layout measures of *Compare your ship* without the crew path, trophies) and keeps the players.
  Snapshots already in the file are kept even if git no longer has them, so the history only grows; the Action runs
  it after every refresh (with the full git history, `fetch-depth: 0`). The tab shows: line charts (rooms per ship by
  type, ships per build and per main weapon, players per hull, any layout measure: average and median, trophies)
  with a crosshair tooltip, arrow-key reading and a table view; the biggest risers and fallers between any two
  snapshots (room types, room designs, builds, hulls, and the layout measures that moved most in units of their
  spread between ships); new players per refresh, who entered and left, and the biggest rank moves. With 4
  snapshots (9 Nov - 16 Dec 2026): 24 new players per refresh on average (10, 37, 25), 56 players in all four;
  Laser builds 23 -> 26 ships, Missile/Hangar hybrids 14 -> 9; lasers 2.91 -> 3.19 rooms per ship, anti-air
  3.10 -> 2.88; Fleetbreaker's Wrath Extended 27 -> 23 players, Eclipse Titan Extended 11 -> 6, Thunderbird 2
  Extended 2 -> 5; service vents 3.3 -> 3.8 per ship, lift columns 2.19 -> 2.05; the 2 Dec snapshot's trophies
  (5120-5357) are a season reset.
* **Layout types** (tab, `data/top_types.json`, `tools/layout_types_top.py`): the top layouts sorted into a few
  groups by 13 layout measures: lift columns, armor per 100 hull tiles, armor in belts and on the hull edge, service
  vents, rooms on shared floor rows, combat rooms on the hull edge, and where combat rooms, reactors and shields and
  non-combat rooms sit (the centre of their tiles on the hull's box, 0 = left / top, 1 = right / bottom) and how
  spread out the combat rooms are. Each measure is scaled by its spread over the top 100; k-means (30 starts, fixed
  seeds) tries 3 to 6 groups and keeps the split with the best silhouette whose groups all have 6 ships or more.
  Each group is named after its two measures furthest from the top-100 average. A card per group: the measures that
  set it apart (its value against the top 100), the picture of its most typical member (the one closest to the
  group's centre; pick any member to see it), where its reactors and shields, combat rooms, non-combat rooms and
  armor sit (share of each part of the hull, all members together) and the full member list. Then the ranks of
  every group's members on one strip, a table of best / median rank, top 10 / top 25 and trophies, and every
  measure per group. Now: 5 groups (31, 31, 19, 12 and 6 ships), e.g. *Combat rooms on the hull edge and armor belts
  between decks* (median rank 32) and *Many service vents and reactors and shields to the left* (18 vents against
  3.8). The silhouette is low (0.15): top layouts are variations on one theme more than separate styles. The groups'
  median ranks lie up to 30 ranks apart, but random groups of the same sizes do that 41% of the time, so the layout
  type says little about rank.
* **Room pairs** (tab, `data/top_types.json` `neighbours`): which room types touch which, against chance. Chance is
  the same ships with each ship's rooms shuffled among its rooms of the same size, 200 times (so hull shapes and room
  sizes stay real; the Room placement tab's older table uses a simpler model). Cells show observed / chance, coloured
  by how far apart; faded cells are within what the shuffles often give (they reach the count in 5% of shuffles or
  more). Hover or tab to a cell for the counts (pairs, ships with the pair, chance and its spread, how often the
  shuffles reached it, the example); click or Enter draws the example ship (the one with most such pairs) with the
  rooms of those pairs outlined. Lists of the clearest pairs together and apart follow. Of 161 type pairs seen
  often enough, 40 are clearly together and 66 clearly apart: boosters next to lasers (133 pairs, chance 22) and
  missiles, bedrooms next to bedrooms (934 against 280), resource rooms together; boosters away from reactors (3
  against 42) and engines (0 against 24), lasers away from resource rooms (14 against 104).
* **Player changes** (tab, `data/top_changes.json`): for every player in two refreshes in a row (matched by name),
  what changed in the layout. Rooms are compared by design, size and position: the same design elsewhere is
  *moved*, another design on the same spot is *replaced*, the rest *added* or *removed*; then armor (more / less /
  moved), lift columns and service vents, or a new hull. Each change is *small* (1-3 things), a *rework* or a
  *rebuild* (a third of the rooms or more). Per refresh: players in both, changed, kept, new; the median rank move
  of players who changed their layout and of those who kept it; a table of every player (rank before and after,
  move, kind, what changed). Click a player for the full list and, for the latest refresh, the layout before and
  after with the changed rooms outlined (the earlier layout is rebuilt from the current one and the stored change,
  `js/layouttypes.js` `undoDiff`). *Most copied changes*: the changes two or more players made over all refreshes,
  with how many went up or down and the median rank move, filtered by kind (rooms added / removed / replaced, moved,
  armor / lifts / vents, hull). Now (4 refreshes, 9 Nov - 16 Dec 2026): 185 of 227 player-refreshes changed
  something; most added were Gyms (9 players), Bio Recycling (8); most removed Anti Craft Lasers and Lunar
  Colleges (8 each); 7 replaced a Command Center with Mineral Storage (6 of them rose). Rank moves also depend on
  every other player, so they are hints, not effects.
* **Closest ship** (tab, `data/top_types.json` `ships`): paste a layout (the same *Copy coordinates* or *Download
  layout* text as *Compare your ship*, read by `js/layoutio.js`; the hull is guessed the same way) or start from a
  top layout, and get the five top-100 layouts most like it. Likeness is the average of three 0-100% parts: *shape*
  (the 13 Layout types measures, scaled by their spread), *room mix* (share of each room type) and *placement*
  (what fills each of 8 x 5 parts of the hull box: reactors and shields, combat, non-combat, resource rooms, armor).
  Two top ships picked at random are about 50% alike; a top ship's closest other is 71% (median). *Only ships on my
  hull* narrows the list. Pick a match to see the two layouts side by side and the main differences in words
  (room counts, measures one spread or more apart, the part of the hull where a kind of room covers most more or
  less). The page also says which layout type yours is in. `js/layouttypes.js` measures the pasted layout;
  `node tools/test_layout_types.js` checks it gives the Python numbers on all 99 top layouts.
* **Loadouts** (tab, `data/top_loadouts.json`, `tools/loadouts_top.py`): rooms per ship by room type and group
  (weapons, defense, power, crew rooms, command and boosters, other non-combat, storage) plus armor, lift columns and
  vents, per rank bracket (1-10, 11-25, 26-50, 51-100) and per hull size class (the top hulls in three groups by
  usable tiles, about a third of the ships each: 404-413, 414-423, 424-438 tiles now). *Show* switches between rooms
  per ship, the share of ships with the room, room tiles per ship and the average room level. A stacked bar shows
  each group's room mix; a table crosses hull size with rank for one group; *Every ship's loadout* lists all ships.
  **Which rooms go up or down with rank**: for 87 room types, groups, room designs (run by 10+ ships), armor, lifts and
  vents, Spearman's rank correlation between rank and count, a permutation test (5000 shuffles of the ranks: how
  often chance gives a link as strong) and Benjamini-Hochberg q-values over all tests together. *Clear* = q below
  0.1, *Maybe* = p below 0.05 only. On the current data nothing is clear: the strongest hints are more Cloak
  Generators and fewer Gyms among better ranks (p 0.002, q 0.10), which the page says could be chance among 87 tests.
  Room levels: `data/top_layouts.json` keeps no room levels, so the level view is off. `loadouts_top.py --raw
  build/top/layouts.json` reads them from PixyShip's room names ("Lv 10") or short names ("LAS:10") when it gives
  them; a later run without `--raw` keeps them while the top-100 data is the same. The Action runs it after the
  other tools (about 12 s). `PYTHONHASHSEED=0 python3 tools/test_loadouts.py` checks it.
* **Copy to optimizer** (under the layout gallery, in the hull gallery, the Room and Hull guide's example layouts and
  Closest ship): opens `index.html` with a share link (`#layout=`, `js/share.js`) that holds the layout's hull, its
  room list (one row per room design and size) and the room, lift and vent positions; the optimizer scores it and
  places the armor. Extended hulls keep their resource tiles, except where the player put another room, a lift or a
  vent. The optimizer's *Undo* brings your own hull and room list back. Until the link is made (a moment), and if a
  layout is too big for a link, it opens the hull only (`?ship=`).
* **Room list planner** (tab, `data/top_planner.json`, `tools/insights_top.py`): pick a hull and, if you like, a rank
  bracket (1-10, 11-25, 26-50, 51-100). The table lists every room design its players run: size, how many players run
  it, and how many copies each runs ("1: 12 · none: 11" = 12 players run one, 11 run none). The **typical list** takes,
  for each room type, the median number of rooms over these players and gives them one by one to the design most of
  them run. Then it is fitted to the hull: it may not use more room tiles than any of these players does, nor more
  than the hull has once the median armor, lift tiles and vents are on it (copies few players run go first); when
  it is under the players' median room tiles, copies a quarter or more of them run are added. **Variants**: the
  typical list of each build flown on the hull by 2+ players (when they fly more than one build), with its changes
  against the typical list, and the real list closest to all the others (the medoid). **Use in optimizer** (on the
  typical list and each variant) opens `index.html#rooms=...`: a room-list link (`Share.encodeRooms`, the same code
  format as a share link but without a layout) that sets the optimizer's hull (Extended resource tiles marked) and
  room list and the median armor; *Undo* brings yours back. Until the link is made it opens the hull only (`?ship=`).
  *Players on this hull* lists each player's build and how many rooms their list is off the typical one. On a mixed
  hull the typical list mixes builds too (it is the median); the build variants are the coherent lists.
* **What changed** (tab, `data/top_digest.json` and `data/top_digest.md`): the latest snapshot of
  `data/top_history.json` against the one before, with `data/top_changes.json`: new players in the top 100 and those
  who left, the biggest climbs and drops, hulls gaining and losing players, rooms trending (share of ships that run
  a design, copies per ship), builds, and notable layout reworks (new hull, rebuilt, reworked). A big jump in the
  trophies is flagged as a likely new season. **Copy as markdown** copies the summary; the same text is
  `data/top_digest.md`, and the Action also writes it to the run's summary page. With one snapshot only it says so.
* **Score vs rank** (tab, `data/top_score_rank.json`): the engine scores every real top-100 layout (the same score
  and settings as Engine vs top 100: the website's defaults, the top style, the player's own armor and vent count;
  about 6 s for 99 ships). A scatter plot (log-scaled score, hover or tap a dot, arrow keys, *Show as a table*) shows
  score against rank or trophies, or score per room; *Mark a hull* picks out one hull's ships. Spearman's rho with a
  5000-shuffle permutation test, over all ships and within hulls flown by 4+ players (shuffled only inside each hull,
  so the hull and room list do not stand in for rank). On the current data there is **no link**: rho -0.13 with rank
  (p 0.20), -0.13 with trophies, -0.17 within hulls (8 hulls, 63 ships; data of 1 Jan 2027, 95 ships). The page says so plainly: rank depends on crew,
  room levels, research and how the player fights, none of which the layout score sees. *Which parts of the score go
  with rank* tests each score term (with q-values): none is clear on the
  current data (the strongest, empty tiles and runs, has q 0.16); better-ranked ships do not score better in sum.
* `tools/insights_top.py` runs in the Action after the loadouts (`--only planner,digest,score` picks parts).
  `PYTHONHASHSEED=0 python3 tools/test_insights.py` and `node tools/test_insights.js` check it.
* **Download CSV** (above every table): the table as shown (current filter and view), UTF-8 with a BOM so
  spreadsheets read names in any script; link-button columns are left out, and text that a spreadsheet would run as a
  formula gets a leading apostrophe.
* **Hulls that share a name**: every Extended hull in the top 100 shares its name with two lower-level versions.
  *Compare your ship* and *Closest ship* keep the hull id of a top-100 example, and for a typed or guessed name take
  the hull the layout fits (the hull box lists each one with its level and size). Before, *Compare your ship* took
  the first hull with the name, often the level 12 one.
* `tools/stamps_top.py` runs in the Action after the top-100 fetch (under 1 s) and writes `data/top_stamps.json` (8 KB,
  loaded by the Layout editor).
* `tools/layout_types_top.py` runs in the Action after `history_top.py` (2-3 s). `--no-git` skips the player
  changes. Both files load only when one of the four tabs is opened (top_types.json 67 KB, top_changes.json 190 KB,
  36 KB gzipped; only the latest refresh keeps the full change for the before / after pictures).
* **Loading**: the Optimizer check tab's Engine vs top 100 data (`data/top_engine.json`, about 140 KB) and the
  top ships' measures (`data/top_ships.json`, 30 KB), the room guide (`data/top_rooms.json`, 95 KB), the hull guide
  (`data/top_hulls.json`, 215 KB) the snapshots (`data/top_history.json`, 46 KB) and the loadouts (`data/top_loadouts.json`, 83 KB) load only when their tab is opened; `data/top_analysis.json`
  (which the optimizer and Ship vs ship pages load too) is half the size it was.
* **What the top 10 do differently**: rooms, armor, lifts, vents and hull use per rank band (top 10, 11-25, 26-50,
  51-100), the main weapon in each band, and the rooms the top 10 run more (and less) often than the rest.
* **Build explorer**: for each build, rooms of each type per 100 hull tiles and the rooms its ships prefer, with
  *Plan this build in the optimizer*.
* **What goes with more trophies**: rank correlation of trophies with armor, rooms, lifts, vents and each room type.
* **Power: made and needed**: for every top ship the power its reactors make and the power all its systems draw at
  full power (rooms counted at the best level the ship's level allows, since the ladder data has no room levels), the
  made/needed ratio for the whole top 100 and for each build (median and middle half), and where the power goes by
  room type. The *Every ship* table lists each ship's power. The room recommender uses the chosen build's ratio.
* Overview tiles include how much of their rooms' full power top ships make and how full their hulls are.
* **Rooms left off the crew path** (Room placement tab): which combat rooms the real top layouts leave where crew
  cannot walk to them, by the optimizer's walking model, per room type and category, with the armor share of those
  rooms' outlines; the layout gallery can outline them in red. 53 of 99 top ships leave at least one combat room off
  the path (median 1; command rooms are non-combat now, see *Crew paths and power in the top 100*): most often
  Turbo Lasers and other lasers (63-67%), then Power Capacitors, Coal Reactors and Interdictor Gates (38-43%).
  Rooms off the path usually carry more armor (46 of 57 room types): players seal them in. The optimizer still
  connects every combat room by default.
* **Layout structure** (Room placement tab): how top layouts are built up in decks. A typical hull column holds 4
  rooms stacked, one every 2.6 hull rows; 94% of rooms are 2 tiles high; between one deck and the next there is a
  single row (99% of it armor) in 47% of cases and none in 46%. 71% of armor tiles are belts between decks (a room
  above and below), 16% sit on the hull edge, 9% between rooms side by side; 85% touch two or more rooms. Ships run 2
  lift columns (middle half 1-3), a lift spans 55% of the hull height where it stands and serves 4 floors; 66 of 99
  ships use Service Vents (27% link two rooms on their floor row, 40% sit on the hull edge). Hulls are full: 77% rooms,
  19% armor, 4% lifts, almost nothing empty. The top 10 differ little from the rest (a few more lifts and vents).
* **Engine vs top 100** (Optimizer check tab, `data/top_engine.json`, written by `tools/analyze_top.py
  save_engine_vs_top`; `analyze_top.py` drops it when the top-100 data it was made from is replaced): the engine's top-style layouts on the benchmark ships (same hull, rooms, armor and vent count) against
  the players' layouts on every per-layout measure of the page (layout structure, crew path, hull edge, armor per room
  type, room pairs, gates), biggest differences first, each ship's two layouts side by side, and the players' layouts
  scored with the engine's own score, split into its terms (the engine places armor on the players' layouts too: on the
  median ship all of it lands on the player's own armor tiles, at least 90% on every ship). `benchmark_top.py --into` refreshes it from its `top` config;
  `analyze_top.py --engine-vs-top saved.json` adds it from a `--save` file. Results (16 ships x 40 s, seeds 1-3,
  48 runs, with armor beside non-combat rooms and the page's gate weights): the engine beats 37 of 48 player layouts on
  its own score (median +3763; it loses the other 11 by 224-728). Most of the margin is crew-path
  terms the players ignore (cut-off pairs +5797 on average, detours +364); without any crew-path term it wins only
  22 of 48, and the players come out ahead on armor (rooms without armor -188, armor value -119, armor outside its
  range -70 on average). Re-run on the data of 1 Jan 2027 after top layouts were read as the game builds them
  (one-tile lifts, stacked vents, command rooms as non-combat). So the search finds what the score asks for, and
  the differences below come from the score: the engine uses 1 lift column (players 2) that runs 80% of the hull height
  (players 64%), almost no vents (median 0, players 4; none on the hull edge, players 33%), puts a Security Gate beside
  a lift less often (median 67%, players: every one), puts 28% of its armor on the hull edge (players 13%) and 56% in
  belts between decks (players 78%; armor touching 2+ rooms 74% against 89%), gives reactors and shields more armor (5
  tiles against 4) and other combat rooms less (2.5 against 3.4), and keeps reactors and shields off the hull edge (6%
  of their outline against 13%).
  *What causes these differences* (same benchmark, 16 ships x 40 s, seeds 1-4):
  *Security Gate beside a lift*: the benchmark ran without the page's `W_GATE` (and `W_BOOST`), so the gate habits
  were not scored at all. With the page's values (now in `benchmark_top.py` `SITE`) 61% of the engine's Security Gates
  stand beside a lift (median 67%; players 86%, median 100%); before that fix the comparison showed 0%.
  *Armor on the hull edge*: armor was kept off tiles touching a non-combat room (see *Armor beside non-combat rooms*
  above). The other cause is the priority weight: a reactor or shield earns 3 points per armor tile up to 6 tiles, so
  one tile on a reactor's outer side beats a belt tile between two weapons (2 points); 8.5% of the engine's armor is
  hull-edge armor on a reactor or shield (players 2%), which is also why reactors and shields get 5 tiles and other
  combat rooms 2.5 (players 4 and 3.4). Counting only the first 4 tiles of a reactor or shield 3 times
  (`PRIORITY_FULL_ARMOR` = 4, off by default) moved reactor armor 4.6 -> 4.2 tiles but not to belts or other combat
  rooms (belts 54% -> 53%, other combat rooms 2.5 -> 2.5) and lost 6 points of armor value; together with the armor
  rule above (seeds 3-4): reactors 4.6 -> 4.1 tiles, other combat rooms 2.4 -> 2.5, belts 52% -> 53%, armor value
  -3.6. Not used: the tiles a reactor gives up mostly go to other single rooms, not to belts.
  *One tall lift*: not the score. With a lift costing 6 instead of 18 (`W_LIFT_COUNT`), no penalty for uneven lift
  traffic (`W_LIFT_BALANCE` 50 -> 0; in the game crew do not queue for a lift, and players' second lifts carry a
  quarter of the trips or less) or travel weighted 2.5 instead of 0.75, the engine still ends with one lift column
  (mean 1.3-1.4 columns each). The starts have two lifts in two of three cases; the search removes one (that frees a
  column and saves the lift cost) but could not add one back in a full hull without moving many rooms at once. The
  search and clean-up can now open a column through full decks (*Lift columns and vent gaps in a full hull* above);
  the engine still ends with 1.5 columns, because in the walking model a second column does not shorten trips and
  the rooms it shoves aside cost armor (see there).
  *Vents*: a vent only scores by shortening crew paths, and with the low travel weight a vent tile rarely earns its
  place. In the engine's packed decks side-by-side rooms touch, so their floors already join and a vent between them
  adds nothing; the vent-gap move (rooms set one tile apart, vent on the floor, armor above it) gains where a deck has
  a spare tile and the armor tile above the vent replaces a hull-edge one (4 of 17 converged layouts, mean vents 1.1
  -> 1.6 per ship). The hull-edge vents players use (31% of theirs) have no effect in the walking model (a vent
  links only the rooms or lift on its left and right), so nothing was changed for them.


## Players, alliances, site search and links to every view

* **Players** (tab, `data/top_players.json`, `tools/players_top.py`): a searchable list of every top-100 player (type
  a name, an alliance, a hull or a build). Each player's card shows: rank, trophies, best rank and how many snapshots
  they were in; links to open the layout in the optimizer, the hull in the optimizer, the layout in the layout editor
  and Ship vs ship; trophies over the snapshots (a line chart) and a table of rank, rank move, trophies and hull per
  snapshot; the layout now; the layout timeline; their rooms against the typical build on their hull; and the three
  closest layouts in the top 100.
* **Layout timeline**: what the player changed between two refreshes in a row, newest first (moved, added, removed,
  replaced rooms, armor, lifts, vents, a new hull). Lists of more than 10 changes fold. Opening an entry draws the layout
  before and after, with the changed rooms outlined. The pictures are rebuilt by undoing each change from the layout
  now, so they exist only while the player stayed in the top 100 and on the same hull up to now. The details load
  from `data/top_timeline.json` (about 100 KB) when a card opens.
* **Build against the typical build on this hull**: rooms per type, armor tiles, lift columns and vents of the player
  next to the median of the top players on the same hull (or of the whole top 100 when they are the only one), and
  the most common build on that hull.
* **Alliances** (tab): alliances with top-100 players, with how many, a dot strip of their ranks (1 left, 100 right),
  best and median rank, their main hulls and builds. Pick one for its members (linked to their player cards), the
  middle half of their ranks, hulls, builds and layout types.
* **Do alliance mates lay out their ships alike?** Each layout is described by the 13 layout-type measures of the
  *Layout types* tab (standardised). The tab compares the average distance between two players of the same alliance
  with two players of different alliances, and shuffles the alliance names 2000 times to see how often chance gives
  a distance as low. A second shuffle only swaps players on the same hull, because alliance mates sometimes fly the
  same hull. Per alliance with 3 or more top players it shows how often a random group of the same size is as alike.
  With the current data the answer is no: 4.92 inside against 4.95 across, p = 0.38 (same-hull shuffle p = 0.39).
  It measures layout habits only, and most alliances have few top players, so read small differences as noise.
* **Site search**: a box under the page links in the header of all four pages. It finds players (by name, alliance,
  hull or build; "#12" finds rank 12), alliances, hulls, room types, room designs, the Top 100 tabs and the pages.
  Arrow keys move through the results, Enter opens one, Escape closes the list. Press "/" to jump to the box (on the
  optimizer page "/" stays its own ship search). Names like "★BlackBird★" are found by "blackbird"; a word with
  letters left out ("flbrk") still finds "Fleetbreaker". The names load from `data/top_players.json` the first time
  the box is used.
* **Links to every view**: every Top 100 tab and pick has an address, so any view can be shared and the browser's
  back and forward buttons step through what you picked. `analyze.html#players/<name>`, `#alliances/<name>`,
  `#hullguide/<ship id>`, `#planner/<ship id>`, `#rooms/<room design>` or `#rooms/cat:laser`, `#trends/<view>`; other
  pickers of a tab that are not at their first value follow as `?id=value` (for example
  `#trends/hulls?trFrom=1`). Old links (`#builds`, `#secGates`) still work.
* `tools/players_top.py` runs in the Action after `layout_types_top.py` (about 3 s). It reads every earlier
  `data/top_layouts.json` from git, like `history_top.py`; `--no-git` skips the timeline. `PYTHONHASHSEED=0 python3
  tools/test_players.py` and `node tools/test_search.js` check it.

## Builds (Top 100 page)

Every top ship is classified by its offense and defense, e.g. "Laser build · light missiles · heavy anti-air".
Offense: the weapon type with the most rooms (lasers, missiles, hangars, cannons = EMP/Ion/Gamma and similar,
boarding = teleports) is the build; a second type with at least a quarter of the weapon rooms makes it a hybrid,
smaller amounts are listed as "some" / "light". Defense: anti-air, engines (anti-missile), anti-teleport,
cloak/radar, shield support, crew support and armor are compared with the rest of the top 100 (heavy = top
quarter, light = bottom quarter, "no" = none). The page shows how many ships run each build, what each build
runs on average, and every ship's build (`builds` in `data/top_analysis.json`, `tools/analyze_top.py`).

## Ship hulls

In **Settings > Hull > Find a ship hull**, type part of a ship name, pick one from the list (or use the
arrow keys and Enter), check the preview and press **Use this hull**. **Undo hull change** puts your old hull back.
Change some `x` to `r` afterwards if you want resource space.

The list comes from `data/ships.json`. The **Refresh ship list** GitHub Action rebuilds it from the
official game API on the 1st and 15th of every month; run it by hand once from the repo's **Actions** tab to create it the first time.
If the file is missing, the page tries the game API directly, and **Load file** accepts a saved ship list
(.json or .xml, the same formats `grab_hull.py --source` reads).

Command line:

```
python3 tools/grab_hull.py "Ship Name"        # writes hull_<name>.txt
python3 tools/build_ship_list.py              # rebuilds data/ships.json
```

## Armor: engine vs top players

Engine vs top 100 shows the players ahead on every armor term of the engine's own score. Why, measured with
`tools/benchmark_top.py --armor` (fixed work: 8 ships, `--restarts 3 --seed 1,2`, 16 runs, top style; the engine
places armor for both layouts with the same greedy pick):

| per run (mean)                         | player | engine |
|----------------------------------------|-------:|-------:|
| armor value                            |    966 |    883 |
| rooms without armor                    |   -219 |   -172 |
| armor outside the room's range         |   -318 |   -337 |
| armor touching no combat room          |    -73 |    -25 |
| cut-off combat room pairs              |  -6463 |      0 |
| detours                                |   -858 |   -415 |
| free tiles beside two combat rooms     |     57 |     38 |

* **Not the placement.** A swap search over the armor tiles (take one out, put another in, until nothing gains)
  finds nothing better than the greedy pick on any of the 32 player and engine layouts of Engine vs top 100.
* **Not the armor count.** Both get the player's count.
* **The room arrangement, in two ways.** (1) In 8 of 16 runs the engine cannot place all its armor: 15.6 tiles
  short on average, and its lifts take 15.8 more tiles than the player's. Those players fly with few or no lifts
  and pay for it in cut-off rooms (up to -17 900 points); the engine keeps every combat room on the crew path and
  the lift tiles come out of the armor spots. (2) Where all armor fits, the players have more free tiles that touch
  two combat rooms (57 against 38): belts of armor between decks, so each tile counts for two rooms.
* **Tried: an armor-aware room move** (search move 15 `armor_spot`, `armor_spot()`): a combat room is put one free
  row above or below another combat room (a shared belt), or right beside it on its floor row, at the spot whose
  outline shares the most free tiles with other combat rooms. It does what it should on armor (armor value
  883 -> 919, two-room spots 38 -> 43, armor terms together +27) but not on the score: fixed work mean score
  17.7 -> -42.4 (better on 7, worse on 7 of 16 runs) and one run with 44 cut-off pairs; at lower odds (0.02)
  17.7 -> -88.9, no cut-off rooms. Time mode (8 ships x 40 s, seeds 1-2): -686 -> -203 (better on 10, worse on 6;
  the base run had one ship with 44 cut-off pairs). Because the fixed-work runs say worse and it costs crew paths
  there, the move is off by default (`ARMOR_SPOT_ODDS = 0`: searches are exactly as before). Try it with
  `--set ARMOR_SPOT_ODDS=0.05`.

## Checking an engine change

Before changing `python/ship_layout_finder.py` or `python/web_driver.py`, save a baseline with the unchanged
engine, then compare the changed engine against it. `--restarts` gives every ship a fixed amount of search work
(instead of seconds), so the numbers are the same on a busy or an idle machine and only change when the engine does:

```
export PYTHONHASHSEED=0
python3 tools/benchmark_top.py --ships 8 --restarts 6 --seed 1,2,3 --configs top,top+templates --jobs 4 --save /tmp/base.json
# ... change the engine ...
python3 tools/benchmark_top.py --ships 8 --restarts 6 --seed 1,2,3 --configs top,top+templates --jobs 4 --compare /tmp/base.json
```

`--compare` prints the score, armor and cut-off rooms per ship (before / after) and ends with `RESULT: not worse
than the baseline`, or `RESULT: REGRESSION` and exit status 1 when the mean score or armor drops by more than
`--tolerance` (default 1%) or more combat rooms are cut off. Keep a change only when it is not worse.

- `--seed 1,2,3` runs every ship once per seed. Any change to the search moves single ships a lot (hundreds of
  points either way), so one seed alone says little; three seeds (24 runs) is the minimum for a search change.
  A pure speed-up must give exactly the same numbers.
- `--jobs 4` runs that many ships at once (one process each, same results as one at a time).
- `--only 8,14` runs only those ranks (for looking into one ship).
- `--armor` adds the armor report for the `top` config (`--armor-from FILE` prints it for a `--save` file): per run
  the armor and crew-path terms of the player's and the engine's layout, the armor spots each room arrangement
  leaves (free tiles beside a combat room, of them beside two), lift tiles and armor placed, and how often the
  engine wins without the crew-path terms.
- `python3 tools/test_engine_moves.py` (a few seconds) checks that the moves that reshape a full hull (open a lift
  column, split or merge lifts, vent gaps) and every other search move keep real top-100 layouts legal.
- `python3 tools/test_engine_speed.py` (about a minute) checks that the speed-ups below change no result.
- Unused open tiles and the longest empty run are reported per ship and compared too. Top-100 ships fill their hull,
  so the standard benchmark leaves only ~2.6 unused tiles per run; to measure layouts with spare space, set
  `BENCH_DROP=6` (drop every 6th non-priority room) and `BENCH_BONUS=1` (bonus fillers on, as on the page).
- Changes that are about speed (more search in the same time, as on the page) also need time mode: run the old
  engine (`BENCH_SRC=old_ship_layout_finder.py`) and the new one at the same time, each with half the cores, e.g.
  `--seconds 45 --rounds 2 --jobs 2`. `--rounds` runs like the page: rounds of `--seconds`, each continuing from
  the best layouts found so far.

### Faster scoring (same results)

Most of the search time goes into scoring layouts that are then thrown away. Two shortcuts make this cheaper
without changing any result:

- **Score bound.** The slow part of a score is the crew walking: every shortest path between every pair of combat
  rooms. Everything else (armor, space, patterns, lifts, vents) is scored first. Walking can only cost points, and
  a trip is never shorter than the straight line (across, plus `1 + LIFT_COST` per row up); cut-off rooms are
  counted exactly from the walking graph. When even that best case leaves the layout below the score it must
  beat, the paths are skipped. The hill climbs (polish, every small hand edit, same-size swaps, close-up moves,
  vent pruning) use it directly. The annealing uses it too: it draws the same random number as before, and it
  only needs the exact score when the bound alone would still accept the layout. So every decision and every
  random number stays the same. The bound is off when a walking weight is negative or `VENT_LINK_COST` is below
  1; `BOUND_PRUNE = False` turns it off.
- **Faster shoving.** `legalize` (it shoves rooms apart after a move) checks only what a shove can change, and
  stops at once when nothing overlaps.

Measured with `tools/benchmark_top.py --ships 4 --restarts 6 --seed 1,2,3 --configs top`: all 12 runs give exactly
the same layouts and scores as before, in 24% less time (2444 s instead of 3201 s). A layout scored in full costs
the same as before; one the bound rejects costs about a third less, and in the hill climbs most are rejected. In
the page this means more search in the same seconds: in time mode (`--ships 6 --seconds 40 --configs top --seed
1,2`, old and new engine side by side) the mean score rose from -259 to -178, better on 8 of 12 runs.

One more exhaustive small-edit pass on these 12 finished layouts (every room moved to a free spot or nudged 1-3
tiles, every swap, every lift and vent edit, until nothing helps) gains nothing: the clean-up already leaves a
layout that no single hand edit improves, when it has the time to finish (the benchmark gives it that time; a
short page run may not, and there the speed-up helps).

Resource space: only resource rooms may sit on `r` tiles (lifts, vents, armor and filler never do). With
*Resource rooms may also use normal x tiles* (`RESOURCE_ANYWHERE`, on by default) a resource room may also sit on
ordinary tiles, wholly or **partly**: it may straddle `r` and ordinary tiles, e.g. a 3x2 storage with 4 tiles on
resource space and 2 on ordinary tiles, as 72 of the 749 resource rooms on Extended hulls in the top 100 do. When
the hull has `r` tiles, resource rooms cost `W_RES_OFF` (default 50) for the share of their tiles on ordinary
tiles (2 of 6 tiles off resource space = 2/6 of 50), and the search, the starting layouts and the deck / top-100
starts put each resource room where it covers the most `r` tiles first. With the option off, resource rooms stay
wholly on `r` tiles. The layout stats give `resource_tiles_on_ordinary`.

## Reach: the worst trip from each room

*Average travel* only averages trips between combat rooms, so a room in the middle of the ship with no easy way to
the far edge (or a room at one end behind a long detour) barely changes the score. **Reach** looks at each room's
worst trip: the walking time (tiles, plus `LIFT_COST` per lift step) from that room to the room farthest from it.
Every room counts: combat rooms to every room, and, with game-like walking, non-combat rooms to every combat room.
Trips with no route at all are left out: cut-off combat rooms already cost *Connectivity*, and storage and other
non-combat rooms that crew cannot reach are common on top ships.

* *Worst trip per room (average)* (`W_REACH`): penalty per tile of the average worst trip over all rooms.
* *Worst trip of the farthest room* (`W_REACH_MAX`): penalty per tile of the single longest one.

The stats show both and name the farthest room ("Worst trip: average / worst room 33.6 / 51 (Bedroom #3)").

On a tall hull the worst trip is mostly lift height, which no layout changes, so penalising it barely moves the
search (weights 3 and 6 per tile improved it by 2-4% for 1-3% less armor). What the layout adds is the **detour**:
the same worst trip minus the shortest trip the hull allows (straight across, plus the lift steps the height
difference needs anyway). A room in the middle with no way toward one edge, or a deck reached only round the far
end, has a long detour. Real top-100 ships have much shorter detours than the optimizer had:

* *Detour per room (average)* (`W_DETOUR`, default 20 in the top-player style and on the page) and *Worst detour*
  (`W_DETOUR_MAX`, default 6). A cut-off pair of combat rooms counts as a `CORNER_UNREACHABLE` (60) detour, so
  cutting a far room off never looks shorter. The stats show "Detour (beyond the most direct route): average / worst".
* Benchmark (8 ships x 3 seeds, fixed work): average worst detour per room 20.6 -> 16.2 tiles, worst room 43.1 ->
  39.6, cut-off combat room pairs 214 -> 80, armor value 193.5 -> 188.4 (-2.6%). Weights 40 / 12 gave no more and
  cost more armor. `W_REACH` / `W_REACH_MAX` (the raw worst trip) stay available, default 0.

## Leftover gaps

With a fixed room list and armor count, a layout always has the same number of leftover tiles; what the optimizer
chooses is where they end up. Most are 1-2 tile gaps between rooms (88 of 110 pockets in 24 benchmark layouts), which
players fill or close up by hand. Two settings do that:

* **Put extra armor in leftover gaps** (*Armor, lifts and vents*, on by default; `FILL_GAPS_ARMOR`, `FILL_GAPS_MAX`):
  every empty pocket of at most 3 tiles gets armor on its tiles that touch a combat room, beyond the armor count you
  set. Tiles on crew's shortest routes stay empty. These tiles may touch non-combat rooms (they are not charged the
  isolation penalty). The search scores layouts with them, so it also prefers layouts whose gaps sit where armor
  helps. The stats show them as "80 of 80 + 9 extra in leftover gaps", and they are drawn and listed as armor.
* **Separate empty gap** (*Scoring weights > Space and zoning*, `W_POCKET`, default 0 = off): a penalty per separate
  pocket of unused tiles, on top of *Unused interior tile*. Scattered 1-tile gaps then cost more than one block of the
  same size, so the clean-up slides rooms together to merge them (and a merged block can take a 2x2 bonus room). The
  stats give `empty_pockets`. Off by default: at 4 it cut unused tiles only from 8.2 to 7.2 per benchmark layout
  and cost about 1% armor value.

Measured on the benchmark (8 ships x 3 seeds, fixed work, judged with gap filling): searching with gap filling leaves
3.5 unused tiles per layout instead of 8.2, with 4.8 extra armor tiles in former gaps, the same armor value (196.7)
and the same number of cut-off rooms. Real top-100 ships leave about 1.4.

## Bonus rooms (filler)

After the search, *Fill leftover space with bonus rooms* (Advanced, on by default; `PLACE_BONUS_ROOMS`) fills
leftover space with filler bonus rooms, in this order:

1. **3x2** bonus rooms (`BONUS_SIZE`) wherever they fit without touching armor or a lift, then 3x2s that break up
   empty rows longer than *Max empty run*.
2. **2x2** bonus rooms (`BONUS_SIZE_2X2`, *Also place 2x2 bonus rooms*, `PLACE_BONUS_2X2`, on by default), the same
   two passes, only in the space that is left where no 3x2 fits.

Fillers never go on the corridor tiles crew need to reach every combat room, never on `r` tiles, and never on armor
tiles (armor is placed first). 2x2s also stay off the empty tiles on crew's shortest routes from the first combat
room, so a small filler never plugs the one gap crew walk through. On the page the 2x2s are a lighter green than the
3x2s, and the stats, the coordinates table and the TXT / copy output give the count of each ("Bonus rooms: 12 3x2,
3 2x2").

Scoring: filler tiles are used space, so they are not counted in *Unused open tiles* (`W_EMPTY` each). On top of that,
each filler room earns `W_BONUS_3X2` (default 10) or `W_BONUS_2X2` (default 5), shown under *Scoring weights > Space
and zoning*. A 2x2 earns less than a 3x2 per room and per tile, and the per-room reward only counts when every combat
room is reachable.

The 2x2s and the per-room reward are **added to the finished layouts only** (`finalize(state, final=True)`: the page's
results and the command line's printed layout). The search itself scores exactly as before (3x2 fillers, no per-room
reward), so it finds the same layouts and cannot trade armor, reach or travel for filler credit. On the page, the
**Score** shown above a layout and its stats include the 2x2s and the bonus reward. Layouts are still ranked by the
search's own score (`score` in the layout JSON; the shown one is `final_score`).

`tools/benchmark_top.py` runs with fillers off, like the real top ships it is compared with. With
`--set PLACE_BONUS_ROOMS=1` the search runs with the 3x2 fillers. Its per-ship numbers are the search's scores and are
judged without fillers, so the 2x2s never show there. To see them, finalize the saved best layouts with
`final=True`. The driver also accepts `PLACE_BONUS_ROOMS` and `PLACE_BONUS_2X2` as settings.

## Ship vs ship (mock win rate)

`battle.html` (`js/battle.js`, `css/battle.css`) lets you pick two ships (any top-100 ladder ship, or **My build**: the room
list and armor count the optimizer page saved in this browser) and shows an estimated chance of winning, the reasons, a
side-by-side breakdown and both layouts. Links keep the pair (`battle.html?a=r3&b=r60`, `mine` = my build).

**This is a mock estimate, not the game's battle engine.** Crew (boarding fights, repairs, abilities), AI scripts,
research, equipment, the ammo players load, crew damage, area damage, stun and percentage hull damage are not modelled.
Each ship gets its rooms at the best level a level-14 ship can build. 2000 fights per match-up, in 0.25 s steps, up to
3 minutes each (then the ship with more hull left wins); each side's damage is scaled by a random +-25% per fight for what
is not modelled. The model has no DOM dependency (`node -e 'const B=require("./js/battle.js")'`), and every constant is in
one `BATTLE_CONSTANTS` block at the top of `js/battle.js`, tagged **[data]**, **[source]** or **[assumed]**.

How a fight runs:

- **Weapons** fire on their own reload + cooldown (+ volley time), slower when power is short (power made / needed below
  the top-100 median). Each projectile has its own shield, system, AP and hull damage, EMP and fire length. Lasers,
  cannons and craft shots hit the **shield** while it is up and only take shield points off it; **missiles go around
  shields**. Other hits land on the **aimed room** (see Rules below) or a random one: system damage is cut by the room's
  **armor**, comes off the room and the hull; hull damage goes to the hull only; a destroyed room passes system damage to
  the hull; AP damage ignores armor; EMP switches the room off; fire burns AP damage each second.
- **Shields**: pool = the shield rooms' Capacity; each shield room restores its points every reload.
- **Armor**: room defence D = the room's own defence bonus + the armor value of every armor tile touching the room;
  damage reduction = D / (100 + D).
- **Engines** dodge missiles from an evasion pool (sum of the engines' dodge modifiers) that refills 4% (Engine) or 3%
  (Ship Thrusters) per second; each dodge uses some of it, so a few missiles into many engines are nearly all dodged
  while a big missile load swamps a few engines (saturation).
- **Hangars** keep one craft out; it attacks on its own reload until the enemy's **anti-craft** rooms (decoys first)
  shoot down its HP, and is replaced after the hangar's reload.
- **Boarding**: each teleport lands a party that does a fixed amount of system damage, ignoring shields and armor, unless
  a ready **Interdictor Gate / Repulsor** stops it; **traps'** crew damage cuts what the party does.
- **Cloak** hides the ship (the enemy holds fire) for its duration every reload; an enemy **radar** ends it when it fires.

**Replay one fight**: under the two layouts, one simulated fight second by second. It is the typical fight: of 60 fights
(each with its own seed) the side that won most of them wins it, and it lasts about their median time
(`BattleModel.replay`). A chart shows both hulls and shields over time, with ticks where rooms were destroyed; *Play* or
the slider steps through it, and the layouts above turn red as rooms take damage, cross out destroyed rooms and outline
(dashed gold) the room the enemy aims at. The list gives every destroyed room with its time (a click jumps there);
*Another fight* replays another typical fight. With focused fire a replay now loses about 7 rooms (it was 3), most of
them weapons.

**Armor until it flips** (on demand, a few seconds): the ship that loses gets armor tiles added (5, 10, 20 ... 120, then
halving the gap) until it is favoured, and the favourite loses armor (10% ... 100% of its tiles) until it is not
(`BattleModel.armorFlip`, 500 fights per step, a generator so the page stays responsive). Added tiles touch the ship's
systems evenly, as many room edges per tile as top-100 armor touches (`withArmor`); removed tiles take their share of every
room's coverage. A chart shows each ship's win share against the tiles. Armor now stacks per touching tile and cuts the
system damage that also comes off the hull, so it matters: a ship against a copy of itself without armor wins about 63%
(it was 51%), and #10 against #1 flips with about 25 more tiles. Within a few percent of 50% the flip points are noise,
and the page says so.

**Ship A against the whole top 100** (on demand, about 8-13 s): ship A (a top-100 ship or My build) fights every top-100
ship, 200 fights each (`BattleModel.vsMany`), filled in as it goes. It shows the average win share, how many it is
favoured against and how many are about even, the hardest and easiest opponents, and a table to sort by rank, player,
hull, win share or fight length; a row makes that ship B. #1 comes out favoured against 54 of the other 98, average 59%.

**Tournament** (below the top-100 table; `js/battletour.js`, page part `js/battlelab.js`). Pick ships and every one
fights every other one (a round robin). Add top-100 ships (Top 10, Top 25, all top 100, ships A and B, or any from the
search list), your own layouts from the optimizer page in this browser (own layout tabs, the tabs of your projects,
search history, and My build), or paste a layout (the Copy coordinates text of the optimizer or the layout editor, or a
downloaded layout file; read by `js/layoutio.js`). Room names the game data does not know fight as the most used
top-100 room of their category. Choose 50 to 500 fights per pair; the page shows the fights and the time before you start.
The results:

- **Standings**: matchups won / lost / even (within 2 points of 50%), the share of fights won with its 95% range, and an
  Elo-style rating with its 95% range. The rating is a Bradley-Terry fit to every fight (400 points = 10 to 1 odds); each
  ship also gets two fights against a 1500 ghost, so a ship that wins everything still has a finite rating. The ranges
  only count the noise of the number of fights, not the model's assumptions.
- **Head to head**: a heatmap of each ship's win share against every other (rows in standings order; blue = the row ship
  wins, orange = it loses, grey = even). Hover or tap a cell for its numbers; a click on two top-100 ships fights them
  above. The same numbers as a table under "Head to head as a table".
- **Most lopsided** pairs, and **Against the ratings**: pairs whose result is further from what the two ratings predict
  than the noise allows (counters, rock-paper-scissors).
- **Export CSV**: the standings and the whole matrix (cells that start with = + - @ get a leading ' so a spreadsheet does
  not run them).

The top 10 with two own layouts (12 ships, 66 pairs, 50 fights each) takes about 2.5 s; all top 100 at 100 fights per
pair (495,000 fights) takes a few minutes.

**Loadout tuner for ship A** (`js/battletune.js`). It tries one change at a time on ship A: each room with a combat job
swapped for a room of the same size that top-100 ships build (up to 6 per room, 60 in all, changes of job first: a laser
for a missile launcher, a shield for a reactor ...), and 5, 10 or 20 armor tiles added or removed. Each change fights
ship B, the top 10 or all of the top 100 (300, 1000 or 3000 fights per change, spread over the opponents), with the
same seeds as the ship as it is, so both meet the same luck. The table ranks the changes by the gain in percentage
points of fights won, with a 95% range from the binomial error of both numbers (on the safe side, as the same luck makes
the real error smaller), and says "better", "worse" or "within noise". The best six are then run again with 4x the fights
and fresh luck ("Check"). A plain note says how many fights a 3-point gain needs to stand out (about 2,100). At 300
fights per change against the top 10 it takes about 10 s.

**Model rules and assumptions.** Three assumptions have sliders: the aim share (`AIM`, 40-100%), the room HP rule
(power bars or 1 per tile) and the system-to-hull share (`SYSTEM_TO_HULL`, 0-1.5). A change re-runs the fight above at
once (and clears the flip point and top-100 table); the tournament and the tuner use the values when they start. They are
not saved. **Sensitivity of A vs B** fights A against B 1000 times at each setting: each assumption over its range with the
others as set, and the 8 mixes of the range ends (18 settings, a few seconds). It shows A's win share at each setting
with its 95% range, the spread, and whether the favourite changes. #1 against #10 ranges from 27% to 69%: such a result
depends on the assumptions. **Every rule of the model** lists the 28 rules with their source (game data, a named source,
or assumed) and the constants each uses, with their values now; `tools/test_battle.js` checks that every constant in
`BATTLE_CONSTANTS` has a rule.

The long runs use a pool of up to 4 workers (`js/battleworker.js`, one fewer than the processor's cores), so the page
stays responsive; Cancel stops them. Where workers cannot start (a page opened from a file), the fights run on the page
in short slices.

The **Weapon matchups** table shows, per weapon type, how much of its damage the enemy's counter stopped (dodged, shot
down, blocked, soaked by shields or lost to cloak).

**Rules of a hit** (what each shot does, in order; `land` and `fire` in `js/battle.js`):

1. **Aim** [assumed]. Each ship aims all its weapons at one enemy room, taken in `TARGET_ORDER`: weapons (most damage per
   second first), shields, boarding rooms, reactors, anti-craft, engines, cloak, gates, radar, boosters, crew rooms,
   traps, the rest. It keeps that room until it is destroyed. `AIM` = 75% of shots hit it; the rest land on a random
   room, bigger rooms more often (spread and misses). Boarders land in a random room.
2. **Shields** [source]. While the shield pool is up, a laser, beam or craft shot takes its shield damage off the pool
   and does nothing else. Missiles go around shields.
3. **Armor** [data + assumed adjacency]. The room's defence = its own `DefaultDefenceBonus` + the `Capacity` of every
   armor tile that touches it (`ARMOR_STACK`; the old rule used value x share of the outline). System damage is cut by
   D / (100 + D) [source]. Four Lv16 tiles (22 each) beside a weapon cut 47%.
4. **System vs hull damage** [data + assumed]. The room takes system damage (after armor) + AP. The hull takes the same
   (`SYSTEM_TO_HULL` = 1) plus the shot's `HullDamage`, which armor does not cut. A destroyed room passes its system
   damage (after armor) to the hull; AP stops there [source].
5. **Room HP** [assumed]. `data/rooms.json` has no room HP field (the game API's room designs do not list one). A room
   that uses power has as many HP as its power bars (`MaxSystemPower`, `ROOM_HP_RULE: "power"`), as hit rooms lose
   power bars in the game; a room without power has 1 HP per tile.
6. **Damaged and destroyed rooms** [assumed]. A damaged room that uses power reloads at its share of HP left (at least a
   quarter). A destroyed room stops: weapons stop firing, shield rooms stop restoring and their points leave the pool,
   reactors stop making power (every room charges slower), engines stop dodging. No repairs (no crew).

The breakdown counts, per fight on average, the enemy rooms and the enemy weapon rooms each ship knocked out. In the
replay a dashed gold outline marks the room each ship's enemy is aiming at.

What changed, measured on the top 100 (`node tools/test_battle.js --rank`, and 40 fights per pair for the gaps):

| | before | after |
| --- | --- | --- |
| ship vs its own copy without armor | 51% | 63% |
| rooms destroyed in a replay (20 pairs) | 3.1 | 7.3 |
| better-ranked ship wins (all pairs) | 49.2% | 50.1% |
| ... rank gap 1-9 / 10-29 / 30-59 / 60-99 | 49.7 / 49.5 / 48.1 / 50.2% | 50.4 / 50.2 / 48.8 / 52.2% |
| top 10 vs bottom 10 | 47.2% | 48.8% |

Armor and room loss now matter. Rank still does not: the better-ranked ship wins about half the time at every rank gap,
before and after. Variants changed one at a time (spread shots only, old armor rule, room HP x2 or x0.5 per tile, half
the system damage to the hull) all stayed at 49-51%. The top 100 fly nearly the same rooms; what separates them (crew,
AI, research, equipment, hull HP per design) is not in the data the model has.

**Real vs assumed.** From the game's own data (official API, `data/rooms.json`): per-room power, reload, cooldown,
volley, per-projectile shield / system / AP / hull damage, EMP and fire length, shield points and restore, engine dodge
modifiers, armor values and rooms' own defence bonus, anti-craft damage, trap crew damage, cloak and radar times, craft HP
and attack stats. From sources: ticks are 1/40 s and the defence formula D / (100 + D) (YaDc bot,
github.com/PieInTheSky-Inc/YaDc `src/pss_room.py`, `src/utils/convert.py`); missiles bypass shields, AP damage ignores
armor and does not reach the hull from a destroyed room, fire damage per second = remaining fire ticks / 500 (Pixel
Starships wiki, as quoted and checked against captured battles by github.com/TounSec/PSS-BattleStats
`crates/pss-designs/src/lib.rs`, `crates/pss-stats/src/lib.rs`); engine evasion regeneration 4% / Ship Thrusters 3%,
Teleport Repulsor reload 8 s, anti-craft shoots decoys first (official patch notes v0.999.60, 17 Aug 2026, as saved in
PSS-BattleStats `docs/blog_patch_notes_v0_999_60.xml`). **Assumed** (no source found): hull HP (35 for every ship: the
level-12 Titans' value; level-13/14 hull HP is not in any data we could read), room HP (power bars, else 1 per tile),
damaged rooms working slower, the targeting order and aim, the 3-minute limit, that system damage on a room also comes
off the hull, how armor adjacency counts (each touching tile adds its value), how the evasion pool is spent (10 points
per dodge, 90% at most), which shots engines can dodge (missiles only), gates' and traps' strength, boarding damage (2 per
landing), one craft per hangar, the default ammo (Rocket Level 7 in missile launchers, Ion Beam 6 in Ion Cannons,
Interceptor Lv9 in hangars, Decoy Drone in decoy bays: launchers and hangars fire the item the player loads), boosters
(+5% each), the power rule and the +-25% luck.

**Where the weapon data comes from.** `tools/build_room_list.py` now also keeps each room's combat fields (`reload`,
`cooldown`, `defBonus`, `restore`, `shot`, `craft`) and adds an `ammo` table from `RoomService/ListMissileDesigns` and
`ListCraftDesigns`, so the regular refresh from the live API fills them for every room. The current `data/rooms.json` was
built from the live official API (`api.pixelstarships.com`, `combatSource: "official"`): 695 of the 798 room designs have
combat stats, including every weapon, hangar and anti-craft design, and 1191 of the 1402 weapon / anti-craft rooms in the
top 100 have their own level's stats. The rest (rooms whose level has no stats, or launchers and hangars that fire
whatever the player loads) use the highest older level of the same room, a typical real room of the same type, or the
default ammo; the breakdown counts them ("Rooms with estimated combat stats"). Anti-craft damage is the API's
`CraftDamage` (`cd`); older recorded data had it in `SystemDamage`, and the model reads either.
`--merge-into` can still add combat fields from saved API responses (for example the 2024 recordings in
github.com/PSS-Tools-Development/pssapi.py test cassettes) when the live API cannot be reached.

Checks: `node tools/test_battle.js` (self-matches 48-52% at 1500 fights; each counter works in the right direction:
adding engines, Interdictor Gates, traps, anti-craft or shield generators stops more of the matching weapon and, with a
reactor to power the added rooms (on both sides of the comparison), does not lower the defender's win chance: without
one the extra power draw slows every room, which against a ship that boards little costs more than the gates save; engines dodge 91% of an 11-power missile load but 62% of a 41-power one; plus: the stats
come from the game data, missiles are never soaked by shields, armor cuts lasers but not boarders, cloak makes shots miss
and an enemy radar ends it; against a copy of itself with half the reactors a ship wins ~90%, without shields ~85%,
without engines ~61%, without armor ~57%; the hit rules one shot at a time (armor stacks, room HP, aim order, shields
soak, hull damage skips armor, destroyed rooms pass damage on, destroyed weapons stop, damaged ones slow down); focused
fire destroys about 5 weapons per replay against 1 with random shots; the replay is the typical fight (won by the side that wins most, hulls only go
down, destroyed rooms stay at 0 HP), `withArmor` adds and removes cover, `armorFlip` steps end at a flip or say there is
none, `vsMany` rows equal single duels).

Rank: the better-ranked ship wins **50.2%** of the 4851 top-100 pairs (`node tools/test_battle.js --rank`, 80 fights per
pair; by rank gap 1-9: 50.4%, 10-29: 50.3%, 30-59: 48.9%, 60-99: 52.2%). Before the hit rules above it was 48.8%
(48.4% on the 2024 recordings, 50.2% with the earlier made-up weapon numbers). Changing the main assumptions one at a
time (room HP, boarding damage, hull HP, fight length, dodge cost, luck, armor, craft ammo, aim, system damage to the
hull) kept it at 47-51%, so nothing was tuned to it: the top 100 fly nearly the same rooms, and what separates them (crew,
AI, research, equipment) is what the model leaves out.

## Why is this room here?

Under the layout picture, pick a room in *Why is this room here?* or click (tap) a room on the picture. The room
gets a gold outline and a short explanation:

- what it touches (other rooms and lifts);
- its walking times: the average trip to the other combat rooms, the worst trip and where it goes, and the detour
  beyond the most direct route (or that crew cannot reach it);
- the armor around it, against its sweet spot (combat rooms), or the armor beside it (non-combat rooms);
- what the score would lose if the room moved to its best other free spot, with the score terms that change most;
- what the score would lose if it swapped places with the best room of the same size (another kind of room).

When a move or swap would *gain* points, the text says so: the search had not finished polishing that layout, and
*Find better edits* will find it. The numbers come from the engine itself (the tool worker's `details` call,
`web_driver.layout_details`, and its `many` call, `web_driver.score_many`, with the room at every free spot), so they
match the score. It needs the layout's own hull and room list. The text is built by `js/roomwhy.js`
(`tools/test_roomwhy.js` checks it).

## Offline use, installing, updates

After one visit the site works offline: every page, the Top 100 data and the optimizer's Python engine. Browsers
that support it offer to install the site as an app (the manifest is `manifest.webmanifest`).

How it works (`sw.js`, registered by `js/pwa.js` a moment after the page has loaded):

- **Pages, scripts, styles, the Python files:** network first. Every load asks the server whether the file changed
  (a cheap check), so a new deploy shows on the next load. The saved copy is used only when the network fails.
- **data/\*.json:** stale-while-revalidate. The saved copy comes at once and is refreshed in the background. When
  the refreshed copy differs, the page shows *Newer data is available. Reload*. Right after a deploy that changed a
  page or script, data is fetched first once, so new scripts never get old data.
- **The Pyodide runtime** (about 10 MB from the CDN): saved once the engine has loaded, then used from the cache.
- **Google Fonts:** saved too, so the text keeps its fonts offline.

When a new version is deployed while a page is open, the page shows *A new version of this site is available* with
*Reload* and *Later*. `VERSION` in `sw.js` names the caches. `python3 tools/build_sw_version.py` sets it from the
site files; a new value makes browsers install the new worker, which drops the old caches. This step is optional:
pages stay fresh without it. `tools/test_pwa.js` checks the worker in node with a fake browser.

## Load speed

Measured with Playwright on a throttled line (20 Mbit/s, 60 ms), first visit (after: the mean of two runs). Time to
interactive = the later of the page's last own request and the end of its last long task. The optimizer's engine is
ready after about 4.7 s on a first visit either way (it is a 10 MB download):

| Page | First paint before / after | Interactive before / after | Repeat visit (from the service worker) |
|---|---|---|---|
| Optimizer | 660 / 396 ms | 1.70 / 1.26 s | 0.61 s, engine ready after 3.2 s |
| Top 100 | 424 / 388 ms | 1.11 / 0.94 s | 0.52 s |
| Ship vs ship | 452 / 284 ms | 2.04 / 1.78 s | 1.30 s |
| Layout editor | 508 / 332 ms | 1.26 / 0.94 s | 0.66 s |

What changed: the Google Fonts stylesheet no longer blocks the first paint; each page preloads the data it needs at
once (`<link rel="preload" as="fetch">`), so it downloads while the scripts load; the optimizer and the editor start
the 10 MB engine download only after the page's own data is in; on a repeat visit everything comes from the service
worker (only small "did it change?" checks go out). Big data stays per tab on the Top 100 page (loaded when the tab is
opened). No file is fetched twice on any page. Sizes are before compression; GitHub Pages sends JSON compressed.

## Accessibility

- Every control is reachable with the keyboard and shows a gold focus ring. On the optimizer page the room list of
  *Why is this room here?* does what clicking the picture does.
- Every input has a label tied to it (screen readers read the label with the field).
- Text contrast is at least 4.5:1 (3:1 for large text) in the dark and the light theme. Faded cells in the Room pairs table keep
  their numbers readable (a dark layer dims the colour, not the text).
- With *reduce motion* set in the system, animations and transitions are off, and scripted smooth scrolling jumps.
- `node tools/check_a11y.js http://127.0.0.1:8000/` (needs Playwright) checks all four pages on desktop and phone, in
  the dark and the light theme (`--theme light` or `--theme dark` for one):
  contrast of every visible text against its background, controls without a name, controls Tab cannot reach, and a
  visible focus ring on every control Tab reaches.

## Run locally

Browsers block `fetch` from `file://`, so serve the folder:

```
cd ship-optimizer-site
python3 -m http.server 8000
```

Open http://localhost:8000

## Running the tests

One command runs every check: the syntax of every script (`node --check`), that `sw.js` VERSION is up to date,
that no function is left unused, and every `tools/test_*.py` (with `PYTHONHASHSEED=0`) and `tools/test_*.js`.
It needs only `python3` and `node` (18 or newer).

```
python3 tools/run_tests.py              # everything, 4 at a time (about 70 s)
python3 tools/run_tests.py --fast       # skip the slow tests (a few seconds)
python3 tools/run_tests.py --only share # only the checks whose name contains "share"
python3 tools/run_tests.py --jobs 1 -v  # one at a time, with every check's output
python3 tools/run_tests.py --list       # the checks, the slow ones marked
```

It prints one line per check as it ends, then a table with each check's result and time. A failing check's last
output lines come under the table. The exit code is 1 when a check failed.

If the `sw-version` check fails, run `python3 tools/build_sw_version.py` after changing site files. If `unused`
fails, `python3 tools/find_unused.py` lists the functions nothing calls: remove them, or mark one you keep on
purpose with a `keep: unused` comment on its line.

Two checks run in a real browser and need Playwright (`npm install playwright`, then `npx playwright install chromium`):

```
node tools/smoke_pages.js                     # serves the site itself, loads the four pages on desktop and phone
node tools/smoke_pages.js --pyodide-local node_modules/pyodide/   # without access to the Pyodide CDN
node tools/smoke_pages.js --shots shots/      # also save a screenshot of each page
python3 -m http.server 8000 --bind 127.0.0.1 &
node tools/check_a11y.js http://127.0.0.1:8000/   # contrast, control names, keyboard, focus rings
```

The smoke test fails on any console error, uncaught error or failed request to the site. On the optimizer page
it waits for the engine to load and runs a 5-second search; on the Top 100 page it opens every section tab.
`--pyodide-local DIR` answers the Pyodide CDN from a local copy (the `pyodide` npm package has the files).

On GitHub, `.github/workflows/tests.yml` runs `tools/run_tests.py`, the smoke test and the accessibility check on
every pull request and every push to `main`. The smoke test's screenshots are saved with the run.

## Publish on GitHub Pages

1. Create a repository, then push this folder's contents to the repo root (so `index.html` is at the top level).
2. Repo **Settings > Pages > Build and deployment > Source: Deploy from a branch**, branch `main`, folder `/ (root)`.
3. After a minute the site is live at `https://<your-username>.github.io/<repo-name>/`.

## Notes

- The search runs one Python runtime per CPU core (*Search > CPU cores to use*, 0 = automatic). With
  restarts at 0 it runs in 45-second rounds; after each round every core continues from the best layouts
  of all cores. Use the time limit or Stop; the best layouts found so far stay on screen.
- The best layouts are saved in your browser. Tick *Continue from the best layouts of earlier searches* to
  pick up where you left off (saved layouts that no longer fit your hull or room list are skipped).
- Settings are remembered in your browser (localStorage).
- Pyodide is loaded from the jsDelivr CDN, pinned to v0.26.4 in `js/worker.js`.
  If you change that version, change `PYODIDE` in `sw.js` too (the runtime cache is named after it).
- The worker answers three messages: `start` (a search, `web_driver.run`), `score` (one given layout,
  `web_driver.score_layout`, answered with `scored`) and `edits` (`web_driver.suggest_edits`, answered with `edits`:
  `checked`, `total`, `elapsed` this call, `elapsed_total` all calls for that layout, `resumed`);
  the two layout tools carry an `id` and run in a worker of their own, apart from the search.
- `data/top_page.json` is written by `tools/analyze_top.py` (`write_page_data`, at the end of a run, or alone with
  `--page-data`) and by `tools/benchmark_top.py --into` (the benchmark totals).
