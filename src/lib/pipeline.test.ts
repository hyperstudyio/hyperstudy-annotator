import { describe, expect, test } from 'vitest';
import { apiCost, endedAs, blockers, canPick, choiceLabel, consentFor, dest, keepChoices, mustTurnOnFirst, placeTick, sends, spendingCap, tick, unagreed, defaultFeatures, duration, foldRun, picked, placeLabel, placeName, placesFor, schedule, settingsFor, runnable, totalEstimate, keyRows, keysSent, keysText, featureOf, featureRows, neededFeature, untickFeature, withMoves, featureState, oncePerModel, ofGraph, upToCent, stepGroups, stepsOf, tickFeature, givesOf, listed, neededFor, type ModelInfo, type NodeState, type Plan, type PlanNode, type PipelineMessage, type Setting, type StepInfo, type Ticked } from './pipeline';

const ev = (node: string | null, kind: string, message = ''): PipelineMessage => ({ v: 1, type: 'event', run: 'r1', node, kind, message, at: '' });

test('each node shows its latest state from the events, and the run its outcome', () => {
  const v = foldRun(['decode', 'faces', 'captions'], [
    { v: 1, type: 'run.created', run: 'r1', store: '/s' },
    ev('decode', 'task.cached', 'abc'),
    ev('faces', 'task.started', 'attempt 1 on native (mps)'),
    ev('faces', 'task.retry', 'attempt 1 failed (timeout); retry in 2 s'),
    ev('faces', 'task.started', 'attempt 2 on native (mps)'),
    ev('faces', 'task.succeeded', '96.1 s'),
    ev('captions', 'task.failed', 'budget: estimated $0.16 would exceed the run cap of $0.10'),
    ev(null, 'run.failed'),
    { v: 1, type: 'run.finished', run: 'r1', status: 'failed' },
  ]);
  expect(v.run).toBe('r1');
  expect(v.nodes).toEqual({
    decode: { state: 'cached', message: '' },
    faces: { state: 'succeeded', message: '96.1 s' },
    captions: { state: 'failed', message: 'budget: estimated $0.16 would exceed the run cap of $0.10' },
  });
  expect(v.status).toBe('failed');
});

test('the imported bundle and any error are kept', () => {
  const bundle = { id: 'b1' } as never;
  expect(foldRun(['a'], [{ v: 1, type: 'imported', run: 'r1', bundle }]).imported).toBe(bundle);
  expect(foldRun(['a'], [{ v: 1, type: 'error', problems: ['uv is missing'] }]).problems).toEqual(['uv is missing']);
});

test('a pod made for the run is known once it is deleted, or said not to be, with what it cost', () => {
  const made: PipelineMessage = { v: 1, type: 'pod', run: 'r1', pod: 'p1', hourly_usd: 0.59, reserved_usd: 0.84, deadline_at: 1 };
  expect(foldRun(['a'], [made]).pod).toBeNull();   // made: nothing to say until it goes
  expect(foldRun(['a'], [made, { v: 1, type: 'pod_deleted', run: 'r1', pod: 'p1', deleted: true, may_still_run: null, cost_usd: 0.31 }]).pod)
    .toEqual({ deleted: true, cost_usd: 0.31, may_still_run: null });
  expect(foldRun(['a'], [{ v: 1, type: 'pod_deleted', run: 'r1', pod: 'p1', deleted: false, may_still_run: 'its deadline was never set', cost_usd: 0.84 }]).pod?.deleted).toBe(false);
});

test('a plan can run when every node has a place and its secrets; downloads are part of running', () => {
  const node: PlanNode = { id: 'a', uses: 'x@1', where: 'native (mps)', why_not: '', cached: false, downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [] };
  const plan = (n: Partial<PlanNode>): Plan => ({ ok: false, estimated_usd: 0, nodes: [{ ...node, ...n }] });
  expect(runnable(plan({}))).toBe(true);
  expect(runnable(plan({ where: null, why_not: 'needs cuda' }))).toBe(false);
  expect(runnable(plan({ missing_secrets: ['ANTHROPIC_API_KEY'] }))).toBe(false);
  expect(runnable(plan({ downloads: [{ id: 'w', source: 'hf://x', size_gb: 1, gated: false, licence_mode: 'academic-only' }] }))).toBe(true);
  // a cached node that has nowhere to run here still blocks (the CLI checks the whole graph), and says why
  expect(blockers(plan({ cached: true, where: null, why_not: 'needs cuda' }))).toEqual(['a cannot run here: needs cuda']);
});

