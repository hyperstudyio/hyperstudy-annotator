<script lang="ts">
  // Run the perception pipeline on a video and import the bundle it makes: the pipeline the app installs from PyPI
  // (checked once it is installed; Start run waits while a new version is set up), a video, the features to run from the pipeline's full graph (what they need comes along),
  // the plan (where each step runs, what is cached, what it costs, each step's details and settings: what it downloads
  // and what it sends off), then the run, step by step. Turning on a feature that sends data to a cloud API is the
  // choice to send it; such features start off. A pipeline with no full graph offers its graphs instead.
  // Run on: this Mac (each step's place chosen on its row), or a lab server or a RunPod pod made for the run that
  // coordinates the whole run (`perception remote run`): every step there, so it goes on with this Mac asleep or the app
  // closed; starting it is the consent for the machine to hold the video and what every step makes, said beside Start
  // run (a pod: also what it reserves, and once the run is back, that it was deleted). Another machine is offered, here
  // and in a step's menu, only once its Test passes, asked each time the machines are loaded. The runs started there that are not
  // in the library yet are listed under the video: one still running can be shown again, one that has ended is fetched
  // and imported (Rust: remote_runs), and one that failed says why until put away.
  import { untrack } from 'svelte';
  import { latestOnly } from '@hyperstudyio/annotator';
  import { openExternal } from '../desktopLinks';
  import type { RunStatus } from './Rail.svelte';
  import { defaultsFor, loadDefaults, withDefaults } from '../stepDefaults';
  import { MOST, loadApiLimit } from '../apiLimit';
  import type { SettingsSection } from './Settings.svelte';
  import { upToCent, blockers, canPick, choiceLabel, consentFor, dest, keepChoices, mustTurnOnFirst, placeTick, machineCost, unagreed, defaultFeatures, duration, FULL_GRAPH, foldRun, picked, placeLabel, placeName, placesFor,
    featureOf, featureRows, givesOf, featureState, neededFeature, oncePerModel, stepsOf, tick, tickFeature, untickFeature, withMoves, settingsFor, spendingCap, apiCost, totalEstimate, tooOld, machineTitle, POD, type CliKeys, type RemotePlan, type RemoteRun, type KeyStatus, type CloudStatus, type Host, type Places, type Doctor, type GraphPreset, type PipelineApi, type PipelineMessage, type Plan, type PlanNode, type SetupStatus, type SetupStep, type Settings, type Ticked } from '../pipeline';

  let { api, visible = true, configBusy = null, onsettings, onnew, onopen, onstatus }: {
    api: PipelineApi;
    /** the page is on screen (it stays mounted while hidden, so a run goes on) */
    visible?: boolean;
    /** a key, server or the cloud being changed in Settings (what, said in the footer): Start run waits for it */
    configBusy?: string | null;
    /** keys and machines are set in Settings, not here: open it at that part */
    onsettings?: (section: SettingsSection) => void;
    /** start over, after a run has ended */
    onnew: () => void;
    onopen: (bundleId: string) => void;
    /** the run as the rail shows it: how far along, then how it ended (null: none started) */
    onstatus?: (run: RunStatus | null) => void;
  } = $props();

  // the setup state the pipeline was last asked what it has in: asked again when that changes and nothing loaded (an
  // install that failed, then succeeded on Try again), never twice in one state (a load that fails does not loop)
  let askedIn: string | null = null;
  let setup = $state<SetupStatus | null>(null);
  let doctor = $state<Doctor | null>(null);
  // other machines steps can run on (null: this pipeline predates them, perception #15/#16)
  let hosts = $state<Host[] | null>(null);
  let cloud = $state<CloudStatus | null>(null);
  let machinesError = $state<string | null>(null);
  let olderPipeline = $state(false);   // it does not know `hosts` or `cloud`
  // the keys the app keeps (in the keychain: whether each is stored, never its value), and where the CLI finds keys on
  // its own (null: a pipeline from before `perception keys`)
  let keys = $state<KeyStatus[]>([]);
  let cliKeys = $state<CliKeys | null>(null);
  let keysError = $state<string | null>(null);
  let graphs = $state<GraphPreset[]>([]);
  let graph = $state<string | null>(null);
  let video = $state<string | null>(null);
  let plan = $state<Plan | null>(null);
  let places = $state<Places>({});   // nodes the user moved to another place they can run here
  let wanted = $state<Set<string> | null>(null);   // the features on (null: the first plan's defaults)
  let ticked = $state<Ticked>({});   // the ones the user turned on themselves, with what they sent then: all they may send
  let settings = $state<Settings>({});   // settings the user chose for this run: node -> key -> value
  // the defaults chosen in Settings > Models for the plan's steps, apart from this run's choices: found again from each
  // plan, so a default changed in Settings is what the next plan and run take
  let fromDefaults = $state<Settings>({});
  let open = $state<string | null>(null);   // the step whose details show
  let msgs = $state.raw<PipelineMessage[]>([]);
  let arrived = $state.raw<number[]>([]);   // when each message came: a step's progress is its time running against its estimate
  let now = $state(Date.now());
  let started = $state(false);
  let error = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let stop: (() => void) | null = null;
  // the lab server a whole run is coordinated on (null: this Mac), what it would hold and why it would not start there
  let runOn = $state<string | null>(null);
  const runOnTitle = $derived(runOn ? machineTitle(runOn) : '');
  let remote = $state<RemotePlan | null>(null);
  let remoteError = $state<string | null>(null);
  // the runs started on lab servers that are not in the library, and those imported since this page was opened
  let remoteRuns = $state<RemoteRun[]>([]);
  let imported = $state<{ run: string; host: string; video: string; bundle: string }[]>([]);

  // a run shown again that was of the whole graph (its record lists no steps): every step, not the ones on to begin with
  let whole = $state(false);
  const pick = $derived(plan ? picked(plan, wanted ?? (whole ? new Set(plan.nodes.map((n) => n.id)) : defaultFeatures(plan))) : { chosen: [], neededBy: {}, only: null });
  // the plan of what will run: the features on and what they need (time, cost, consent and blockers count only these)
  const active = $derived(plan ? { ...plan, nodes: plan.nodes.filter((n) => pick.chosen.includes(n.id)) } : null);
  function toggle(id: string, on: boolean) {
    const next = new Set(wanted ?? (plan ? defaultFeatures(plan) : []));
    if (on) next.add(id); else next.delete(id);   // what it needs comes along, and goes when nothing else needs it
    wanted = next;
    // a feature in several steps (objects: its names, its tracks, itself) is turned on, and agreed to, as one
    if (!plan) return;
    const rest = untickFeature(plan, ticked, id, on ? [] : Object.keys(places));
    ticked = on ? { ...rest, ...tickFeature(plan, id) } : rest;
  }
  const view = $derived(foldRun(active?.nodes.map((n) => n.id) ?? [], msgs));
  const done = $derived(!!view.imported || !!view.problems.length || (view.status !== null && view.status !== 'succeeded'));
  let planning = $state(false);   // a newer plan is on its way: the one on screen is not what would run
  // a plan of the choices failed: the plan on screen stays, with its menus to choose again, but it is not of what is
  // chosen now, so Start run waits for one that is. Nothing chosen is put back: the menus show what is chosen
  let stale = $state(false);
  // a step as people know it: by its feature, when it is one of a feature's steps
  const titleOf = (id: string) => { const n = plan?.nodes.find((x) => x.id === (plan ? featureOf(plan, id) : id)); return n ? title(n) : id; };
  const titlesOf = (ids: string[]) => [...new Set(ids.map(titleOf))];
  // On a lab server: what it would hold and why it would not start there, asked again with each change of what would
  // run. A run whose steps need keys the server may not hold says so with the way to allow it (keysHeld); the rest of
  // its reasons as the pipeline gives them (the local plan's are this Mac's, and do not apply)
  const newestRemote = latestOnly();
  // This run's limit for its API steps, when the user raised it above the graph's: a pod run's are estimated from the
  // video's length before there are shots or utterances to count, which a long video takes past the graph's. Theirs for
  // what is chosen now: another video, graph, machine or set of steps starts from the graph's again
  let apiLimit = $state<number | null>(null);
  // the limit kept in Settings > Models (null: the graph's own), read again each time this page comes back on screen
  let keptLimit = $state(loadApiLimit());
  // (a limit changed there is the one meant now: a raise made before it is gone)
  $effect(() => { if (visible) untrack(() => { const now = loadApiLimit(); if (now !== keptLimit) { keptLimit = now; apiLimit = null; } }); });
  // (none of it with a pipeline whose plan does not say the graph's cap: it could not be sent one, spendingCap)
  const limit = $derived(active && active.max_cost_usd == null ? null : apiLimit ?? keptLimit);
  const chosenNow = $derived(JSON.stringify([video, graph, runOn, pick.chosen]));
  $effect(() => { void chosenNow; untrack(() => (apiLimit = null)); });
  $effect(() => {
    const host = runOn, g = graph, v = video, only = pick.only, cap = active ? spendingCap(active, pick.chosen, limit) : null;
    const set = settingsFor(withDefaults(fromDefaults, settings), pick.chosen);
    remote = null; remoteError = null;
    if (!host || !g || !v || !plan || started || planning) return;
    untrack(() => newestRemote(api.remotePlan(g, v, host, only, set, cap), (r) => (remote = r), (e) => (remoteError = tooOld(e, runOn === POD ? 'run on RunPod' : 'run on a lab server'))));
  });
  const keysHeld = $derived(!!remote && !remote.keys_allowed && Object.keys(remote.keys).length > 0);
  const keyNeeders = $derived(remote ? titlesOf([...new Set(Object.values(remote.keys).flat())].filter((id) => pick.chosen.includes(id))) : []);
  // a pod run whose API steps are estimated above their limit: said here with the way to raise it (the pipeline's own
  // words name a command-line flag)
  // (only of the pod's own plan while RunPod is what is chosen: a plan that comes back late, after another machine
  // was chosen, raises nothing)
  const overApi = $derived(!started && runOn === POD && remote?.host === POD && !remote.ok && remote.pod
    && remote.pod.api_usd > remote.pod.api_cap_usd ? remote.pod : null);
  // The API steps above their limit, on any machine: a pod's by its own estimate; elsewhere this plan's, against the
  // user's limit when there is one (the pipeline would refuse the run once started, in its own words; the graph's own
  // cap is held by the pipeline as before). Start run waits until it is raised
  // (held in whole cents, as the raise is made: 0.1 + 0.2 is not above a limit of 0.30)
  const over = $derived(overApi ? { usd: overApi.api_usd, limit: Math.max(overApi.api_cap_usd, 0) }
    : !started && active && runOn !== POD && limit != null && upToCent(apiCost(active, pick.chosen)) > limit ? { usd: apiCost(active, pick.chosen), limit } : null);
  const remoteWhy = $derived(remoteError ? [`could not check ${runOnTitle}: ${remoteError}`]
    : (remote?.problems ?? []).filter((p) => !(keysHeld && /may not hold your keys/.test(p)) && !(over && /max-cost-usd/.test(p))));
  // what blocks a run: the plan's own problems, and a step that would send data off beyond what the user agreed to
  const why = $derived(active && !started ? runOn ? remoteWhy : [...blockers(active), ...(canPick(active) ? titlesOf(unagreed(active, ticked)).map((t) =>
    `${t} would send data off this machine that it was not turned on to send: turn it on yourself`) : [])] : []);
  // Start run is held for exactly the reasons the footer gives (and while there is nothing yet to run)
  const settingUp = $derived(setup?.state === 'installing' || setup?.state === 'running');   // Start run waits for it
  const canRun = $derived(!!active && active.nodes.length > 0 && !!graph && !!video && !why.length && !started && !planning && !stale && !configBusy && !settingUp && !over
    && (!runOn || (!!remote?.ok && !keysHeld)));
  // when each step started (its latest attempt) and finished, by the clock here
  const ran = $derived.by(() => {
    const out: Record<string, { from: number; to: number | null }> = {};
    msgs.forEach((m, i) => {
      if (m.type !== 'event' || !m.node) return;
      if (m.kind === 'task.started') out[m.node] = { from: arrived[i], to: null };
      else if (['task.succeeded', 'task.failed', 'task.canceled'].includes(m.kind) && out[m.node]) out[m.node].to = arrived[i];
    });
    return out;
  });
  $effect(() => {   // the clock running steps fill against
    if (!started || done) return;
    const t = setInterval(() => (now = Date.now()), 500);
    return () => clearInterval(t);
  });
  /** How far along a step is, 0 to 1: done is full; a running step is its time so far over its estimate (held short of
   *  full until it finishes); null when it runs with no estimate to measure against. */
  function progress(n: PlanNode, state: string): number | null {
    if (n.cached || state === 'succeeded' || state === 'cached') return 1;
    const r = ran[n.id];
    if (!r) return 0;
    if (n.estimate_s == null) return r.to === null ? null : 0;
    return Math.min(((r.to ?? now) - r.from) / 1000 / n.estimate_s, r.to === null ? 0.95 : 1);
  }
  $effect(() => {
    const states = Object.values(view.nodes).map((n) => n.state);
    onstatus?.(!started ? null : { state: view.imported ? 'imported' : done ? 'failed' : 'running',
      fraction: states.length ? states.filter((x) => x === 'succeeded' || x === 'cached').length / states.length : 0 });
  });
  // Back on this page after Settings, where keys and machines may have changed: what the steps are offered changes with
  // them, so load them again and plan again (keeping the choices). The first showing has just loaded them.
  let shown = false;
  $effect(() => {
    if (!visible) return;
    if (!shown) { shown = true; return; }
    untrack(() => { revisit(); });
  });
  // a change in Settings that was still under way when this page came back: what it left is loaded once it is done
  let waited = false;
  $effect(() => {
    if (configBusy) { waited = true; return; }
    if (waited && untrack(() => visible)) { waited = false; untrack(() => { revisit(); }); }
  });
  const revisit = async () => {
    loadRemoteRuns();
    const [h, c] = await Promise.allSettled([api.hosts(), api.cloud()]);
    await loadKeys();
    await machinesChanged({ hosts: h.status === 'fulfilled' ? h.value : undefined, cloud: c.status === 'fulfilled' ? c.value : undefined });
  };

  async function step(label: string, f: () => Promise<void>) {
    busy = label; error = null;
    try { await f(); } catch (e) { error = String(e); } finally { busy = null; }
  }
  const loadPipeline = () => step('Checking the pipeline…', async () => {
    [doctor, graphs] = await Promise.all([api.doctor(), api.graphs()]);
    loadRemoteRuns();
    await Promise.all([loadMachines(), loadKeys()]);
    if (graphs.some((g) => g.file === FULL_GRAPH)) graph = FULL_GRAPH;   // features are picked from it
  });
  // nothing can answer while the pipeline is being installed: asked once it is (or a checkout runs: no setup)
  $effect(() => {
    const s = setup?.state;
    if (!s || s === 'installing' || (s === 'failed' && !setup!.installed) || doctor || s === askedIn) return;   // nothing installed: its failure says why
    askedIn = s;
    loadPipeline();
  });
  $effect(() => () => stop?.());
  $effect(() => {   // the setup's status, then each change to it (listening first: no change is missed)
    let off: (() => void) | null = null, gone = false;
    api.onSetup((s) => (setup = s)).then((f) => { if (gone) f(); else off = f; return api.setupStatus(); })
      .then((s) => { if (s && !gone && setup === null) setup = s; }).catch((e) => (error = String(e)));
    return () => { gone = true; off?.(); };
  });
  const retrySetup = () => step('Setting up the pipeline…', () => api.retrySetup());
  // the step a setup.step names, as the plan calls it (`uses` is the node's ref)
  const stepTitle = (s: SetupStep) => { const n = plan?.nodes.find((x) => x.uses === s.node); return n ? titleOf(n.id) : s.node ?? 'this machine'; };


  // a pipeline from before other machines does not know the commands (argparse: invalid choice): the row says so; any
  // other failure is said on the row as it is, with the machines last known kept
  const loadMachines = async () => {
    machinesError = null; olderPipeline = false;
    const [h, c] = await Promise.allSettled([api.hosts(), api.cloud()]);
    const older = (r: PromiseSettledResult<unknown>, cmd: string) => r.status === 'rejected' && new RegExp(`invalid choice: '${cmd}'`).test(String(r.reason));
    // each on its own: a pipeline can have lab servers (perception #15) before the cloud (#16)
    if (h.status === 'fulfilled') hosts = h.value;
    else if (older(h, 'hosts')) { hosts = null; olderPipeline = true; }
    if (c.status === 'fulfilled') cloud = c.value;
    else if (older(c, 'cloud')) cloud = null;
    machinesError = [h, c].filter((r) => r.status === 'rejected' && !older(r, 'hosts') && !older(r, 'cloud'))
      .map((r) => String((r as PromiseRejectedResult).reason)).join('; ') || null;
  };
  // the keychain's answer and the CLI's, each on its own. A pipeline from before `perception keys` does not know the
  // command (argparse: invalid choice), and has only the app's keys; any other failure is said on the row as it is
  const loadKeys = async () => {
    keysError = null;
    const [k, c] = await Promise.allSettled([api.keys(), api.cliKeys()]);
    if (k.status === 'fulfilled') keys = k.value;
    const olderCli = c.status === 'rejected' && /invalid choice: 'keys'/.test(String(c.reason));
    cliKeys = c.status === 'fulfilled' ? c.value : null;
    keysError = [k.status === 'rejected' ? `the keychain: ${k.reason}` : null,
                 c.status === 'rejected' && !olderCli ? `the pipeline's keys: ${c.reason}` : null].filter(Boolean).join('; ') || null;
  };
  // a key a step is missing, as Settings names it (the pipeline names it by its variable)
  const keyLabel = (k: string) => keys.find((x) => x.name === k)?.label ?? k;
  // a machine added or removed, the cloud turned on or off: the step menus change, so plan again (keeping the steps). A
  // step placed on a machine that is gone, or is now another machine (a name given a new address or folder), goes back
  // to this machine, and the agreement its place gave goes with it: choosing the machine again is a new choice.
  const machineId = (h: Host) => `${h.dest} ${h.root}`;
  const machinesChanged = async (now: { hosts?: Host[]; cloud?: CloudStatus }) => {
    const before = new Map((hosts ?? []).map((h) => [`ssh-${h.name}`, machineId(h)]));
    if (now.hosts) hosts = now.hosts;
    if (now.cloud) cloud = now.cloud;
    if (started) return;   // a run has its places already
    // Run on goes back to this Mac when its server is gone, or its name now leads to another machine (a new choice),
    // or RunPod is no longer set up
    if (runOn && (runOn === POD ? !cloud?.runpod?.enabled
      : !(hosts ?? []).some((h) => h.name === runOn && h.keys !== undefined && before.get(`ssh-${h.name}`) === machineId(h)))) runOn = null;
    // each place still offered: the same machine, with that accelerator (a check may find a GPU gone)
    const offered = (place: string) => {
      const [backend, accelerator] = place.split(':');
      if (backend === 'native' || backend === 'self') return true;
      if (backend === 'cloud') return !!cloud?.enabled;
      if (backend === 'runpod') return !!cloud?.runpod?.enabled;
      const h = (hosts ?? []).find((x) => `ssh-${x.name}` === backend);
      return !!h && before.get(backend) === machineId(h) && h.caps.accelerators.includes(accelerator);
    };
    dropPlaces(offered);
    await makePlan(true);
  };
  // the steps placed where `offered` says they can no longer go: back to this machine, and the agreement their place
  // gave with them. Whether any were.
  const dropPlaces = (offered: (place: string) => boolean) => {
    const gone = Object.entries(places).filter(([, p]) => !offered(p)).map(([n]) => n);
    if (gone.length) {
      places = Object.fromEntries(Object.entries(places).filter(([n]) => !gone.includes(n)));
      ticked = Object.fromEntries(Object.entries(ticked).filter(([n]) => !gone.includes(n)));
    }
    return gone.length > 0;
  };

  // Each other machine's Test, asked each time the machines are loaded: a server reached as adding it would (`hosts
  // probe`, which changes nothing), a cloud provider checked (`cloud check`). Kept under what it was of (a server's
  // address and folder), so a name that now leads elsewhere is not taken as tested; an earlier answer stands until the
  // new one comes. `ok`: true, or why not. A pipeline from before the tests offers its machines untested, as before.
  let tests = $state<Record<string, { of: string; ok: true | string }>>({});
  const testOf: Record<string, ReturnType<typeof latestOnly>> = {};
  const testedAs = (m: string) => m === POD ? (cloud?.runpod?.enabled ? m : null) : m === 'cloud' ? (cloud?.enabled ? m : null)
    : (() => { const h = (hosts ?? []).find((x) => `ssh-${x.name}` === m); return h ? machineId(h) : null; })();
  const usable = (m: string) => tests[m]?.ok === true && tests[m].of === testedAs(m);
  /** A place a step may be offered: this machine's, or one on another machine whose Test passed. */
  const usablePlace = (place: string) => { const b = place.split(':')[0]; return b === 'native' || b === 'self' || usable(b); };
  const sshOf = (h: Host) => ({ ...(h.user ? { user: h.user } : {}), ...(h.port ? { port: h.port } : {}), ...(h.identity ? { identity: h.identity } : {}) });
  const checked = async (r: Promise<{ ok: boolean; detail: string }>) => { const c = await r; if (!c.ok) throw new Error(c.detail); };
  $effect(() => {
    const h = hosts, c = cloud;
    untrack(() => {
      // each machine, what it was of, its Test, and the commands a pipeline from before that Test does not know
      type Asked = [string, string, () => Promise<unknown>, string];
      const asked: Asked[] = [
        ...(h ?? []).map((x): Asked => [`ssh-${x.name}`, machineId(x), () => api.probeHost(x.dest, sshOf(x)), 'probe|hosts']),
        ...(c?.runpod?.enabled ? [[POD, POD, () => checked(api.checkCloud('runpod')), 'check|cloud'] as Asked] : []),
        ...(c?.enabled ? [['cloud', 'cloud', () => checked(api.checkCloud('aws')), 'check|cloud'] as Asked] : []),
      ];
      // each machine's newest Test alone answers: an older, slower one (asked on an earlier load) never overwrites it
      for (const [m, of, test, unknown] of asked) {
        const said = test().then(() => true as const, (e) => new RegExp(`invalid choice: '(${unknown})'`).test(String(e)) ? true as const
          : String(e).replace(/^(Error: )?(the pipeline failed: )?/, '').replace(/\.$/, ''));
        (testOf[m] ??= latestOnly())(said, (ok) => {
          if (testedAs(m) !== of) return;   // removed, or added again elsewhere, while it was tested
          tests = { ...tests, [m]: { of, ok } };
          if (ok === true || started) return;
          // one that fails is not offered: Run on and the steps placed there go back to this Mac
          const away = runOn !== null && (runOn === POD ? m === POD : m === `ssh-${runOn}`);
          if (away) runOn = null;
          if (dropPlaces((p) => p.split(':')[0] !== m) || away) makePlan(true);
        }, () => {});
      }
    });
  });
  const titleOfMachine = (m: string) => m === POD ? 'RunPod' : m === 'cloud' ? 'AWS' : m.replace(/^ssh-/, '');
  // the machines set up in Settings whose Test failed just now: not offered, said once each
  const failing = $derived(Object.entries(tests).filter(([m, t]) => t.ok !== true && t.of === testedAs(m)).map(([m, t]) => ({ m, title: titleOfMachine(m), why: t.ok as string })));
  // another video: the features go back to their defaults, so turning on a step that sends data off for one video is
  // not the choice to send the next one's
  const chooseVideo = async () => { const v = await api.pickVideo(); if (v) { video = v; wanted = null; ticked = {}; await makePlan(); } };
  const chooseGraph = async (file: string) => { graph = file; places = {}; wanted = null; ticked = {}; settings = {}; fromDefaults = {}; open = null; await makePlan(); };
  // choosing another machine is the choice to send this step's inputs there (what the plan says it would send)
  const choosePlace = async (node: string, place: string) => {
    const agreed = plan && placeTick(plan.nodes.find((n) => n.id === node)!, place);
    if (agreed) ticked = { ...ticked, [node]: agreed };
    places = { ...places, [node]: place };
    await makePlan(true);
  };
  const chooseSetting = async (node: string, key: string, value: string) => { settings = { ...settings, [node]: { ...settings[node], [key]: value } }; await makePlan(true); };
  // no plan at all (another video, with a place or setting it cannot be planned with): planned again, if the user says
  // so, with each step's own place and settings
  const unchoose = async () => { places = {}; settings = {}; ticked = {}; await makePlan(); };
  const total = $derived(active ? totalEstimate(active) : null);
  const cost = $derived(active?.nodes.filter((n) => !n.cached).reduce((a, n) => a + n.cost_usd, 0) ?? 0);
  // Only the newest plan request may set the plan, so a slow one cannot show one graph while another would run.
  const newestPlan = latestOnly();
  // `keep`: a new place or setting replans the same steps, so the plan stays on screen (and the control just changed
  // keeps the keyboard) while Start run waits for the new one. If it cannot be planned, the plan on screen stays,
  // `stale`, so the step list and the menu to choose again stay
  const makePlan = async (keep = false) => {
    if (!keep) plan = null;
    error = null;
    if (!graph || !video) return;
    busy = 'Planning…'; planning = true;
    // the places this plan is asked for: a step the user moved there is theirs to have agreed to. A run on a lab server
    // has every step there: its plan is this Mac's, shown as on the server (onHost)
    const asked = runOn ? {} : places;
    newestPlan(api.plan(graph, video, asked, withDefaults(fromDefaults, settings)).then((p) => withMoves(p, asked)), (p) => {
        // the defaults chosen in Settings > Models, where this run has not chosen otherwise: planned again when they are
        // not the ones this plan had (the first plan, or a default changed in Settings since)
        const now = defaultsFor(p, settings, loadDefaults());
        if (JSON.stringify(now) !== JSON.stringify(fromDefaults)) {
          fromDefaults = now;
          makePlan(true);
          return;
        }
        plan = runOn ? onHost(p, runOn) : p; stale = false; busy = null; planning = false;
        if (!started) ({ wanted, ticked } = keepChoices(p, wanted ?? defaultFeatures(p), ticked, Object.keys(places)));   // a run shown again keeps what it ran
      },
      (e) => { if (keep && plan) stale = true; else { plan = null; stale = false; } error = String(e); busy = null; planning = false; });
  };
  const run = () => step('Starting…', async () => {
    started = true; msgs = []; arrived = []; now = Date.now();
    const on = (m: PipelineMessage) => { arrived = [...arrived, Date.now()]; msgs = [...msgs, m]; };
    const set = settingsFor(withDefaults(fromDefaults, settings), pick.chosen), cap = spendingCap(active!, pick.chosen, limit);
    try {
      stop = runOn ? await api.remoteRun(graph!, video!, runOn, remote!.uploads, consentFor(active!, ticked), pick.only, set, cap, runOn === POD ? remote!.pod?.reserved_usd ?? null : null, on)
        : await api.run(graph!, video!, consentFor(active!, ticked), placesFor(places, pick.chosen), pick.only, set, cap, on);
    }
    catch (e) { started = false; throw e; }   // not started after all: the dialog stays usable, with the reason
  });
  // Continue: a run that failed or was canceled is finished, its finished steps kept. Where it ran unless another
  // machine is chosen (Run on, which is open again): on this Mac it is the same run; elsewhere a new one, given them
  let finishOn = $state<string | null | undefined>(undefined);   // undefined: where it ran
  // (not while the run's pod is still to be deleted: the run is brought to this Mac on the way to that, and until
  // then nothing of it is here to continue, or to plan a continue from)
  const canContinue = $derived(started && done && !view.imported && !!view.run && !view.podUp && (view.status === 'failed' || view.status === 'canceled'));
  const target = $derived(finishOn === undefined ? runOn : finishOn);
  const shownOn = $derived(canContinue ? target : runOn);
  const pickRunOn = (host: string | null) => { if (canContinue) finishOn = host; else chooseRunOn(host); };
  let carried = $state<string | null>(null);   // the run the one on screen carries on, elsewhere: not listed beside it
  // what the other machine would hold, and why the run could not go on there
  let contPlan = $state<RemotePlan | null>(null);
  let contError = $state<string | null>(null);
  let refused = $state<string | null>(null);   // why the last Continue did not start: the run is as it ended
  const newestCont = latestOnly();
  $effect(() => {
    const run = view.run, host = target, can = canContinue;
    contPlan = null; contError = null;
    if (!can || !run || !host) return;
    // (no cap given: the new run's is what the run had left of its own, which was the user's limit when it started)
    untrack(() => newestCont(api.remoteContinuePlan(run, host, null), (r) => (contPlan = r), (e) => (contError = tooOld(e, 'continue a run on another machine'))));
  });
  // the steps still to run, which send only what the user turned them on to send: when the run was started (kept with
  // a run on another machine), or here and now (a run from before that was kept, or one whose step sends more now)
  const left = $derived(active && canContinue ? { ...active, nodes: active.nodes.filter((n) => !['succeeded', 'cached'].includes(view.nodes[n.id]?.state)) } : null);
  const toAgree = $derived(left ? left.nodes.filter((n) => unagreed(left, ticked).includes(n.id)) : []);
  const agree = () => { ticked = { ...ticked, ...Object.fromEntries(toAgree.map((n) => [n.id, tick(n)])) }; };
  const carryOn = () => step('Continuing…', async () => {
    const from = view.run!, host = target, were = { msgs, arrived, runOn, carried };
    refused = null;
    // refused before anything started (the consent check, a lab server's fetch, a pod's reservation: said after this
    // call returned, by the thread it started): the run is as it ended, to try again, and why is said
    let begun = false;
    const on = (m: PipelineMessage) => {
      if (m.type === 'run.created' || m.type === 'remote_started') begun = true;
      if (m.type === 'error' && !begun) {
        ({ msgs, arrived, runOn, carried } = were); finishOn = host; now = Date.now();
        refused = m.problems.map((b) => b[0].toUpperCase() + b.slice(1).replace(/\.$/, '')).join('. ') + '.';
        return;
      }
      arrived = [...arrived, Date.now()]; msgs = [...msgs, m];
    };
    const allow = consentFor(left!, ticked);
    const choices = { graph: graph!, only: pick.only ?? [], settings: settingsFor(withDefaults(fromDefaults, settings), pick.chosen), max_cost_usd: null, uploads: allow.uploads };
    msgs = [...msgs, { v: 1, type: 'continued' }]; arrived = [...arrived, Date.now()]; now = Date.now();
    runOn = host; finishOn = undefined; reattached = false;
    try {
      if (host) { carried = from; stop = await api.remoteContinue(from, video!, host, contPlan!.uploads, allow, choices, null, host === POD ? contPlan!.pod?.reserved_usd ?? null : null, on); }
      else stop = await api.continueRun(from, video!, allow, on);
    } catch (e) {   // not continued after all: the run is as it ended, to try again
      ({ msgs, arrived, runOn, carried } = were); finishOn = host;
      throw tooOld(e, 'continue a run');
    }
  });
  // a run that ended while this page was not following it, shown as it ended: to see why, and to continue it
  const showEnded = (r: RemoteRun) => step('Reading the run…', async () => {
    const steps = await api.runSteps(r.run);
    video = r.video; runOn = r.host; graph = r.choices.graph; settings = r.choices.settings ?? {};
    wanted = r.choices.only?.length ? new Set(r.choices.only) : null; whole = !wanted; ticked = r.choices.uploads ?? {}; finishOn = undefined; refused = null;
    started = true; reattached = false; msgs = steps; arrived = steps.map(() => Date.now()); now = Date.now();
    makePlan();
  });
  const cancel = () => step('Canceling…', async () => { await api.cancel(view.run); });   // no id yet: its process is stopped

  // Run on: this Mac, a lab server (one whose pipeline coordinates runs there: perception #46 lists its `keys`), or
  // RunPod (a pipeline that makes a pod for a whole run: perception #53 says whether it gets your keys), each once its
  // Test has passed
  const servers = $derived((hosts ?? []).filter((h) => h.keys !== undefined && usable(`ssh-${h.name}`)));
  const podOffered = $derived(!!cloud?.runpod?.enabled && cloud.runpod.keys !== undefined && usable(POD));
  const chooseRunOn = async (host: string | null) => { runOn = host; await makePlan(true); };
  /** The plan as a run on `host` would go: every step there (the API steps call their API from there), none already
   *  done (the machine keeps its own results; a pod starts empty), each with its time there when one is known. */
  const onHost = (p: Plan, host: string): Plan => ({ ...p, nodes: p.nodes.map((n) => {
    if (n.service) return { ...n, cached: false };
    const there = (n.options ?? []).find((o) => o.startsWith(host === POD ? `${POD}:` : `ssh-${host}:`)), est = there ? n.estimates?.[there] : undefined;
    return { ...n, cached: false, where: machineTitle(host), why_not: '', place: null, options: [], estimate_s: est?.estimate_s ?? null,
             estimate_basis: est?.estimate_basis ?? `no runs on ${machineTitle(host)} yet` };
  }) });
  // what a pod made for the run reserves (the most it can cost): counted in the run's cost, as a cloud GPU's for a step is
  const reserved = $derived(runOn === POD ? remote?.pod?.reserved_usd ?? 0 : 0);

  const loadRemoteRuns = async () => { try { remoteRuns = await api.remoteRuns(); } catch { /* an older app's database: none */ } };
  $effect(() => {   // checked again while the page is on screen: a run there may have ended
    if (!visible) return;
    const t = setInterval(loadRemoteRuns, 5 * 60_000);
    return () => clearInterval(t);
  });
  $effect(() => { if (done) untrack(() => { loadRemoteRuns(); }); });
  $effect(() => {   // a run that ended there while no one followed it, fetched and imported: offered to open
    let off: (() => void) | null = null, gone = false;
    api.onRemoteImported((m) => {
      // the run on screen, imported by the listing of runs as its follower finished: it is done
      if (m.run === view.run) { msgs = [...msgs, { v: 1, type: 'imported', run: m.run, bundle: m.bundle }]; arrived = [...arrived, Date.now()]; return; }
      if (imported.some((x) => x.run === m.run)) return;
      const r = remoteRuns.find((x) => x.run === m.run);
      imported = [...imported, { run: m.run, host: r?.host ?? '', video: r?.video ?? m.bundle.title, bundle: m.bundle.id }];
    }).then((f) => { if (gone) f(); else off = f; });
    return () => { gone = true; off?.(); };
  });
  const listed = $derived(remoteRuns.filter((r) => !r.followed && r.run !== view.run && r.run !== carried));
  // the server has the run (until then its code and video are on their way, and closing the app stops it)
  let reattached = $state(false);
  const startedThere = $derived(reattached || msgs.some((m) => m.type === 'remote_started'));
  const runText = (r: RemoteRun) => r.state === 'failed' ? r.problem || `It failed on ${machineTitle(r.host)}`
    : r.state === 'importing' ? 'Importing into the library…' : r.problem ? r.problem
    : r.unreachable ? `Running; ${machineTitle(r.host)} cannot be reached now` : r.total ? `Running, ${r.done} of ${r.total} steps done` : 'Running';
  // a run still going there, shown again as it was started, and followed to its end
  const show = (r: RemoteRun) => step('Reaching the run…', async () => {
    video = r.video; runOn = r.host; graph = r.choices.graph; settings = r.choices.settings ?? {};
    wanted = r.choices.only?.length ? new Set(r.choices.only) : null; whole = !wanted; ticked = r.choices.uploads ?? {};
    started = true; reattached = true; msgs = []; arrived = []; now = Date.now();
    makePlan();
    const on = (m: PipelineMessage) => { arrived = [...arrived, Date.now()]; msgs = [...msgs, m]; };
    // not reached: the machine stays chosen only if it is still offered (its Test, skipped while it was shown, passed)
    try { stop = await api.remoteAttach(r.run, on); } catch (e) {
      started = false; reattached = false;
      if (runOn && !usable(runOn === POD ? POD : `ssh-${runOn}`)) { runOn = null; makePlan(); }
      throw e;
    }
  });
  const dismiss = (run: string) => step('Putting it away…', async () => { await api.remoteDismiss(run); await loadRemoteRuns(); });

  const name = (p: string | null) => p?.split('/').pop() ?? '';
  const stem = (file: string) => file.replace(/\.ya?ml$/, '');
  const list = (xs: string[]) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
  const STATE_LABEL = { waiting: 'Waiting', cached: 'Cached', running: 'Running', retrying: 'Retrying', succeeded: 'Done', failed: 'Failed', canceled: 'Canceled' };
  // the run in one line: how far it got, or how it ended
  const headline = $derived.by(() => {
    const states = rows.map((n) => stateOf(n).state);
    const finished = states.filter((x) => x === 'succeeded' || x === 'cached').length;
    if (view.status === 'succeeded') return `Finished all ${states.length} steps`;
    if (view.status === 'failed') return 'The run failed';
    if (view.status === 'canceled') return 'The run was canceled';
    if (view.problems.length) return 'The run stopped';
    return `Running${runOn ? ` on ${runOnTitle}` : ''}, ${finished} of ${states.length} steps done`;
  });
  const chosenGraph = $derived(graphs.find((g) => g.file === graph));
  // the rows: a feature each, its steps in its row (the plan's, or once started what runs)
  const rows = $derived((started ? active : plan) ? featureRows((started ? active : plan)!, pick.chosen) : []);
  const stepsIn = (n: PlanNode) => { const p = (started ? active : plan)!; return stepsOf(p, n.id).map((id) => p.nodes.find((x) => x.id === id)!); };
  const stateOf = (n: PlanNode) => featureState(stepsIn(n).map((p) => view.nodes[p.id] ?? { state: 'waiting', message: '' }), done);
  const stepCount = $derived(active ? featureRows(active, pick.chosen).filter((n) => stepsOf(active, n.id).some((id) => !active.nodes.find((x) => x.id === id)!.cached)).length : 0);
  // a range only when running side by side could save real time (within a tenth, one number says it)
  const timeText = $derived(!total || total.seconds === 0 ? '' : total.fastest >= total.seconds * 0.9
    ? `about ${duration(total.seconds)}` : `${duration(total.fastest)} to ${duration(total.seconds)}`);
  const title = (n: PlanNode) => n.title || n.id;
  // a feature's steps run one after another (each takes the last one's output): its time is theirs added up, when each has one
  const timeOf = (steps: PlanNode[]) => { const left = steps.filter((p) => !p.cached); return left.every((p) => p.estimate_s != null) ? left.reduce((a, p) => a + p.estimate_s!, 0) : null; };
  /** How far along a feature is: its steps' progress, weighed by their estimates when each has one. */
  function featureProgress(steps: PlanNode[]): number | null {
    const f = steps.map((p) => progress(p, view.nodes[p.id]?.state ?? 'waiting'));
    if (f.some((x) => x == null)) return null;
    const est = steps.map((p) => p.cached ? 0 : p.estimate_s ?? null), all = est.reduce<number>((a, e) => a + (e ?? 0), 0);
    return est.every((e) => e != null) && all > 0 ? f.reduce<number>((a, x, i) => a + x! * est[i]!, 0) / all : f.reduce<number>((a, x) => a + x!, 0) / f.length;
  }
  const LICENCE: Record<string, string> = { 'academic-only': 'academic use only', 'commercial-ok': 'commercial use allowed', 'needs-review': 'licence under review', 'api-terms': "the API provider's terms" };
  const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
  const here = $derived(doctor?.platform.startsWith('darwin') ? 'this Mac' : 'this machine');
  // somewhere other than this computer is set up for steps to run: each step's menu offers it
  const elsewhere = $derived(!!hosts?.length || !!cloud?.enabled || !!cloud?.runpod?.enabled);
  // what leaves this machine, and where to: the API it calls, or the other machine it runs on (its inputs, whatever they hold)
  const leaves = (n: PlanNode) => {
    if (runOn) return `What it reads and makes, kept on ${runOnTitle}${n.service && n.uploads?.length ? `; ${list(n.uploads)}, sent to the ${n.service}` : ''}`;
    const to = dest(n);
    if (!to && !n.uploads?.length) return 'Nothing';
    const what = n.uploads?.length ? list(n.uploads) : 'Its inputs';
    return to ? `${what}, sent to ${to === n.service ? `the ${to}` : to}` : what;
  };
