import { appendFileSync, writeFileSync } from "node:fs";
import { singleRequest, githubReader, loadState, nextState } from "./gate.mjs";

const env = process.env;
const secretBaseline = env.CHAPTER_SECRET;
delete env.CHAPTER_SECRET;
const read = githubReader(env, env.GH_TOKEN);
const policy = githubReader(env, env.TOOMICS_POLICY_READER);
delete env.GH_TOKEN;
delete env.TOOMICS_POLICY_READER;

try {
  const { register } = await import("tsx/esm/api");
  register();
  const { probe, summary } = await import("./probe.mjs");
  const state = loadState(env);
  const lock = singleRequest(env, read, policy, state, fetch);
  const listing = await probe({baseline: env.TOOMICS_LAST_CHAPTER, secretBaseline, requireBaseline: env.EXPORT_RESULTS === "true", request: lock.request});
  const report = summary(listing);
  if (lock.started === null) {
    appendFileSync(env.GITHUB_OUTPUT, "not_sent=true\n");
    throw Error();
  }
  const record = nextState(env, state, report, lock.started);
  writeFileSync(env.RUNNER_TEMP + "/toomics-state/state.json", JSON.stringify(record), {flag:"wx",mode:0o600});
  const line = JSON.stringify(report);
  console.log(line);
  appendFileSync(env.GITHUB_STEP_SUMMARY, "### Toomics — diagnóstico HTTP público\n\n    " + line + "\n\n    " + JSON.stringify(record) + "\n");
  if (report.result !== "listing") process.exitCode = 1;
  if (report.result === "listing" && env.EXPORT_RESULTS === "true" && env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    const { select } = await import("./result.mjs");
    const payload = select(listing);
    if (payload) {
      const current = await read("runs/" + env.GITHUB_RUN_ID);
      if (current.head_sha !== env.GITHUB_SHA || current.run_attempt !== 1 || !Number.isSafeInteger(current.workflow_id)) throw Error();
      writeFileSync(env.RUNNER_TEMP + "/pending-result.json",JSON.stringify(payload),{flag:"wx",mode:0o600});
      appendFileSync(env.GITHUB_OUTPUT,"workflow_id=" + current.workflow_id + "\n");
    }
  }
} catch {
  // No artifact after a potentially started probe blocks subsequent runs.
  console.error("Consulta bloqueada ou estado indisponível. Revisão necessária.");
  process.exitCode = 1;
}