test('turning on a feature that sends data off is the consent to send it, and a plan that does not say what leaves is not run', () => {
  const node: PlanNode = { id: 'captions', uses: 'x@1', where: 'native (cpu)', why_not: '', cached: false, downloads: [], missing_secrets: [], cost_usd: 0.1, cost_note: '', uploads: ['frames'], needs: [], settings: [] };
  const plan = (n: Partial<PlanNode>): Plan => ({ ok: true, estimated_usd: 0.1, nodes: [{ ...node, ...n }] });
  const t = (kinds: string[], service: string | null = null): Ticked => ({ captions: { kinds, service } });
  expect(consentFor(plan({}), t(['frames']))).toEqual({ uploads: { captions: { kinds: ['frames'], service: null } } });   // exactly what it sends
  expect(consentFor(plan({ uploads: [] }), t(['frames']))).toEqual({ uploads: {} });   // nothing to send: none given
  expect(consentFor(plan({}), {})).toEqual({ uploads: {} });   // not ticked by the user: nothing agreed
  // agreeing to frames is not agreeing to the transcript too, nor to sending them to another service
  expect(consentFor(plan({ uploads: ['frames', 'transcript'] }), t(['frames']))).toEqual({ uploads: {} });
  expect(consentFor(plan({ service: 'Other API' }), t(['frames'], 'Anthropic API'))).toEqual({ uploads: {} });
  expect(unagreed(plan({ uploads: ['frames', 'transcript'] }), t(['frames']))).toEqual(['captions']);
  expect(tick(plan({ service: 'Anthropic API' }).nodes[0])).toEqual({ kinds: ['frames'], service: 'Anthropic API' });
  const beforeSettings = plan({});
  delete beforeSettings.nodes[0].settings;   // a CLI from before perception #14: no --allow-uploads
  expect(blockers(beforeSettings)).toEqual(['captions sends data off this machine and this pipeline cannot be told it may (update hyperstudy-perception)']);
  // a new plan: a step that sends no more than when it was ticked stays on; one that sends more (or a default that now
  // sends anything) goes off, its tick with it
  expect(keepChoices(plan({}), new Set(['captions']), t(['frames']))).toEqual({ wanted: new Set(['captions']), ticked: t(['frames']) });
  expect(keepChoices(plan({ uploads: ['frames', 'transcript'] }), new Set(['captions']), t(['frames']))).toEqual({ wanted: new Set(), ticked: {} });
  expect(keepChoices(plan({}), new Set(['captions']), {})).toEqual({ wanted: new Set(), ticked: {} });
  expect(keepChoices(plan({ uploads: [] }), new Set(['captions']), {}).wanted).toEqual(new Set(['captions']));   // sends nothing: stays
  // a step held on for another feature that now sends data off: the feature that brings it goes off (the held-on step
  // cannot be turned on by itself, its box being held)
  const chain: Plan = { ok: true, estimated_usd: 0, nodes: [{ ...node, id: 'faces', uploads: [], cost_usd: 0 },
    { ...node, id: 'summary', uploads: [], cost_usd: 0, needs: ['faces'] }] };
  const cloudFaces: Plan = { ...chain, nodes: chain.nodes.map((n) => n.id === 'faces' ? { ...n, uploads: ['frames'], service: 'Some API' } : n) };
  expect(keepChoices(chain, new Set(['summary']), { summary: { kinds: [], service: null } }).wanted).toEqual(new Set(['summary']));
  expect(keepChoices(cloudFaces, new Set(['summary']), { summary: { kinds: [], service: null } })).toEqual({ wanted: new Set(), ticked: {} });
  expect(keepChoices(cloudFaces, new Set(['summary', 'faces']), { faces: { kinds: ['frames'], service: 'Some API' } }).wanted)
    .toEqual(new Set(['summary', 'faces']));   // the user ticked faces for what it sends: both stay
  const whole = plan({});
  delete whole.nodes[0].needs;   // cannot be chosen from: it runs whole, and blockers keeps it from sending
  expect([...keepChoices(whole, new Set(), {}).wanted]).toEqual(['captions']);
  expect(runnable(plan({}))).toBe(true);
  const older = plan({});
  delete older.nodes[0].uploads;   // a CLI from before plans said what leaves the machine
  expect(blockers(older)).toEqual(['the pipeline does not say what captions sends off this machine (update hyperstudy-perception)']);
});

test('times read as people say them, and a plan totals what will run (not what is cached)', () => {
  expect(duration(1.8)).toBe('2 s');
  expect(duration(96)).toBe('1 min 36 s');
  expect(duration(3725)).toBe('1 h 2 min');
  const node = (id: string, estimate_s: number | null, cached = false): PlanNode => ({ id, uses: 'x@1', where: 'native (cpu)', why_not: '', cached,
    downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], estimate_s, estimate_basis: '' });
  expect(totalEstimate({ ok: true, estimated_usd: 0, nodes: [node('decode', 30, true), node('asr', 2), node('faces', 96)] })).toEqual({ seconds: 98, fastest: 98, unknown: [] });
  expect(totalEstimate({ ok: true, estimated_usd: 0, nodes: [node('asr', 2), node('faces', null)] })).toEqual({ seconds: 2, fastest: 2, unknown: ['faces'] });
});

test('a CLI that gives no estimates shows none, rather than nothing estimated', () => {
  const node: PlanNode = { id: 'asr', uses: 'x@1', where: 'native (cpu)', why_not: '', cached: false, downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [] };
  expect(totalEstimate({ ok: true, estimated_usd: 0, nodes: [node] })).toBeNull();
});

test('turning a feature on runs what it needs too, and says which features need it', () => {
  const node = (id: string, needs: string[], extra: Partial<PlanNode> = {}): PlanNode => ({ id, uses: 'x@1', where: 'native (cpu)', why_not: '', cached: false, downloads: [],
    missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], needs, ...extra });
  const plan: Plan = { ok: true, estimated_usd: 0, nodes: [node('decode', []), node('asr', ['decode']), node('faces', ['decode']),
    node('captions', ['decode', 'asr', 'faces'], { uploads: ['frames'], cost_usd: 0.16 })] };
  expect(picked(plan, new Set(['faces']))).toEqual({ chosen: ['decode', 'faces'], neededBy: { decode: ['faces'] }, only: ['decode', 'faces'] });
  expect(picked(plan, new Set(['captions']))).toEqual({ chosen: ['decode', 'asr', 'faces', 'captions'],
    neededBy: { decode: ['asr', 'faces', 'captions'], asr: ['captions'], faces: ['captions'] }, only: null });
  // a feature turned on by the user is still held on while another needs it (turned off, it would come straight back)
  expect(picked(plan, new Set(['faces', 'captions'])).neededBy.faces).toEqual(['captions']);
  expect(picked(plan, new Set(['decode', 'faces'])).neededBy).toEqual({ decode: ['faces'] });
  expect(picked(plan, new Set()).chosen).toEqual([]);
  expect([...defaultFeatures(plan)]).toEqual(['decode', 'asr', 'faces']);   // captions sends data off and costs money
  const old = { ...plan, nodes: plan.nodes.map(({ needs: _, ...n }) => n) };
  expect([...defaultFeatures(old)]).toEqual(['decode', 'asr', 'faces', 'captions']);   // no needs: the whole graph
  // ...which cannot run while a step in it sends data off: nobody chose that step
  expect(blockers(old)).toEqual(['captions sends frames off this machine and this pipeline cannot leave it out (update hyperstudy-perception)']);
  // a free feature that needs one that sends data off is not on by default either: it would bring the other along
  const summary = node('summary', ['captions']);
  expect([...defaultFeatures({ ...plan, nodes: [...plan.nodes, summary] })]).toEqual(['decode', 'asr', 'faces']);
  // ...nor can it be turned on until captions is: sending is chosen by turning on the step that sends
  const withSummary = { ...plan, nodes: [...plan.nodes, summary] };
  expect(mustTurnOnFirst(withSummary, new Set(['decode']), 'summary')).toEqual(['captions']);
  expect(mustTurnOnFirst(withSummary, new Set(['decode', 'captions']), 'summary')).toEqual([]);
  expect(mustTurnOnFirst(withSummary, new Set(), 'captions')).toEqual([]);   // the step that sends is turned on itself
});