</script>

<section class="extract" aria-label="Extract">
  <header>
    <div class="title">
      <h1 class="page-title">Extract</h1>
    </div>
  </header>

  {#if setup?.state === 'installing'}
    <div class="empty">
      <p>Installing the pipeline. The first launch takes a minute or two.</p>
    </div>
  {:else if doctor}
    <!-- what goes in: the video (the frame over the tracks it becomes: the mark's lanes) and where it runs -->
    <div class="source">
      <svg class="frame" viewBox="0 0 240 168" aria-hidden="true">
        <rect x="1" y="1" width="238" height="134" rx="8" class="screen" />
        <path d="M108 52v32l28-16z" class="play" />
        <g stroke-width="5" stroke-linecap="round">
          <path d="M6 146h58m14 0h86m14 0h56" class="lane l1" />
          <path d="M6 154h30m12 0h120m12 0h54" class="lane l2" />
          <path d="M6 162h92m14 0h40m12 0h70" class="lane l3" />
        </g>
        <path d="M150 140v26" class="playhead" />
      </svg>
      <div class="setup">
        <span class="label">Video</span>
        <div class="value">
          {#if video}<span class="file" title={video}>{name(video)}</span>
            <!-- a run that has ended keeps the page as it ran, its choices locked: the way out is here, where they are -->
            {#if canContinue}<button class="primary" onclick={carryOn} disabled={!!busy || planning || toAgree.length > 0 || (!!target && !contPlan?.ok)}>{target !== runOn ? `Continue on ${target ? machineTitle(target) : here}` : 'Continue'}</button>{/if}
            {#if done}<button onclick={onnew}>New run</button>{:else}<button onclick={chooseVideo} disabled={started}>Change…</button>{/if}
          {:else}<button class="primary" onclick={chooseVideo}>Choose a video…</button>{/if}
        </div>
      {#if servers.length || podOffered || runOn}
        <span class="label" id="runon-label">Run on</span>
        <div class="value">
          <div class="segments" role="radiogroup" aria-labelledby="runon-label">
            <label class="segment" class:on={!shownOn}><input type="radio" name="runon" checked={!shownOn} disabled={started && !canContinue} onchange={() => pickRunOn(null)} />{here === 'this Mac' ? 'This Mac' : 'This machine'}</label>
            {#each servers as h (h.name)}
              <label class="segment" class:on={shownOn === h.name}><input type="radio" name="runon" checked={shownOn === h.name} disabled={started && !canContinue} onchange={() => pickRunOn(h.name)} />{h.name}</label>
            {/each}
            <!-- a run shown again keeps the machine it is on, whatever its Test says now -->
            {#if runOn && runOn !== POD && !servers.some((h) => h.name === runOn)}<label class="segment" class:on={shownOn === runOn}><input type="radio" name="runon" checked={shownOn === runOn} disabled={!canContinue} onchange={() => pickRunOn(runOn)} />{runOn}</label>{/if}
            {#if podOffered || runOn === POD}
              <label class="segment" class:on={shownOn === POD}><input type="radio" name="runon" checked={shownOn === POD} disabled={started && !canContinue} onchange={() => pickRunOn(POD)} />RunPod</label>
            {/if}
          </div>
        </div>
      {/if}
      {#if graph !== FULL_GRAPH}
      <span class="label" id="graph-label">Graph</span>
      <div class="value graphs">
        <div class="segments" role="radiogroup" aria-labelledby="graph-label">
          {#each graphs as g (g.file)}
            <label class="segment" class:on={graph === g.file} title={g.description}>
              <input type="radio" name="graph" checked={graph === g.file} disabled={started} onchange={() => chooseGraph(g.file)} />{stem(g.file)}
            </label>
          {/each}
        </div>
        {#if chosenGraph}<p class="muted">{chosenGraph.description}</p>{/if}
      </div>
      {/if}
      </div>
    </div>
  {/if}

  {#if listed.length || imported.length}
    <!-- runs on lab servers not in the library: one running can be shown again; one that failed, put away -->
    <section class="elsewhere" aria-labelledby="elsewhere-heading">
      <h2 id="elsewhere-heading">Runs on other machines</h2>
      <ul>
        {#each imported as r (r.run)}
          <li aria-label={name(r.video)}><span class="file" title={r.video}>{name(r.video)}</span><span class="muted">{machineTitle(r.host)}</span>
            <span>In the library</span><button onclick={() => onopen(r.bundle)}>Open in Annotator</button></li>
        {/each}
        {#each listed as r (r.run)}
          <li aria-label={name(r.video)}><span class="file" title={r.video}>{name(r.video)}</span><span class="muted">{machineTitle(r.host)}</span>
            <span class:error={r.state === 'failed' || !!r.problem}>{runText(r)}</span>
            {#if r.state === 'failed' || r.problem}<span class="acts">{#if r.state === 'failed'}<button onclick={() => showEnded(r)} disabled={(started && !done) || !!busy}>Show</button>{/if}<button onclick={() => dismiss(r.run)} disabled={!!busy}>Dismiss</button></span>
            {:else if r.state === 'running'}<button onclick={() => show(r)} disabled={started || !!busy}>Show</button>{/if}</li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if plan}
    <section class="plan" aria-label={started ? 'Run' : 'Plan'}>
      <h3>
        {#if started}{headline}
        {:else}{stepCount} {stepCount === 1 ? 'step' : 'steps'} to run{#if timeText}, {timeText}{/if}{#if cost + reserved}, {reserved ? 'up to ' : ''}${(reserved ? upToCent(cost + reserved) : cost).toFixed(2)}{/if}{/if}
      </h3>
      {#if runOn && started && !done && startedThere}<p class="muted">It keeps going on {runOnTitle} if this Mac sleeps or the app is closed.</p>{/if}
      {#if !started && !elsewhere && hosts !== null}<p class="muted">Steps run on {here}. <button class="link" onclick={() => onsettings?.('compute')}>Add a remote server or cloud GPU</button></p>{/if}
      {#if total?.unknown.length && !started}{@const unknown = titlesOf(total.unknown)}<p class="muted">{timeText ? 'Not counting' : 'No estimate yet for'} {list(unknown)}, which {unknown.length === 1 ? 'has' : 'have'} not run {runOn ? `on ${runOnTitle}` : 'here'} before.</p>{/if}
      <ol class="steps">
        {#each rows as n (n.id)}
          <!-- a feature in several steps is one row: its state, time, cost and details are its steps' together -->
          {@const steps = stepsIn(n)}
          {@const s = stateOf(n)}
          {@const done = steps.every((p) => p.cached)}
          {@const on = pick.chosen.includes(n.id)}
          {@const needers = neededFeature(started ? active! : plan, pick.neededBy, n.id)}
          {@const needed = needers.length ? needers : undefined}
          {@const before = on || !canPick(plan) ? [] : titlesOf(mustTurnOnFirst(plan, wanted ?? defaultFeatures(plan), n.id, ticked))}   <!-- steps to turn on first -->
          <!-- where it runs: the steps that run on a machine (a feature's API steps run at their API, as its details say) -->
          {@const placed = steps.length > 1 && steps.some((p) => !p.service) ? steps.filter((p) => !p.service) : [n]}
          {@const time = timeOf(steps)}
          {@const cost = steps.reduce((a, p) => a + p.cost_usd, 0)}
          <li class="step {started ? s.state : ''}" class:off={!on} aria-label={n.id}>
            <span class="pick">{#if !started && canPick(plan)}<input type="checkbox" aria-label={`Run ${title(n)}`} checked={on} disabled={!!needed || before.length > 0}
              aria-describedby={needed ? `needed-${n.id}` : before.length ? `before-${n.id}` : undefined}
              title={needed ? `Needed by ${list(needed.map(titleOf))}` : undefined} onchange={(e) => toggle(n.id, e.currentTarget.checked)} />{/if}</span>
            <button class="name" aria-expanded={open === n.id} aria-controls={`details-${n.id}`} onclick={() => (open = open === n.id ? null : n.id)}>
              <span class="chev" aria-hidden="true"></span>{title(n)}
            </button>
            <span class="where">
              {#if done}<span class="muted">Already done</span>
              {:else}{#each placed as p (p.id)}
                {#if p.service}{p.service}
                {:else if p.place && !started && on && (p.options ?? []).filter(usablePlace).length > 1}
                  <select aria-label={`Where ${title(placed.length === 1 ? n : p)} runs`} value={places[p.id] ?? p.place} onchange={(e) => choosePlace(p.id, e.currentTarget.value)}>
                    {#each (p.options ?? []).filter(usablePlace) as o (o)}<option value={o}>{placeLabel(p, o, plan.places)}</option>{/each}
                  </select>
                {:else if p.place}{placeName(p.place, plan.places)}
                {:else if p.where}{p.where}   <!-- a CLI from before plans named places -->
                {:else}<span class="error">Cannot run here</span>{/if}
              {/each}{/if}
            </span>
            <span class="track" aria-hidden="true">
              {#if on && (done || started)}
                {@const f = featureProgress(steps)}
                {#if f == null}<span class="bar busy"></span>{:else if f > 0}<span class="bar" style:width="{f * 100}%"></span>{/if}
              {/if}
            </span>
            <span class="time" title={steps.map((p) => p.estimate_basis).filter(Boolean).join('; ') || undefined}>
              {#if started}<span class="state">{STATE_LABEL[s.state]}</span>
              {:else if on && !done && time != null}{duration(time)}
              {:else if on && !done && steps.some((p) => 'estimate_s' in p)}<span class="muted">No estimate</span>{/if}
            </span>
            <div class="notes">
              <!-- what a step gives that its name does not say (on-screen text comes with the captions) -->
              {#if !started && givesOf(n.uses)}{@const g = givesOf(n.uses)!}<span class="muted">{g.charAt(0).toUpperCase() + g.slice(1)}</span>{/if}
              {#if started}{#if s.message}<span class="muted">{s.message}</span>{/if}
              {:else if on}
                {#if needed}<span class="muted" id={`needed-${n.id}`}>Needed by {list(titlesOf(needed))}</span>{/if}
                <!-- a machine that costs money is priced for its whole deadline: the most it can cost -->
                {#if cost}<span>{steps.some((p) => machineCost(plan!, p)) ? `Up to $${upToCent(cost).toFixed(2)}` : `$${cost.toFixed(2)}`}</span>{/if}
                {#each steps.filter((p) => p.why_not) as p (p.id)}<span class="error">{p.why_not}</span>{/each}
                {#each [...new Set(steps.flatMap((p) => p.missing_secrets))] as k (k)}<span class="error">Needs the {keyLabel(k)} key: <button class="link" onclick={() => onsettings?.(k === 'RUNPOD_API_KEY' ? 'compute' : 'models')}>add it in Settings</button></span>{/each}
              {:else if before.length}
                <span class="muted" id={`before-${n.id}`}>Turn on {list(before)} first: {before.length === 1 ? 'it sends' : 'they send'} data off this machine</span>
              {:else}
                <!-- off, and could not run if turned on: say so now, not only after it is ticked (testers, 2026-11, ran
                     without captions and did not know on-screen text came with them) -->
                {#each [...new Set(steps.flatMap((p) => p.missing_secrets))] as k (k)}<span class="muted">Needs the {keyLabel(k)} key: <button class="link" onclick={() => onsettings?.(k === 'RUNPOD_API_KEY' ? 'compute' : 'models')}>add it in Settings</button></span>{/each}
              {/if}
            </div>
            {#if open === n.id}
              <!-- a model a setting picks shows as that setting, not as a fixed one; a model two steps name, once -->
              {@const fixed = oncePerModel(steps.flatMap((p) => (p.models ?? []).filter((m) => !(p.settings ?? []).some((st) => st.choices.includes(m.id)))))}
              {@const downloads = oncePerModel(steps.flatMap((p) => p.downloads))}
              {@const sent = [...new Set(steps.map(leaves).filter((x) => x !== 'Nothing'))]}
              <div class="details" id={`details-${n.id}`}>
                {#if n.description}<p>{n.description}.</p>{/if}
                <dl>
                  {#if n.outputs}<dt>Makes</dt><dd>{list(Object.keys(n.outputs))}</dd>{/if}
                  {#if fixed.length}<dt>Uses</dt>
                    <dd>{#each fixed as m (m.id)}<span title={m.source ?? undefined}>{m.id}</span> <span class="muted">({LICENCE[m.licence_mode] ?? m.licence_mode}{m.size_gb ? `, ${m.size_gb} GB` : ''})</span><br />{/each}</dd>{/if}
                  {#if downloads.length}<dt>Downloads first</dt>
                    <dd>{#each downloads as d (d.id)}<span title={d.source ?? undefined}>{d.id}</span> <span class="muted">({d.size_gb ? `${d.size_gb} GB` : 'size unknown'}, {LICENCE[d.licence_mode] ?? d.licence_mode}{d.gated ? ', gated: needs access granted on Hugging Face' : ''})</span><br />{/each}</dd>{/if}
                  <dt>Leaves this machine</dt><dd>{sent.join('; ') || 'Nothing'}</dd>
                  {#if steps.every((p) => p.service) && n.service}<dt>Runs on</dt><dd>The {n.service}, in the cloud</dd>{/if}
                  {#each steps.flatMap((p) => (p.settings ?? []).map((st) => ({ p, st }))) as { p, st } (`${p.id}.${st.key}`)}
                    <dt><label for={`set-${p.id}-${st.key}`}>{capital(st.key)}</label></dt>
                    <dd class="setting">
                      <select id={`set-${p.id}-${st.key}`} value={settings[p.id]?.[st.key] ?? st.value} disabled={started} onchange={(e) => chooseSetting(p.id, st.key, e.currentTarget.value)}>
                        {#each st.choices as c (c)}<option value={c}>{choiceLabel(st, c)}</option>{/each}
                      </select>
                      {#if st.description}<span class="muted">{st.description}</span>{/if}
                    </dd>
                  {/each}
                </dl>
              </div>
            {/if}
          </li>
        {/each}
      </ol>

    </section>
  {/if}

  <footer>
    <div class="status" aria-live="polite">
      {#if error}<p class="error">{error}</p>{/if}
      <!-- a plan can fail for a reason that is not the choice (the pipeline or a server briefly unavailable), and the menu
           already shows the choice, so choosing it again does nothing: Plan again plans the same choices -->
      {#if stale && !busy}<p class="muted">Start run waits until what is chosen can be planned: choose again, or
        <button class="link" onclick={() => makePlan(true)}>Plan again</button>.</p>{/if}
      {#if error && !plan && !busy && (Object.keys(places).length || Object.keys(settings).length)}
        <p><button class="link" onclick={unchoose}>Plan again with each step's own place and settings</button></p>
      {/if}
      {#each view.problems as p (p)}<p class="error">{p}</p>{/each}
      {#if view.status && view.status !== 'succeeded'}<p class="error">The run {view.status}. The step marked failed says why.</p>{/if}
      {#each why as b (b)}<p class="error">{b[0].toUpperCase() + b.slice(1).replace(/\.$/, '')}.</p>{/each}
      {#if over}<p class="error">API steps may cost up to ${upToCent(over.usd).toFixed(2)} for this video; the limit is ${over.limit.toFixed(2)}.
        {#if upToCent(over.usd) > MOST}That is more than a limit can be (${MOST.toLocaleString('en-US')}): choose fewer steps or a shorter video.
        {:else}<button class="link" onclick={() => (apiLimit = upToCent(over.usd))}>Raise it to ${upToCent(over.usd).toFixed(2)} for this run</button>, or
        <span style="white-space: nowrap"><button class="link" onclick={() => onsettings?.('spending')}>change the limit in Settings</button>.</span>{/if}</p>{/if}
      {#if apiLimit != null && limit != null && !started && !over && (!runOn || remote?.ok)}<p class="muted">This run's limit for API steps is ${apiLimit.toFixed(2)}.</p>{/if}
      {#if runOn && !started && keysHeld}<p class="error">{list(keyNeeders)} {keyNeeders.length === 1 ? 'needs' : 'need'} your keys on {runOnTitle}:
        <button class="link" onclick={() => onsettings?.('compute')}>allow it in Settings</button>, or turn {keyNeeders.length === 1 ? 'it' : 'them'} off.</p>{/if}
      {#if runOn && !started && plan && remote?.ok}<p class="muted">{runOnTitle} receives the video and what every step makes{#if remote.pod}, on a GPU
        reserved for up to {duration(remote.pod.deadline_s)}: ${upToCent(remote.pod.reserved_usd).toFixed(2)} at most{/if}.</p>{/if}
      {#if runOn && !started && plan && !remote && !remoteError}<p class="muted">Checking {runOnTitle}…</p>{/if}
      {#if !started}{#each failing as f (f.m)}<p class="muted">{f.title} is not offered: {f.why}. <button class="link" onclick={() => onsettings?.('compute')}>Test it in Settings</button></p>{/each}{/if}
      {#if canContinue && !planning && toAgree.length}{@const to = [...new Set(toAgree.map((n) => dest(n)).filter(Boolean))]}
        <p class="error">{list(titlesOf(toAgree.map((n) => n.id)))} {toAgree.length === 1 ? 'sends' : 'send'} {list([...new Set(toAgree.flatMap((n) => n.uploads ?? []))])}{to.length ? ` to ${list((to as string[]).map((t) => t.endsWith(' API') ? `the ${t}` : t))}` : ''}:
          <button class="link" onclick={agree}>allow it for this run</button>.</p>{/if}
      {#if canContinue && refused}<p class="error">{refused}</p>{/if}
      {#if canContinue && target}
        {#if contError}<p class="error">{contError}</p>
        {:else if !contPlan}<p class="muted">Checking {machineTitle(target)}…</p>
        {:else if !contPlan.keys_allowed && Object.keys(contPlan.keys).length}<p class="error">{list(titlesOf([...new Set(Object.values(contPlan.keys).flat())]))} cannot run on {machineTitle(target)} without your keys:
          <button class="link" onclick={() => onsettings?.('compute')}>allow it in Settings</button>.</p>
        {:else if !contPlan.ok}{#each contPlan.problems as b (b)}<p class="error">{b[0].toUpperCase() + b.slice(1).replace(/\.$/, '')}.</p>{/each}
        {:else}<p class="muted">{machineTitle(target)} receives the video and what the steps made and make{#if contPlan.pod}, on a GPU
          reserved for up to {duration(contPlan.pod.deadline_s)}: ${upToCent(contPlan.pod.reserved_usd).toFixed(2)} at most{/if}.</p>{/if}
      {/if}
      {#if busy}<p class="muted">{busy}</p>{/if}
      {#if machinesError && !started}<p class="error">Could not list the remote servers or the cloud GPU: {machinesError}</p>{/if}
      {#if keysError && !started}<p class="error">Could not read {keysError}</p>{/if}
      {#if configBusy && !started}<p class="muted">Settings: {configBusy} Start run waits for it.</p>{/if}
      {#if setup?.notice}<p class="muted">{setup.notice}.</p>{/if}
      {#if setup?.state === 'running'}
        <p class="muted">Setting up this version of the pipeline: each step's packages and model weights (a few GB the first time).
          {#if setup.steps.length}Done: {setup.steps.length}, last {stepTitle(setup.steps[setup.steps.length - 1])} ({setup.steps[setup.steps.length - 1].what}).{/if}
          Start run waits for it.</p>
      {:else if setup?.state === 'failed'}
        <p class="error">Setting up the pipeline failed: {setup.problem}. <button class="link" onclick={retrySetup} disabled={!!busy || (started && !done)}>Try again</button></p>
      {/if}
      {#if view.pod?.deleted}<p class="muted">Its pod was deleted: ${view.pod.cost_usd.toFixed(2)}.</p>
      {:else if view.pod}<p class="error">RunPod still has its pod{view.pod.may_still_run ? ` (${view.pod.may_still_run})` : ''}:
        <button class="link" onclick={() => openExternal('https://console.runpod.io/pods')}>delete it in RunPod's console</button>.</p>{/if}
      {#if view.imported}<p>Imported into the library.</p>
      {:else if started && !done && view.status === 'succeeded'}<p class="muted">Importing into the library…</p>{/if}
    </div>
    {#if view.imported}
      <button class="primary" onclick={() => onopen(view.imported!.id)}>Open in Annotator</button>
    {:else if started && !done && view.status === 'succeeded'}
      <!-- nothing left to cancel -->
    {:else if started && !done}
      <button onclick={cancel}>Cancel run</button>
    {:else if !started && plan}
      <button class="primary" onclick={run} disabled={!canRun}>{runOn ? `Start run on ${runOnTitle}` : 'Start run'}</button>
    {/if}
  </footer>
</section>

<style>
  /* a page column: the plan a panel in it, the footer (Start run, the run's status) held at the window's foot */
  .extract { max-width: 920px; min-height: 100%; display: flex; flex-direction: column; }
  header { display: flex; align-items: flex-start; gap: 16px; padding: 28px 20px 16px; }
  .title { flex: 1; min-width: 0; }
  .pipeline { margin: 6px 0 0; font-size: 12px; color: var(--color-text-muted); }
  .pipeline span { color: var(--color-text-secondary); }
  p { margin: 0; }


  /* what goes in: the frame over the tracks a video becomes (the mark's lanes, in its colours), beside the video and
     where it runs */
  .source { display: flex; align-items: center; gap: 24px; margin: 4px 20px 20px; padding: 18px 22px; border-radius: 12px;
            background: var(--color-bg-surface); border: 1px solid var(--color-border-default); flex-wrap: wrap; }
  .frame { width: 168px; max-width: 100%; height: auto; flex: none; }
  .screen { fill: #0d0d0d; stroke: var(--color-border-strong); stroke-width: 1.5; }
  .play { fill: var(--color-border-strong); }
  .lane { opacity: .85; }
  .l1 { stroke: var(--color-primary); }
  .l2 { stroke: var(--color-info); }
  .l3 { stroke: var(--color-caution); }
  .playhead { stroke: var(--color-text-primary); stroke-width: 1.5; stroke-linecap: round; }

  /* setup: what goes in (a video, a graph), label and value side by side */
  .setup { flex: 1; min-width: 240px; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 14px 16px; align-items: center; }
  .setup select { max-width: 100%; }
  .label { color: var(--color-text-muted); }
  .value { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .file { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
  .graphs { flex-direction: column; align-items: flex-start; gap: 6px; }
  .segments { display: inline-flex; border: 1px solid var(--color-border-strong); border-radius: 7px; padding: 2px; background: var(--color-bg-surface); flex-wrap: wrap; }
  .segment { position: relative; padding: 3px 12px; border-radius: 5px; color: var(--color-text-secondary); cursor: pointer; }
  .segment input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }   /* the label is the control; the radio keeps it accessible */
  .segment.on { background: var(--color-bg-hover); color: var(--color-text-primary); box-shadow: inset 0 0 0 1px var(--color-border-strong); }
  .segment:has(input:focus-visible) { outline: 2px solid var(--color-info); outline-offset: 1px; }

  /* the plan: one row per step, its bar on a shared clock (when it starts after what it needs, how long it takes) */
  .plan { background: var(--color-bg-surface); border: 1px solid var(--color-border-default); border-radius: 10px; margin: 0 20px 20px; padding: 16px 20px 18px; }
  h3 { font-size: 15px; font-weight: 600; margin: 0; font-variant-numeric: tabular-nums; }
  .plan > .muted { font-size: 12px; margin-top: 2px; }
  .steps { list-style: none; margin: 14px 0 0; padding: 0; }
  .step { display: grid; grid-template-columns: 20px minmax(136px, 1fr) minmax(180px, 1.5fr) minmax(0, 1.4fr) 84px; column-gap: 10px; align-items: center;
          padding: 7px 0; border-top: 1px solid var(--color-border-default); }
  .step:first-child { border-top: 0; }
  .step.off > :not(.notes):not(.details):not(.name):not(.pick) { opacity: .45; }
  .step.off .name { color: var(--color-text-secondary); font-weight: 500; }
  .pick { display: flex; }
  .name { font: inherit; font-weight: 600; text-align: left; background: none; border: 0; padding: 0; border-radius: 3px; color: inherit; cursor: pointer;
          display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name:hover:not(:disabled) { background: none; text-decoration: underline; text-decoration-color: var(--color-border-strong); text-underline-offset: 3px; }
  .name:focus-visible { outline: 2px solid var(--color-info); outline-offset: 2px; }
  .chev { flex: none; width: 0; height: 0; border-left: 4px solid var(--color-text-muted); border-top: 4px solid transparent; border-bottom: 4px solid transparent; transition: transform .12s; }
  .name[aria-expanded="true"] .chev { transform: rotate(90deg); }
  .details { grid-column: 2 / -1; margin: 8px 0 4px; padding: 10px 12px; border-left: 2px solid var(--color-border-strong); background: rgba(255, 255, 255, .025);
             border-radius: 0 6px 6px 0; font-size: 12px; color: var(--color-text-secondary); max-width: 72ch; }
  .details p { margin-bottom: 8px; color: var(--color-text-primary); }
  .details dl { display: grid; grid-template-columns: max-content 1fr; gap: 5px 14px; margin: 0; }
  .details dt { color: var(--color-text-muted); }
  .details dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
  .details .setting { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; }
  .where { color: var(--color-text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .where select { max-width: 100%; }   /* a menu is as wide as its longest option (with its estimate): keep it in its column */
  .time { text-align: right; font-variant-numeric: tabular-nums; color: var(--color-text-secondary); white-space: nowrap; }
  .notes { grid-column: 3 / -1; display: flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; min-width: 0; overflow-wrap: anywhere; }
  .notes:empty { display: none; }

  .track { position: relative; height: 8px; border-radius: 4px; background: rgba(255, 255, 255, .06); overflow: hidden; }
  /* progress, one colour: how far along a step is (full once done); a step running with no estimate slides */
  .bar { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 4px; background: var(--color-primary); transition: width .5s linear; }
  .bar.busy { width: 30%; animation: slide 1.4s ease-in-out infinite alternate; }
  .step.failed .state { color: var(--color-danger); }
  .step.succeeded .state, .step.cached .state { color: var(--color-primary); }
  @keyframes slide { from { left: 0; } to { left: 70%; } }
  @media (prefers-reduced-motion: reduce) { .bar { transition: none; } .bar.busy { animation: none; } }


  /* runs on lab servers: one line each, under the video */
  .elsewhere { margin: 0 20px 20px; }
  .elsewhere h2 { font-size: 13px; font-weight: 600; color: var(--color-text-secondary); margin: 0 0 6px; }
  .elsewhere ul { list-style: none; margin: 0; padding: 0; }
  .elsewhere li { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, .6fr) minmax(0, 2fr) auto; gap: 12px; align-items: center;
                  padding: 6px 0; border-top: 1px solid var(--color-border-default); font-size: 13px; }
  .elsewhere li:first-child { border-top: 0; }
  .acts { display: flex; gap: 8px; }
  .elsewhere li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .elsewhere button { padding: 3px 12px; }
  @media (max-width: 560px) { .elsewhere li { grid-template-columns: 1fr auto; } .elsewhere li > span:nth-child(3) { grid-column: 1 / -1; grid-row: 2; white-space: normal; } }

  .empty { padding: 28px 20px 32px; color: var(--color-text-secondary); max-width: 60ch; }
  footer { display: flex; align-items: center; gap: 12px; padding: 14px 20px 18px; margin-top: auto; position: sticky; bottom: 0;
           background: var(--color-bg-base); }
  footer:has(button, p) { border-top: 1px solid var(--color-border-default); }   /* no rule under an empty page */
  .status { flex: 1; display: flex; flex-direction: column; gap: 3px; font-size: 12px; min-width: 0; }
  footer button { flex: none; padding: 6px 16px; }
  footer .status button.link { padding: 0; }   /* a link in a sentence, not a button beside it */

  @media (max-width: 560px) {   /* name and time on top; where, the bar and notes under the name */
    .step { grid-template-columns: 20px 1fr auto; row-gap: 5px; }
    .pick { grid-area: 1 / 1; }
    .name { grid-area: 1 / 2; }
    .time { grid-area: 1 / 3; }
    .where { grid-area: 2 / 2 / 3 / 4; }
    .track { grid-area: 3 / 2 / 4 / 4; }
    .notes { grid-area: 4 / 2 / 5 / 4; }
    .details { grid-area: 5 / 2 / 6 / 4; }
  }
</style>
