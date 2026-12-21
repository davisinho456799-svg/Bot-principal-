import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const hour = 3600000;
const sha = /^[0-9a-f]{40}$/;
const id = /^[1-9][0-9]{0,15}$/;
const time = n => Number.isSafeInteger(n) && n > 0;
const hours = h => Number.isInteger(h) && h >= 3 && h <= 72;
const liveStep = "Consultar uma listagem pública";
const fields = ["TOOMICS_APPROVED_SHA", "TOOMICS_CLEAR_UNTIL", "TOOMICS_INTERVAL_HOURS",
  "TOOMICS_REVIEWED_RUN", "TOOMICS_PAUSE_UNTIL", "TOOMICS_PERIODIC"];
const ensure = ok => { if (!ok) throw Error("Autorização ou histórico insuficiente"); };

function configured(env, now) {
  const scheduled = env.GITHUB_EVENT_NAME === "schedule";
  const interval = Number(env.TOOMICS_INTERVAL_HOURS || "3");
  const pause = env.TOOMICS_PAUSE_UNTIL ? Date.parse(env.TOOMICS_PAUSE_UNTIL) : 0;
  return env.GITHUB_ACTIONS === "true" && env.GITHUB_RUN_ATTEMPT === "1" &&
    id.test(env.GITHUB_RUN_ID) && id.test(env.GITHUB_RUN_NUMBER) &&
    sha.test(env.GITHUB_SHA) && env.TOOMICS_APPROVED_SHA === env.GITHUB_SHA &&
    ["push","workflow_dispatch","schedule"].includes(env.GITHUB_EVENT_NAME) &&
    (!scheduled || env.TOOMICS_PERIODIC === "true") &&
    hours(interval) && Date.parse(env.TOOMICS_CLEAR_UNTIL) > now && pause <= now;
}

// Enumerate consecutive run numbers, including skipped runs. Never treat a missing
// run, an expired artifact, or a cancelled upload as a clean first start.
export async function predecessor(env, read, expected) {
  ensure(env.GITHUB_RUN_ATTEMPT === "1" && id.test(env.GITHUB_RUN_ID));
  const current = await read("runs/" + env.GITHUB_RUN_ID);
  ensure(current.status === "in_progress" && String(current.id) === env.GITHUB_RUN_ID &&
    String(current.run_number) === env.GITHUB_RUN_NUMBER && current.run_attempt === 1 &&
    current.head_sha === env.GITHUB_SHA && current.event === env.GITHUB_EVENT_NAME &&
    current.path === ".github/workflows/toomics-public.yml" &&
    Number.isSafeInteger(current.workflow_id) && current.workflow_id > 0);
  const history = await read("workflows/" + current.workflow_id + "/runs?per_page=100");
  let runs = history.workflow_runs;
  ensure(Array.isArray(runs) && runs.some(r => r.id === current.id && r.run_number === current.run_number));
  ensure(!runs.some(r => r.id !== current.id && (r.status === "in_progress" ||
    (r.run_number > current.run_number && r.status === "completed" && r.conclusion !== "skipped"))));
  let page = 1;
  for (let n = current.run_number - 1; n > 0; n--) {
    if (!runs.some(r => r.run_number === n) && runs.length === 100) {
      const more = await read("workflows/" + current.workflow_id + "/runs?per_page=100&page=" + (++page));
      runs = more.workflow_runs;
      ensure(Array.isArray(runs) && runs.every(r => r.status === "completed"));
    }
    const matching = runs.filter(r => r.run_number === n);
    ensure(matching.length === 1);
    const run = matching[0];
    ensure(run?.status === "completed" && Number.isSafeInteger(run.id) && run.id > 0);
    if (run.conclusion === "skipped" && run.run_attempt === 1) continue;
    const { jobs } = await read("runs/" + run.id + "/attempts/1/jobs?per_page=10");
    const job = jobs?.find(j => j.name === "toomics-listing");
    ensure(job);
    if (job.conclusion === "skipped") continue;
    const step = job.steps?.find(s => s.name === liveStep);
    ensure(step?.status === "completed");
    const notSent = job.steps.some(s => s.name === "Sem consulta externa" && s.conclusion === "success");
    if (step.conclusion === "skipped" || (notSent && step.conclusion === "failure")) continue;
    if (expected) {
      ensure(expected.sha === run.head_sha);
      // Independent server clock bounds the query. Never infer Retry-After
      // from completion time or permit missing state based on elapsed time.
      const start = Date.parse(step.started_at), end = Date.parse(step.completed_at);
      ensure(time(start) && time(end) && start <= end &&
        expected.lastQuery >= start - 60000 && expected.lastQuery <= end + 60000);
      ensure(Date.now() >= end + Math.max(expected.intervalHours,
        Number(env.TOOMICS_INTERVAL_HOURS || "3")) * hour);
      ensure(step.conclusion === "success" || expected.requiresReview);
    }
    return String(run.id);
  }
  return "0";
}

// Require the exact artifact from the last possible query. Never search
// backwards for a more convenient checkpoint when that artifact is gone.
export async function locateState(env, read) {
  const previous = await predecessor(env, read);
  if (previous === "0") return previous;
  const name = "toomics-state-" + previous;
  const response = await read("runs/" + previous + "/artifacts?name=" + name);
  ensure(response.total_count === 1 && response.artifacts?.length === 1);
  const [artifact] = response.artifacts;
  ensure(artifact.name === name && artifact.expired === false &&
    Date.parse(artifact.expires_at) > Date.now() && artifact.size_in_bytes > 0 &&
    String(artifact.workflow_run?.id) === previous);
  return previous;
}