test('a setting\'s choices show their price when the cost depends on them, and settings go only for steps that run', () => {
  const s: Setting = { key: 'model', description: '', value: 'claude-haiku-5-5', choices: ['claude-haiku-5-5', 'claude-opus-5-5'],
    prices: { 'claude-haiku-5-5': 0.003, 'claude-opus-5-5': 0.12 }, per: 'shot' };
  expect(choiceLabel(s, 'claude-haiku-5-5')).toBe('Claude Haiku 5.5, $0.003 per shot');
  expect(choiceLabel(s, 'claude-opus-5-5')).toBe('Claude Opus 5.5, $0.12 per shot');
  expect(choiceLabel({ ...s, prices: null, per: null }, 'low')).toBe('low');
  expect(settingsFor({ captions: { model: 'claude-opus-5-5' }, faces: {} }, ['decode', 'faces'])).toEqual({ faces: {} });
});

test('places are sent only for the steps that run (the CLI refuses a place for a node --only left out)', () => {
  expect(placesFor({ faces: 'native:cpu', asr: 'native:cpu' }, ['decode', 'asr'])).toEqual({ asr: 'native:cpu' });
});

test('steps can be chosen only when the plan says what each needs (a CLI from before it did would run a step without its inputs)', () => {
  const node = (id: string, needs?: string[]): PlanNode => ({ id, uses: 'x@1', where: 'native (cpu)', why_not: '', cached: false, downloads: [],
    missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], ...(needs ? { needs } : {}) });
  expect(canPick({ ok: true, estimated_usd: 0, nodes: [node('decode', []), node('faces', ['decode'])] })).toBe(true);
  expect(canPick({ ok: true, estimated_usd: 0, nodes: [node('decode'), node('faces')] })).toBe(false);
});

test('each place in the menu says how long the step would take there, when the plan says', () => {
  const node: PlanNode = { id: 'faces', uses: 'x@1', where: 'native (mps)', why_not: '', cached: false, downloads: [], missing_secrets: [],
    cost_usd: 0, cost_note: '', uploads: [], options: ['native:mps', 'native:cpu'],
    estimates: { 'native:mps': { estimate_s: 96, estimate_basis: '' }, 'native:cpu': { estimate_s: null, estimate_basis: '' } } };
  expect(placeLabel(node, 'native:mps')).toBe('Apple GPU, about 1 min 36 s');
  expect(placeLabel(node, 'native:cpu')).toBe('CPU, no estimate yet');
  expect(placeLabel({ ...node, estimates: undefined }, 'native:cpu')).toBe('CPU');   // an older CLI
});

test('places read as people say them', () => {
  expect(placeName('native:mps')).toBe('Apple GPU');
  expect(placeName('native:cpu')).toBe('CPU');
  expect(placeName('ssh:cuda')).toBe('NVIDIA GPU on ssh');
  expect(placeName('native:tpu')).toBe('tpu');
});

test('steps start after what they need, side by side otherwise, and the time is a range between the two ways of running', () => {
  const node = (id: string, needs: string[], estimate_s: number | null, cached = false): PlanNode => ({ id, uses: 'x@1', where: 'native (cpu)', why_not: '',
    cached, downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], needs, estimate_s, estimate_basis: '' });
  const plan: Plan = { ok: true, estimated_usd: 0, nodes: [node('decode', [], 30, true), node('asr', ['decode'], 2), node('faces', ['decode'], 96),
    node('captions', ['decode', 'asr', 'faces'], 176)] };
  expect(schedule(plan)).toEqual({ asr: { start: 0, seconds: 2 }, faces: { start: 0, seconds: 96 }, captions: { start: 96, seconds: 176 } });
  expect(totalEstimate(plan)).toEqual({ seconds: 274, fastest: 272, unknown: [] });
  const unknown = { ...plan, nodes: plan.nodes.map((n) => n.id === 'faces' ? { ...n, estimate_s: null } : n) };
  expect(schedule(unknown).captions).toEqual({ start: 2, seconds: 176 });   // a step with no estimate holds nothing up
  expect(totalEstimate(unknown)).toEqual({ seconds: 178, fastest: 178, unknown: ['faces'] });
});

test('a plan that does not say what each step needs is drawn one step after another, not all at once', () => {
  const node = (id: string, estimate_s: number, cached = false): PlanNode => ({ id, uses: 'x@1', where: 'native (cpu)', why_not: '', cached,
    downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], estimate_s, estimate_basis: '' });
  const plan: Plan = { ok: true, estimated_usd: 0, nodes: [node('decode', 30, true), node('asr', 2), node('faces', 96)] };
  expect(schedule(plan)).toEqual({ asr: { start: 0, seconds: 2 }, faces: { start: 2, seconds: 96 } });
  expect(totalEstimate(plan)).toEqual({ seconds: 98, fastest: 98, unknown: [] });   // no range the app cannot vouch for
});

// --- other machines (perception #15/#16): a lab server over SSH, a cloud GPU ---------------------------------------

const PLACES = { 'native:mps': { title: 'This machine', remote: false, accelerator: 'mps' }, 'native:cpu': { title: 'This machine', remote: false, accelerator: 'cpu' }, 'ssh-lab:cuda': { title: 'lab (SSH)', remote: true, accelerator: 'cuda' },
  'cloud:cuda': { title: 'Cloud GPU (AWS L4)', remote: true, accelerator: 'cuda' } };
