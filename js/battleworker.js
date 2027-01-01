"use strict";
// Worker for the Ship vs ship page's long runs (tournament, loadout tuner, sensitivity: js/battlelab.js), so the
// page stays responsive. Messages in:
//   {type: "init", rooms, powerRatio}        the game's room data (data/rooms.json) and the top-100 power ratio
//   {type: "ships", job, ships, epa}         the model ships of a job (built by the page) and edges per armor tile
//   {type: "task", job, tid, task, consts}   one task (BattleTune.runTask), run with these assumption values
// out: {type: "ready"}, {type: "done", job, tid, out}, {type: "error", job, tid, message}
importScripts("battle.js", "battletour.js", "battletune.js");
let ships = [], epa = 2, job = null;
self.onmessage = (e) => {
  const m = e.data || {};
  try {
    if (m.type === "init") {
      BattleModel.setup(m.rooms, { recommend: { power_ratio: m.powerRatio } });
      self.postMessage({ type: "ready" });
    } else if (m.type === "ships") {
      ships = m.ships; epa = m.epa || 2; job = m.job;
    } else if (m.type === "task") {
      if (m.job !== job) throw new Error("the ships of this job were not sent");
      const out = BattleTune.withConsts(m.consts, () => BattleTune.runTask(ships, epa, m.task));
      self.postMessage({ type: "done", job: m.job, tid: m.tid, out });
    }
  } catch (err) {
    self.postMessage({ type: "error", job: m.job, tid: m.tid, message: String((err && err.message) || err) });
  }
};