export function validState(s, previous) {
  return s?.version === 1 && s.toonId === "7189" && id.test(previous) && s.runId === previous &&
    sha.test(s.sha) && time(s.lastQuery) && hours(s.intervalHours) &&
    (s.retryAt === null || time(s.retryAt)) && typeof s.refused === "boolean" &&
    typeof s.requiresReview === "boolean" && (!s.refused || s.requiresReview) &&
    (s.reviewedRun === null || id.test(s.reviewedRun)) &&
    time(s.nextAllowed) && s.nextAllowed >= Math.max(s.lastQuery + s.intervalHours*hour, s.retryAt ?? 0);
}

export function allowed(env, previous, state, now = Date.now()) {
  if (!configured(env, now)) return false;
  if (previous === "0") return state === null && env.GITHUB_EVENT_NAME !== "schedule";
  if (!validState(state, previous) || previous === env.GITHUB_RUN_ID) return false;
  const deadline = Math.max(state.nextAllowed, state.retryAt ?? 0,
    state.lastQuery + Number(env.TOOMICS_INTERVAL_HOURS || "3") * hour);
  if (now < deadline) return false;
  if (state.requiresReview) return env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.TOOMICS_REVIEWED_RUN === state.runId;
  return env.GITHUB_EVENT_NAME !== "schedule" || state.sha === env.GITHUB_SHA;
}

export function nextState(env, previousState, report, lastQuery) {
  const intervalHours = Number(env.TOOMICS_INTERVAL_HOURS || "3");
  const retryAt = report.retryAt ?? null;
  const refused = ["refused","restricted"].includes(report.result);
  return {
    version: 1, toonId: "7189", runId: env.GITHUB_RUN_ID, sha: env.GITHUB_SHA,
    lastQuery, intervalHours, retryAt, refused, requiresReview: report.result !== "listing",
    nextAllowed: Math.max(lastQuery + intervalHours * hour, retryAt ?? 0),
    reviewedRun: previousState?.requiresReview ? previousState.runId : previousState?.reviewedRun ?? null,
  };
}

export function githubReader(env, token) {
  return async path => {
    ensure(token && env.GITHUB_REPOSITORY === "davisinho456799-svg/Bot-principal-");
    const response = await fetch("https://api.github.com/repos/" + env.GITHUB_REPOSITORY + "/actions/" + path, {
      redirect:"error", signal:AbortSignal.timeout(8000), headers:{Authorization:"Bearer " + token},
    });
    ensure(response.ok);
    return response.json();
  };
}

export function loadState(env) {
  if (env.PREVIOUS === "0") return null;
  const state = JSON.parse(readFileSync(env.RUNNER_TEMP + "/previous-toomics/state.json", "utf8"));
  ensure(validState(state, env.PREVIOUS));
  return state;
}

// Check the current repository variables, not only the snapshot taken when queued.
export async function authorize(env, read, policy, state, clock = Date.now) {
  ensure(env.PROBE_APPROVED === "true" && env.APPROVED_RUN === env.GITHUB_RUN_ID &&
    env.GITHUB_RUN_ATTEMPT === "1" && env.PREVIOUS === await predecessor(env, read, state));
  const values = await policy("variables?per_page=100");
  ensure(Array.isArray(values.variables) && values.total_count === values.variables.length);
  for (const name of fields) {
    const live = values.variables.find(v => v.name === name)?.value ?? "";
    ensure(live === (env[name] ?? ""));
  }
  // A retained, operator-verified checkpoint can only restrict a run.
  // It never supplies authorization or replaces missing primary evidence.
  const backup = values.variables.find(v => v.name === "TOOMICS_STATE_BACKUP");
  if (backup) {
    const saved = JSON.parse(backup.value);
    ensure(state && validState(saved, saved.runId) && saved.lastQuery <= state.lastQuery);
    if (saved.runId === state.runId) {
      ensure(saved.sha === state.sha && saved.lastQuery === state.lastQuery &&
        saved.nextAllowed === state.nextAllowed && saved.retryAt === state.retryAt &&
        saved.refused === state.refused && saved.requiresReview === state.requiresReview &&
        saved.intervalHours === state.intervalHours);
    } else {
      ensure(saved.nextAllowed <= state.lastQuery && saved.lastQuery < state.lastQuery);
    }
  }
  ensure(allowed(env, env.PREVIOUS, state, clock()));
}

// Claim before the first await, so two callers cannot both pass locally.
export function singleRequest(env, read, policy, state, send, clock = Date.now) {
  let claimed = false;
  let started = null;
  return {
    get started() { return started; },
    async request(url, options) {
      ensure(!claimed);
      claimed = true;
      await authorize(env, read, policy, state, clock);
      const now = clock();
      ensure(allowed(env, env.PREVIOUS, state, now));
      started = now;
      return send(url, {...options, signal: AbortSignal.timeout(15000)});
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  try {
    if (process.argv[2] === "locate") {
      const previous = await locateState(env, githubReader(env, env.GH_TOKEN));
      appendFileSync(env.GITHUB_OUTPUT, "previous=" + previous + "\n");
    } else {
      const ok = allowed(env, env.PREVIOUS, loadState(env));
      appendFileSync(env.GITHUB_OUTPUT, "run=" + ok + "\napproved_run=" + env.GITHUB_RUN_ID + "\n");
      if (!ok) console.log("Consulta suspensa por autorização, intervalo ou pausa.");
    }
  } catch {
    console.error("Histórico ou autorização indisponível. Consulta bloqueada.");
    process.exitCode = 1;
  }
}