const remoteNode = (place: string, over: Partial<PlanNode> = {}): PlanNode => {
  const estimates = {
    'native:mps': { estimate_s: 96, estimate_basis: 'median of 3 runs', cost_usd: 0, uploads: [], upload_to: null },
    'ssh-lab:cuda': { estimate_s: null, estimate_basis: 'no runs yet', cost_usd: 0, uploads: ['video'], upload_to: 'lab (SSH)' },
    'cloud:cuda': { estimate_s: null, estimate_basis: 'no runs yet', cost_usd: 0.4888, uploads: ['video'], upload_to: 'Cloud GPU (AWS L4)' },
  } as Record<string, { estimate_s: number | null; estimate_basis: string; cost_usd: number; uploads: string[]; upload_to: string | null }>;
  const e = estimates[place];
  return { id: 'faces', uses: 'vision.face-track@1.0.0', where: place, why_not: '', cached: false, downloads: [], missing_secrets: [], cost_usd: e.cost_usd, cost_note: '',
           uploads: e.uploads, upload_to: e.upload_to, place, options: Object.keys(estimates), estimates, needs: ['decode'], settings: [], ...over };
};
const decodeNode = (over: Partial<PlanNode> = {}): PlanNode => ({ id: 'decode', uses: 'core.decode@1.0.0', where: 'native (cpu)', why_not: '', cached: false, downloads: [],
  missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], upload_to: null, place: 'native:cpu', options: ['native:cpu'], needs: [], settings: [], ...over });
const planOf = (...nodes: PlanNode[]): Plan => ({ ok: true, estimated_usd: 0, nodes, places: PLACES, max_cost_usd: 0.5 });

test('choosing another machine for a step is the choice to send it that step\'s inputs, and only to that machine', () => {
  const here = planOf(decodeNode(), remoteNode('native:mps'));
  expect(placeTick(here.nodes[1], 'ssh-lab:cuda')).toEqual({ kinds: ['video'], service: 'lab (SSH)' });
  const ticked: Ticked = { faces: placeTick(here.nodes[1], 'ssh-lab:cuda')! };
  const there = planOf(decodeNode(), remoteNode('ssh-lab:cuda'));
  expect(unagreed(there, ticked)).toEqual([]);
  expect(consentFor(there, ticked).uploads).toEqual({ faces: { kinds: ['video'], service: 'lab (SSH)' } });
  // agreeing to the lab server is not agreeing to the cloud, nor is any agreement left when nothing was chosen
  expect(unagreed(planOf(decodeNode(), remoteNode('cloud:cuda')), ticked)).toEqual(['faces']);
  expect(unagreed(there, {})).toEqual(['faces']);
  // a plan from before perception #15 says nothing of where a place sends: choosing it agrees to nothing
  expect(placeTick({ ...here.nodes[1], estimates: { 'ssh-lab:cuda': { estimate_s: null, estimate_basis: '' } } }, 'ssh-lab:cuda')).toBeNull();
});

test('a step on another machine sends its inputs there even when they hold none of the kinds', () => {
  const n = remoteNode('ssh-lab:cuda', { uploads: [] });
  expect(dest(n)).toBe('lab (SSH)');
  expect(sends(n)).toBe(true);
  expect(unagreed(planOf(n), {})).toEqual(['faces']);
  expect(consentFor(planOf(n), { faces: { kinds: [], service: 'lab (SSH)' } }).uploads).toEqual({ faces: { kinds: [], service: 'lab (SSH)' } });
  // older plans: the API's service is where kinds go
  expect(dest({ ...decodeNode(), upload_to: undefined, uploads: ['frames'], service: 'Anthropic API' })).toBe('Anthropic API');
  expect(sends({ ...decodeNode(), upload_to: undefined })).toBe(false);
  // kinds with no destination still go to the API: never shown, or agreed, as going nowhere
  expect(dest({ ...decodeNode(), upload_to: null, uploads: ['frames'], service: 'Anthropic API' })).toBe('Anthropic API');
});

test('the agreement a chosen place gave stands while the place does, for a step held on for another feature too', () => {
  // decode (held on for faces) moved to the lab server: faces stays on, and decode's agreement with it
  const decodeThere = decodeNode({ place: 'ssh-lab:cpu', uploads: ['video'], upload_to: 'lab (SSH)' });
  const plan = planOf(decodeThere, remoteNode('native:mps'));
  const ticked: Ticked = { decode: { kinds: ['video'], service: 'lab (SSH)' } };
  expect(keepChoices(plan, new Set(['faces']), ticked, ['decode'])).toEqual({ wanted: new Set(['faces']), ticked });
  // without the place, the tick would not stand for a step that is not itself a feature: the next plan turns faces off
  const after = keepChoices(plan, new Set(['faces']), ticked, []);
  expect(after.ticked).toEqual({});
  expect(keepChoices(plan, after.wanted, after.ticked, []).wanted).toEqual(new Set());
  // nor does a step whose sending was agreed by its place keep a feature waiting to be turned on
  expect(mustTurnOnFirst(plan, new Set(), 'faces', ticked)).toEqual([]);
  expect(mustTurnOnFirst(plan, new Set(), 'faces', {})).toEqual(['decode']);
});

test('a plan that puts a step on another machine without saying where its inputs go is not run', () => {
  const { upload_to: _, ...unsaid } = remoteNode('ssh-lab:cuda');
  expect(blockers(planOf(decodeNode(), unsaid))).toEqual(['the pipeline does not say where faces sends its inputs on ssh-lab:cuda (update hyperstudy-perception)']);
  expect(blockers(planOf(decodeNode(), remoteNode('ssh-lab:cuda')))).toEqual([]);
  expect(blockers(planOf(decodeNode(), remoteNode('native:mps')))).toEqual([]);
  // kinds sent to nowhere: the gate refuses this plan, so the dialog does not offer the run
  const nowhere = { ...decodeNode(), id: 'captions', uploads: ['frames'], upload_to: null, service: 'Anthropic API' };
  expect(blockers(planOf(decodeNode(), nowhere))).toEqual(['the pipeline does not say where captions sends frames (update hyperstudy-perception)']);
});

test('places read as the plan names them, with what each would take and cost', () => {
  const n = remoteNode('native:mps');
  expect(placeName('ssh-lab:cuda', PLACES)).toBe('NVIDIA GPU on lab (SSH)');
  expect(placeName('cloud:cuda', PLACES)).toBe('Cloud GPU (AWS L4)');
  expect(placeName('ssh-lab:cuda')).toBe('NVIDIA GPU on lab');      // a plan without titles
  expect(placeLabel(n, 'native:mps', PLACES)).toBe('Apple GPU, about 1 min 36 s');
  expect(placeLabel(n, 'cloud:cuda', PLACES)).toBe('Cloud GPU (AWS L4), no estimate yet, up to $0.49');
});

test('a run\'s spending cap covers the graph\'s APIs and each cloud machine a step runs on', () => {
  const plan = planOf(decodeNode(), remoteNode('cloud:cuda'));
  expect(spendingCap(plan, ['decode', 'faces'])).toBe(0.99);                 // 0.50 + 0.4888, up to the cent
  expect(spendingCap(plan, ['decode'])).toBe(0.5);                            // faces does not run
  expect(spendingCap(planOf(decodeNode(), remoteNode('cloud:cuda', { cached: true })), ['decode', 'faces'])).toBe(0.99);   // its cache may be gone
  expect(spendingCap({ ...plan, max_cost_usd: undefined }, ['decode', 'faces'])).toBeNull();   // the CLI keeps the graph's
  // the user's own limit for the API steps stands in for the graph's, above it or below
  expect(spendingCap(plan, ['decode', 'faces'], 28.99)).toBe(29.48);
  expect(spendingCap(plan, ['decode'], 0.1)).toBe(0.1);
  // an API step's price is its own cost, which the graph's cap limits: it never raises the cap, nor reads as a ceiling
  const captions: PlanNode = { ...decodeNode(), id: 'captions', service: 'Anthropic API', uploads: ['frames'], upload_to: 'Anthropic API', cost_usd: 4,
    estimates: { 'native:cpu': { estimate_s: null, estimate_basis: '', cost_usd: 4, uploads: ['frames'], upload_to: 'Anthropic API' } } };
  expect(spendingCap(planOf(decodeNode(), captions), ['decode', 'captions'])).toBe(0.5);
  // what the API steps that will run cost: not a machine's price, a step left out, or one served from the cache
  expect(apiCost(planOf(decodeNode(), captions), ['decode', 'captions'])).toBe(4);
  expect(apiCost(planOf(decodeNode(), captions), ['decode'])).toBe(0);
  expect(apiCost(planOf(decodeNode(), { ...captions, cached: true }), ['decode', 'captions'])).toBe(0);
  expect(apiCost(plan, ['decode', 'faces'])).toBe(0);
  // a sum of estimates is held to a limit in whole cents: 0.1 + 0.2 is not above 0.30
  expect(upToCent(apiCost(planOf({ ...captions, cost_usd: 0.1 }, { ...captions, id: 'ocr', cost_usd: 0.2 }), ['captions', 'ocr']))).toBe(0.3);
  // a pipeline whose plan does not say the graph's cap is sent none, the user's limit included
  expect(spendingCap({ ...plan, max_cost_usd: undefined }, ['decode'], 2)).toBeNull();
  expect(placeLabel(captions, 'native:cpu', PLACES)).toBe('CPU, no estimate yet');
  // nor does a price for a place on this machine
  const here = decodeNode({ estimates: { 'native:cpu': { estimate_s: null, estimate_basis: '', cost_usd: 2, uploads: [], upload_to: null } } });
  expect(spendingCap(planOf(here), ['decode'])).toBe(0.5);
});


test('a key the command line already finds is said so, and one the app holds needs nothing more', () => {
  const k = (name: string, label: string, stored: boolean) => ({ name, label, purpose: '', url: '', stored });
  const keys = [k('RUNPOD_API_KEY', 'RunPod', true), k('ANTHROPIC_API_KEY', 'Anthropic', false), k('HF_TOKEN', 'Hugging Face', false)];
  const cli = { keys: [{ name: 'HF_TOKEN', source: '~/.config/hyperstudy/hf.env' }, { name: 'RUNPOD_API_KEY', source: 'environment' }], problems: [] };
  const rows = keyRows(keys, cli);
  expect(rows.map((r) => r.elsewhere)).toEqual([null, null, '~/.config/hyperstudy/hf.env']);   // the app's own wins
  expect(keysText(rows)).toBe('Set: RunPod, Hugging Face. Not set: Anthropic');
  expect(keysText(keyRows(keys, null))).toBe('Set: RunPod. Not set: Anthropic, Hugging Face');   // a pipeline from before `keys`
});

test('a Claude model is called by its name; other choices stay as they are', async () => {
  const { choiceName, choiceLabel } = await import('./pipeline');
  expect(choiceName('claude-haiku-5-5')).toBe('Claude Haiku 5.5');
  expect(choiceName('claude-opus-5')).toBe('Claude Opus 5');
  expect(choiceName('medium')).toBe('medium');
  expect(choiceLabel({ key: 'model', description: '', value: null, choices: [], prices: { 'claude-opus-5-5': 0.12 }, per: 'shot' }, 'claude-opus-5-5')).toBe('Claude Opus 5.5, $0.12 per shot');
});

// --- a feature in several steps (perception #45: part_of): objects is its names, its tracks and itself ---------------

const step = (id: string, needs: string[], extra: Partial<PlanNode> = {}): PlanNode => ({ id, uses: `x.${id}@1`, where: 'native (cpu)', why_not: '',
  cached: false, downloads: [], missing_secrets: [], cost_usd: 0, cost_note: '', uploads: [], needs, settings: [], ...extra });
const api = { uploads: ['frames', 'faces'], service: 'Anthropic API', upload_to: 'Anthropic API' };
// a feature in several steps, one of them with an API: objects as the full graph had it before perception #51 named
// its things in the captions call (the rules hold for any such feature)
const objectsPlan: Plan = { ok: true, estimated_usd: 0, nodes: [step('decode', []), step('faces', ['decode']),
  step('objects_names', ['decode'], { ...api, part_of: 'objects', cost_usd: 0.02 }),
  step('objects_track', ['decode', 'faces', 'objects_names'], { part_of: 'objects', place: 'native:mps', options: ['native:mps'] }),
  step('objects', ['decode', 'faces', 'objects_track'], { ...api, cost_usd: 0.08 }), step('gaze', ['faces'], { optional_needs: ['objects'] } as Partial<PlanNode>)] };

test("a step part of a feature is in that feature's row, and a pipeline that does not say so has a row for each step", () => {
  expect(featureOf(objectsPlan, 'objects_track')).toBe('objects');
  expect(featureOf(objectsPlan, 'objects')).toBe('objects');
  expect(featureOf(objectsPlan, 'faces')).toBe('faces');
  expect(stepsOf(objectsPlan, 'objects')).toEqual(['objects_names', 'objects_track', 'objects']);
  expect(stepsOf(objectsPlan, 'faces')).toEqual(['faces']);
  expect(featureRows(objectsPlan, []).map((n) => n.id)).toEqual(['decode', 'faces', 'objects', 'gaze']);
  // a feature the plan lacks (a graph without it): its steps are rows of their own
  const alone = { ...objectsPlan, nodes: objectsPlan.nodes.filter((n) => n.id !== 'objects') };
  expect(featureOf(alone, 'objects_track')).toBe('objects_track');
  expect(featureRows(alone, []).map((n) => n.id)).toEqual(['decode', 'faces', 'objects_names', 'objects_track', 'gaze']);
  // a step another feature needs while its own is off runs, so it has its row (and so do the steps it needs), where it
  // says what needs it
  const needed = { ...objectsPlan, nodes: [...objectsPlan.nodes, step('summary', ['objects_track'])] };
  expect(featureRows(needed, picked(needed, new Set(['summary'])).chosen).map((n) => n.id))
    .toEqual(['decode', 'faces', 'objects_names', 'objects_track', 'objects', 'gaze', 'summary']);
  const older = { ...objectsPlan, nodes: objectsPlan.nodes.map(({ part_of: _, ...n }) => n) };
  expect(featureRows(older, []).map((n) => n.id)).toEqual(['decode', 'faces', 'objects_names', 'objects_track', 'objects', 'gaze']);
});

test('turning on a feature in several steps turns them all on, agrees to what each sends, and none is asked for first', () => {
  expect(picked(objectsPlan, new Set(['objects'])).chosen).toEqual(['decode', 'faces', 'objects_names', 'objects_track', 'objects']);
  // its names send frames: before, Objects waited for Object names to be turned on first
  expect(mustTurnOnFirst(objectsPlan, new Set(), 'objects')).toEqual([]);
  const older = { ...objectsPlan, nodes: objectsPlan.nodes.map(({ part_of: _, ...n }) => n) };
  expect(mustTurnOnFirst(older, new Set(), 'objects')).toEqual(['objects_names']);
  const ticked = tickFeature(objectsPlan, 'objects');
  expect(ticked).toEqual({ objects_names: { kinds: ['frames', 'faces'], service: 'Anthropic API' }, objects_track: { kinds: [], service: null },
    objects: { kinds: ['frames', 'faces'], service: 'Anthropic API' } });
  const active = { ...objectsPlan, nodes: objectsPlan.nodes.filter((n) => picked(objectsPlan, new Set(['objects'])).chosen.includes(n.id)) };
  expect(unagreed(active, ticked)).toEqual([]);
  expect(Object.keys(consentFor(active, ticked).uploads)).toEqual(['objects_names', 'objects']);
  // the feature is off by default (it sends data off), and its steps are never on by themselves
  expect([...defaultFeatures(objectsPlan)]).toEqual(['decode', 'faces', 'gaze']);
  const freeTrack = { ...objectsPlan, nodes: objectsPlan.nodes.map((n) => n.id === 'objects_track' ? { ...n, needs: ['decode'] } : n) };
  expect(defaultFeatures(freeTrack).has('objects_track')).toBe(false);
  // a new plan keeps the feature, and its steps' ticks with it
  expect(keepChoices(objectsPlan, new Set(['objects']), ticked)).toEqual({ wanted: new Set(['objects']), ticked });
  const more = { ...objectsPlan, nodes: objectsPlan.nodes.map((n) => n.id === 'objects_names' ? { ...n, uploads: ['frames', 'faces', 'transcript'] } : n) };
  expect(keepChoices(more, new Set(['objects']), ticked)).toEqual({ wanted: new Set(), ticked: {} });   // a step sends more: off
});

test("a feature's row is in the state of its steps: running between them, failed if one failed, done when all are", () => {
  const s = (state: NodeState['state'], message = ''): NodeState => ({ state, message });
  expect(featureState([s('waiting'), s('waiting')])).toEqual(s('waiting'));
  expect(featureState([s('succeeded', '3 s'), s('running', 'attempt 1 on native (mps)'), s('waiting')])).toEqual(s('running', 'attempt 1 on native (mps)'));
  expect(featureState([s('succeeded', '3 s'), s('waiting')])).toEqual(s('running'));
  expect(featureState([s('cached'), s('retrying', 'retry in 2 s')])).toEqual(s('retrying', 'retry in 2 s'));
  expect(featureState([s('succeeded'), s('failed', 'HF_TOKEN not granted'), s('canceled')])).toEqual(s('failed', 'HF_TOKEN not granted'));
  expect(featureState([s('succeeded'), s('canceled')])).toEqual(s('canceled'));
  expect(featureState([s('cached'), s('succeeded', '9 s')])).toEqual(s('succeeded', '9 s'));
  expect(featureState([s('cached'), s('cached')])).toEqual(s('cached'));
});

test("Settings lists a feature's steps in its row, each model once, a download only where it has a source", () => {
  const info = (node: string, title: string, extra: Partial<StepInfo> = {}): StepInfo => ({ node, title, service: null, secrets: [], settings: [], ...extra });
  const steps = [info('vision.faces@1.0.0', 'Face tracks'), info('vision.objects@2.0.0', 'Objects', { service: 'Anthropic API' }),
    info('vision.objects-names@1.0.0', 'Object names', { part_of: 'vision.objects' }), info('vision.objects-track@1.0.0', 'Object tracks', { part_of: 'vision.objects' })];
  expect(stepGroups(steps).map((g) => [g.step.title, g.parts.map((p) => p.title)])).toEqual([['Face tracks', ['Face tracks']],
    ['Objects', ['Objects', 'Object names', 'Object tracks']]]);
  // a part of a step the pipeline does not list, or a pipeline that does not say: a row each
  expect(stepGroups(steps.slice(2)).map((g) => g.step.title)).toEqual(['Object names', 'Object tracks']);
  const m = (node: string, id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ node, id, source: null, size_gb: null, gated: false, licence_mode: 'commercial-ok', ...extra });
  const sam = m('vision.objects-track@1.0.0', 'facebook/sam3', { source: 'hf://facebook/sam3@3c87', size_gb: 3.44, gated: true });
  expect(oncePerModel([m('vision.objects@2.0.0', 'claude-haiku-5-5'), m('vision.objects@2.0.0', 'facebook/sam3', { size_gb: 9 }),
    m('vision.objects-names@1.0.0', 'claude-haiku-5-5'), sam])).toEqual([m('vision.objects@2.0.0', 'claude-haiku-5-5'), sam]);
  expect(oncePerModel([m('a@1', 'x', { size_gb: 2 })])).toEqual([m('a@1', 'x', { size_gb: 2 })]);   // kept, though no download (Models: downloadSize)
});

test("a feature that is off is not held off by another feature that needs one of its steps", () => {
  // summary (free) needs the tracks, not Objects: Objects can still be turned on, and once on is held by nothing
  const plan = { ...objectsPlan, nodes: [...objectsPlan.nodes.map((n) => n.id === 'objects_track' ? { ...n, needs: ['decode'] } : n), step('summary', ['objects_track'])] };
  const off = picked(plan, defaultFeatures(plan));
  expect(off.chosen).toContain('objects_track');
  expect(neededFeature(plan, off.neededBy, 'objects')).toEqual([]);
  expect(neededFeature(plan, picked(plan, new Set(['objects', 'summary'])).neededBy, 'objects')).toEqual([]);
  // the feature itself needed by another: held on
  const gaze = { ...objectsPlan, nodes: [...objectsPlan.nodes, step('layers', ['objects'])] };
  expect(neededFeature(gaze, picked(gaze, new Set(['layers'])).neededBy, 'objects')).toEqual(['layers']);
});

test("a step that sends beyond what its feature sends is not agreed to with it: it is turned on by itself", () => {
  // the names would send the transcript to another API: ticking Objects is not the choice to send that
  const other = { ...objectsPlan, nodes: objectsPlan.nodes.map((n) => n.id === 'objects_names'
    ? { ...n, uploads: ['frames', 'transcript'], service: 'Other API', upload_to: 'Other API' } : n) };
  expect(featureOf(other, 'objects_names')).toBe('objects_names');
  expect(featureOf(other, 'objects_track')).toBe('objects');                   // it sends nothing: still Objects'
  expect(Object.keys(tickFeature(other, 'objects'))).toEqual(['objects_track', 'objects']);
  expect(mustTurnOnFirst(other, new Set(), 'objects')).toEqual(['objects_names']);
  expect(featureRows(other, []).map((n) => n.id)).toEqual(['decode', 'faces', 'objects_names', 'objects', 'gaze']);
  // the tracks on a lab server the user chose for them send it their inputs: agreed to by choosing it, so still Objects'
  const lab: Plan = { ...objectsPlan, places: { 'ssh-lab:cuda': { title: 'lab (SSH)', remote: true, accelerator: 'cuda' } },
    nodes: objectsPlan.nodes.map((n) => n.id === 'objects_track' ? { ...n, place: 'ssh-lab:cuda', uploads: ['video'], upload_to: 'lab (SSH)' } : n) };
  expect(featureOf(withMoves(lab, { objects_track: 'ssh-lab:cuda' }), 'objects_track')).toBe('objects');
});

test("a step turned on by itself keeps its tick when a new plan makes it part of a feature", () => {
  const other = { ...objectsPlan, nodes: objectsPlan.nodes.map((n) => n.id === 'objects_names'
    ? { ...n, uploads: ['frames', 'transcript'], service: 'Other API', upload_to: 'Other API' } : n) };
  const names = { objects_names: tick(other.nodes.find((n) => n.id === 'objects_names')!) };
  expect(keepChoices(other, new Set(['objects_names']), names).ticked).toEqual(names);
  // now it sends only what objects does (its feature's again); it was turned on by itself, and stays so, with its tick
  const sameKinds = { objects_names: { kinds: ['frames', 'faces'], service: 'Anthropic API' } };
  expect(keepChoices(objectsPlan, new Set(['objects_names']), sameKinds)).toEqual({ wanted: new Set(['objects_names']), ticked: sameKinds });
});

test("a step on another machine is agreed to with its feature only when the user chose that machine for it", () => {
  const places = { 'ssh-lab:cuda': { title: 'lab (SSH)', remote: true, accelerator: 'cuda' } };
  const lab = (moved: boolean): Plan => ({ ...objectsPlan, places, nodes: objectsPlan.nodes.map((n) => n.id === 'objects_track'
    ? { ...n, place: 'ssh-lab:cuda', options: ['native:mps', 'ssh-lab:cuda'], uploads: ['video'], upload_to: 'lab (SSH)' } : n) });
  expect(featureOf(lab(false), 'objects_track')).toBe('objects_track');                    // the plan put it there, whatever its order
  expect(featureOf(withMoves(lab(false), { objects_track: 'ssh-lab:cuda' }), 'objects_track')).toBe('objects');
  expect(featureOf(withMoves(lab(false), { objects_track: 'native:mps' }), 'objects_track')).toBe('objects_track');   // not where it was put
});

test("turning a feature off keeps the agreement a machine chosen for one of its steps gave, while the place stands", () => {
  const ticked: Ticked = { objects_names: { kinds: ['frames', 'faces'], service: 'Anthropic API' }, objects_track: { kinds: ['video'], service: 'lab (SSH)' },
    objects: { kinds: ['frames', 'faces'], service: 'Anthropic API' }, faces: { kinds: [], service: null } };
  expect(untickFeature(objectsPlan, ticked, 'objects', ['objects_track'])).toEqual({ objects_track: ticked.objects_track, faces: ticked.faces });
  expect(untickFeature(objectsPlan, ticked, 'objects', [])).toEqual({ faces: ticked.faces });
});

test("a feature whose run ended between its steps is not still running", () => {
  const s = (state: NodeState['state']): NodeState => ({ state, message: '' });
  expect(featureState([s('succeeded'), s('waiting')], true)).toEqual(s('waiting'));
  expect(featureState([s('succeeded'), s('succeeded')], true)).toEqual(s('succeeded'));
});

const stepInfo = (node: string, secrets: string[]) => ({ node, title: node, service: null, secrets, settings: [] });
const kept = (name: string, label: string, stored: boolean) => ({ name, label, purpose: '', url: '', stored });
const keptKeys = [kept('RUNPOD_API_KEY', 'RunPod', true), kept('ANTHROPIC_API_KEY', 'Anthropic', true), kept('HF_TOKEN', 'Hugging Face', false), kept('OPENAI_API_KEY', 'OpenAI', false)];
test('keysSent names the keys the steps declare that are set here, in the keychain or found by the pipeline', () => {
  const steps = [stepInfo('vlm.shot-captions@1.0.0', ['ANTHROPIC_API_KEY']), stepInfo('audio.diarize@1.1.0', ['HF_TOKEN']),
                 stepInfo('audio.prosody-captions@1.0.0', ['OPENAI_API_KEY'])];
  expect(keysSent(steps, keptKeys, null)).toEqual(['Anthropic']);                    // RunPod's is no step's: never sent
  expect(keysSent(steps, keptKeys, { keys: [{ name: 'HF_TOKEN', source: '~/.cache/huggingface/token' }, { name: 'OPENAI_API_KEY', source: 'environment' }],
    problems: [] })).toEqual(['Anthropic', 'Hugging Face', 'OpenAI']);
});
test('keysSent names none when no step is known or none of their keys is set', () => {
  expect(keysSent(null, keptKeys, null)).toEqual([]);
  expect(keysSent([stepInfo('audio.diarize@1.1.0', ['HF_TOKEN'])], keptKeys, null)).toEqual([]);
});

test("Settings lists the steps the full graph runs, not every step registered; all of them if the pipeline does not say", () => {
  const info = (node: string): StepInfo => ({ node, title: 'Shot captions', service: 'Anthropic API', secrets: ['ANTHROPIC_API_KEY'], settings: [] });
  const m = (node: string): ModelInfo => ({ node, id: 'claude-haiku-5-5', source: null, size_gb: null, gated: false, licence_mode: 'api-terms' });
  const listing = { models: [m('vlm.shot-captions@1.0.0'), m('vlm.shot-captions-objects@1.0.0')],
    nodes: [info('vlm.shot-captions@1.0.0'), info('vlm.shot-captions-objects@1.0.0')] };
  expect(ofGraph(listing, ['core.decode@1.1.0', 'vlm.shot-captions-objects@1.0.0'])).toEqual({
    models: [m('vlm.shot-captions-objects@1.0.0')], nodes: [info('vlm.shot-captions-objects@1.0.0')] });
  expect(ofGraph(listing, null)).toBe(listing);
  expect(ofGraph({ models: listing.models, nodes: null }, ['vlm.shot-captions@1.0.0'])).toEqual({ models: [m('vlm.shot-captions@1.0.0')], nodes: null });
});

test('an amount said as at most goes up to the cent, as the cap Rust raises does', () => {
  expect(upToCent(0.8312)).toBe(0.84);     // shown $0.83 before, while the cap allowed $0.84
  expect(upToCent(0.84)).toBe(0.84);       // on the cent: stays
  expect(upToCent(0.1 + 0.2)).toBe(0.3);   // 0.30000000000000004: the cent it is
  expect(upToCent(0)).toBe(0);
});

describe('what a key is needed for', () => {
  // as perception 0.1.6 lists them: Object names is part of Objects, so it is said once, as Objects
  const step = (node: string, title: string, secrets: string[], part_of: string | null = null): StepInfo =>
    ({ node, title, service: secrets.includes('ANTHROPIC_API_KEY') ? 'Anthropic API' : null, secrets, settings: [], part_of });
  const steps = [step('audio.asr@1.1.0', 'Speech transcript', []), step('vlm.shot-captions-objects@1.0.0', 'Shot captions', ['ANTHROPIC_API_KEY']),
    step('vision.objects@2.0.0', 'Objects', ['ANTHROPIC_API_KEY']), step('vision.objects-names@1.0.0', 'Object names', ['ANTHROPIC_API_KEY'], 'vision.objects'),
    step('vision.objects-track@1.0.0', 'Object tracks', ['HF_TOKEN'], 'vision.objects')];
  test('the shot captions are where on-screen text comes from; a feature is named once', () => {
    expect(neededFor(steps, 'ANTHROPIC_API_KEY')).toEqual(['scene descriptions', 'on-screen text', 'objects']);
    expect(listed(neededFor(steps, 'ANTHROPIC_API_KEY'))).toBe('scene descriptions, on-screen text and objects');
    expect(givesOf('vlm.shot-captions@1.0.0')).toBe('scene descriptions and on-screen text');
    expect(givesOf('vision.face-track@1.4.0')).toBeNull();
  });
  test('a feature that needs the key only in one of its parts is still named, as itself', () => {
    const parts = [step('vision.objects@2.0.0', 'Objects', []), step('vision.objects-names@1.0.0', 'Object names', ['ANTHROPIC_API_KEY'], 'vision.objects')];
    expect(neededFor(parts, 'ANTHROPIC_API_KEY')).toEqual(['objects']);
    expect(neededFor([step('vision.objects-names@1.0.0', 'Object names', ['ANTHROPIC_API_KEY'], 'vision.objects')], 'ANTHROPIC_API_KEY')).toEqual(['object names']);   // its feature not listed
    expect(neededFor(steps, 'OPENAI_API_KEY')).toEqual([]);
  });
});

test('a run shown as it ended counts every finished step as done: one the cache answered, one it was given', () => {
  const status = { run: 'r', status: 'failed', tasks: [
    { node: 'decode', state: 'cached', error: null }, { node: 'asr', state: 'succeeded', error: null },
    { node: 'captions', state: 'failed', error: 'cut off' }, { node: 'objects', state: 'canceled', error: 'an upstream node failed' },
    { node: 'gaze', state: 'pending', error: null }] };
  const view = foldRun(['decode', 'asr', 'captions', 'objects', 'gaze'], endedAs(status));
  expect(Object.fromEntries(Object.entries(view.nodes).map(([n, s]) => [n, s.state])))
    .toEqual({ decode: 'cached', asr: 'succeeded', captions: 'failed', objects: 'canceled', gaze: 'waiting' });
  expect(view.nodes.captions.message).toBe('cut off');
  expect([view.run, view.status]).toEqual(['r', 'failed']);
  // continued: how it ended is past, and what did not finish waits again
  const on = foldRun(['decode', 'asr', 'captions', 'objects', 'gaze'], [...endedAs(status), { v: 1, type: 'continued' }]);
  expect([on.run, on.status, on.nodes.decode.state, on.nodes.asr.state, on.nodes.captions.state, on.nodes.objects.state])
    .toEqual([null, null, 'cached', 'succeeded', 'waiting', 'waiting']);
});
