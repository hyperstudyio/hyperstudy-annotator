# Annotator backend: running the pipeline, keeping corrections, analysis, HyperStudy

Status: plan, 2026-10-24. Follows the Svelte port (PORT_PLAN.md: steps 1-8 done; step 9, checking the native
dialogs by hand, is still open).

## Decisions (2026-10-24)

- **Audience.** The standalone app is for independent researchers. It must also be able to augment HyperStudy
  (open a study's videos, send results back), but a HyperStudy account is never required.
- **Where the master copy lives.** Data that belongs to a HyperStudy study is kept on HyperStudy (videos, bundles,
  corrections of record). Everything else is kept locally, in the app's library. Local-only users never sync.
- **Pipeline UI.** Users choose where each node runs (this machine, a cloud GPU, a model API) and see an estimated
  price and duration for each choice before anything starts.
- **User-owned servers.** A third kind of compute next to local and cloud: a machine the user can SSH to (a lab GPU
  server, a DGX Spark). Price 0, duration from measurements on that machine.
- **HyperStudy connection.** A Settings page where the user pastes an API key created in HyperStudy. Stored in the
  OS keychain; nothing else is needed to connect.
- **Releases (2026-10-25).** Only a release builds the app: pushing a tag vX.Y.Z (the version in tauri.conf.json, on
  a commit on main) makes a draft GitHub release with a signed, notarized DMG for Apple silicon and a .deb and an
  AppImage for x86_64 Linux; it is published by hand once checked. macOS: Developer ID, hardened runtime, only the
  network-client entitlement, no App Sandbox; the app and the DMG are each notarized and stapled, so the app opens on
  a Mac that is offline; notarized with an App Store Connect API key, not an Apple ID; the signing secrets are in a GitHub Environment
  only v*.*.* tags may use. Intel DMGs: one more target in
  release-macos.yml. Linux: built on Ubuntu 22.04, unsigned.
- **The pipeline, installed by the app (2026-10-26).** v0.0.1 asked for a hyperstudy-perception checkout, and every
  step failed: an app started from the Finder has only /usr/bin:/bin:/usr/sbin:/sbin on its PATH, so uv and ffmpeg
  were not found. Now the bundled uv installs hyperstudy-perception from PyPI as a tool into the app's folders, and
  upgrades it at each start to the newest version the app reads (`COMPATIBLE`, `>=0.1,<0.2`: a minor version may change
  the `--json` protocol, a patch may not), on a Python it fetches there (`UV_PYTHON_PREFERENCE=only-managed`, no user
  uv.toml); `perception setup` then fetches each new version's packages and weights in the background, and a run waits
  for it. Nothing else is needed on the machine: the pipeline reads video with PyAV, and each release pins its
  dependencies to what its CI tested. Offline, the installed version runs and the page says the check failed. No folder
  is chosen, so the guard against one inside the app's data went too; `PERCEPTION_REPO` runs a checkout (development).
- **One annotation per video, in the interface (2026-10-26, Luke).** The bundle (what the pipeline made) and the op
  log (the user's edits) stay separate underneath: edits carry over to a re-run, say which labels are human, and undo.
  The interface shows one thing: a video's annotation, saved as you edit. **Export** saves the annotated result,
  `perception-annotated/1` (`model/annotated.ts`): every layer an edit can change written with the edits applied, each
  record marked `source` model or human with the fields a person changed and the model's values, the waveform left
  out, and the op log as `edits`. An exported file imports as the edits it carries. **Import** brings in a bundle; the
  open video's name is the switcher between videos (no drawer); both are also in the Mac File menu (⌘O, ⌘E).
- **Settings by purpose (2026-10-26, Luke).** Models (what the steps' models need: shot captions' provider and its
  key; gated models' access and the Hugging Face key, shown only when a step uses one), Machines (this computer,
  remote servers, cloud GPU providers you add: RunPod with its API key, AWS with the credentials on the computer), App.
  A key appears where it is used, not in a list of keys. Where a step runs is chosen on its own row on Extract.
- **Settings: Models and Compute (2026-10-27, Luke).** Machines is called Compute. Models lists the full graph's
  steps (`graph validate`'s `uses`, perception 0.1.6: the pipeline also registers steps only other graphs run, such as
  the captions the full graph replaced; with a full graph Extract plans nothing else; before 0.1.6, or without a full
  graph, every step; if asking fails, every step with why) with its models (linked), where it runs, a licence that limits use, the choices it offers as defaults (the captions model and
  effort: kept per user by step ref, applied by Extract where a run has not chosen otherwise, stepDefaults.ts), the most a run's API steps may cost (API
  spending: kept per user, in place of each graph's own cap, above it or below, apiLimit.ts), and what
  it needs: its provider's key, or access to a gated model and the Hugging Face key. A key no step uses is listed apart
  so it can be removed. Every key, cloud provider and server has a Test (`perception keys check`, `cloud check`,
  `hosts check`; perception #3), and a cloud provider has one Remove, which takes its key. A provider set up with a key
  (RunPod) has one Test, its key's: `cloud check runpod` and `keys check RUNPOD_API_KEY` make the same request (RunPod
  lists your pods with the key), so a second would only repeat it. Its own Test shows only while the key is gone. A server is added from a host
  in ~/.ssh/config (or user@host), tested before it is added (`hosts probe`: nothing added, nothing made there), with
  user, port, key file and folder under Advanced; ssh is the user's own, in batch mode (no passwords).
- **Hugging Face access (2026-10-28, Luke).** Gated models (SAM 3 and DINOv3 for objects, pyannote for speaker
  diarization) need access granted to your own account (Hugging Face grants it per person, never per organisation)
  and a token. Settings > Models opens with a Hugging Face access section whenever a step uses one, numbered because
  it is a sequence: sign in, ask for access on each model's page (with how it is granted: Meta reviews its requests,
  pyannote grants on accepting the terms), create a Read token, paste it. Saving checks at once (`keys check HF_TOKEN`,
  perception #38): the account it belongs to and each model's access, Granted or Not yet; Check again asks again
  while a review is pending, and a refused token is said plainly. With every model granted it is one line. A step says
  "Needs Hugging Face access" only while one of its models is not granted. A pipeline before the per-model check keeps
  the token's Test.
- **The annotator's panel (2026-10-26, Luke).** Inspect edits the one thing selected (who a face is, who speaks and what
  was said, a caption, a name, a value) and is empty until something is; Back returns to the previous selection. What
  the timeline already shows (who is in a shot, on-screen text) is not repeated there, and captions are a timeline row.
  Send to agents is not the annotator's to decide: HyperStudy decides it. The models behind each timeline group are its
  ⓘ (linked, with their licence), so there is no Details tab. Overlays are rows you click, each styled by person or in
  one colour, with opacity and width, kept per viewer.
- **Annotating on the timeline (2026-10-27, Luke).** There is no Annotate tab. Annotation types are made with + beside
  the Annotations group (or copied from another video in the library) and edited from their row's name; A annotates the
  selection (else the shot under the playhead) with the type last used, `[` `]` mark a span while playing, and a drag
  across a type's row adds one. An annotation's middle drags it along the row and its ends change its length (2026-10-27):
  edges snap to shot cuts, the playhead and other annotations' ends, ⌥ places freely, and one drag is one edit (one
  undo). The selected annotation's value is set in Inspect, by keys (y/n, 1–9 for categories), or in its menu at the
  bar (double-click it, or Enter): the value and, for a type about a person, the people on screen during it first; the
  menu closes once the annotation says all it needs to. Backspace or Delete deletes the selected annotation.
  Types stay per video (ops `annotation.type`, `annotation.type_edit`, `annotation.type_delete` in its log); a copy keeps
  the type's id, so the videos' annotations of it are one type when analysed together. While annotations use a type, its
  kind, what it is about and the categories in use stay as they are, and it cannot be deleted.

## What exists

- Import of a bundle folder: checked, copied read-only into the app's data folder, deduplicated by manifest checksum.
- Videos are never copied: bundles name them by sha256 and the `videos` table records where each was found.
- SQLite library (`src-tauri/src/db.rs`): `bundles`, `videos`, and `corrections`, an append-only op log per bundle.
  The bundle is never modified; the viewer shows bundle + ops.

## Steps

1. **Corrections that survive a re-run.** Each op records its author and the bundle version it was made against.
   When a new version of a video's bundle arrives (a re-run), ops are carried over: re-anchored to the new tracks by
   time and box overlap, and anything that does not match cleanly is listed for review rather than dropped or
   guessed. Bundles of one video form a lineage (same video sha256), so the library shows one entry per video with
   its versions. Needed before anyone annotates in earnest: it is also what makes corrections usable as labels for
   evaluating new model versions.
   - **The stored log is never rewritten.** Only import (`replace`) shrinks a log; undo appends a `revert`
     (`perception-corrections/3`, 2026-11-02, below). Carrying over appends the re-anchored ops to the *new* version's log, each pointing back to the op it came
     from; the old version's log and bundle are left as they were. Because `corrections.bundle_id` cascades on
     delete, removing an old version must not be the only thing that kept an op: carried-over ops are copies, and
     the ops left for review are stored with the new version's carry-over record, which has no foreign key to the
     old version.
   - **Carried ops never override newer edits.** A carry-over goes only onto an empty log (once the new version
     has corrections of its own, it is no longer offered), as one batch re-stamped with the carry time (one undo
     takes it all back), so `fold`'s last-write-wins cannot put an old correction over a newer one. An op replaced
     later by one that cannot be carried is not carried either.
   - **Provenance.** A carried op names the op it copies (`carried_from`) and an imported, re-anchored op its place
     in the file (`reanchored_from`), each with the earlier run's manifest sha256 as `bundle`. Ops carried before
     that was settled (2026-10-24, browser testing only) named the library's id instead; a 64-hex-digit value is a
     manifest sha256.
   - **Importing a corrections file into a re-run.** Exports so far record only the video's sha256, not the bundle
     they were made on, so on a video with several versions their ids may name other faces. From now on an export
     records its bundle (manifest sha256). A file for another version is re-anchored like a carry-over when that
     version is in the library and every op matches (each op then names its place in the file, `reanchored_from`);
     otherwise it is refused, pointing to the carry-over, which lists what does not match. A file without the field
     (every `/1` and `/2` file so far), on a video with several versions, is imported only after the user says it was
     made on the run they are importing it into.
   - **Older ops keep loading.** Ops in SQLite and in `perception-corrections/2` files (and `/1`, through
     `opFromV1`) have no author or base version. They load with base version = the bundle whose log holds them and
     author = unknown, never as unmatched or rejected. If the fields change the file format, it becomes `/3` (done
     2026-11-02, below), and
     `/2` is converted on import as `/1` is now.
   - **Schema change by migration.** Lineages and versions are a new migration (version 2) appended to
     `MIGRATIONS` in `db.rs`; version 1 is not edited.
2. **Run the pipeline from the app.** The app drives the `perception` CLI as a sidecar: a machine-readable mode
   (`--json`, one event per line) for plan, run, status, cancel, resume and `rerun --from`. "Add video" runs the
   chosen stages and imports the bundle when it finishes. The stage picker comes from the node manifests (choosing
   a stage adds its upstream stages).
   - **Placement and estimates.** For each node, the choices it can run on here (its manifest runners against this
     machine's probe, plus the cloud backend, SSH servers and API nodes), each with an estimated duration and price,
     and the privacy consequence (what would leave the machine). An SSH server shows it too: its price is 0, but the
     video and crops still leave this machine. Estimates come from measured runs: every task already
     records its seconds and usage; adding the device or instance type and the input's duration gives seconds per
     video minute per node per device, and price from that times the hourly rate (cloud) or per-unit cost (APIs).
     Until a node has measurements on a device, the estimate says so instead of guessing.
   - **SSH servers.** An orchestrator backend that sends single nodes to a user's machine over SSH, using the
     node file protocol as is: rsync the node, its uv environment definition and its inputs; run it; rsync `out/`
     and `response.json` back and check them like any other result. The server needs uv, ffmpeg, the
     drivers and a copy of the perception orchestrator (for `perception doctor` and the node SDK), and no root. Hosts come from the user's `~/.ssh/config` and keys from their ssh-agent: the app never
     stores private keys or passwords. The server is probed once (`perception doctor --json` over SSH) so placement
     knows its platform and accelerators. SkyPilot's SSH Node Pools were considered: they install k3s on each
     machine, which needs root and is heavy for a shared lab server.
     - **Nothing left behind on a shared server.** Each attempt gets a private workdir (mode 0700, created with
       umask 077), deleted once `out/` is fetched and checked, and also on cancel or failure. Study videos are often
       copyrighted or identifiable, and other accounts on a lab server could otherwise read them.
     - **Secrets** reach the remote node in its environment through the SSH channel (sent on stdin), never as
       command-line arguments (visible to every account in `ps`) or as files on the server.
     - **Dropped connections and crashes.** Each workdir holds a lease file renewed while the laptop is connected.
       The next connection to that server removes workdirs whose lease has expired, so an interrupted run leaves
       nothing behind beyond the next run.
     - **Fetched results are untrusted.** rsync runs without copying links (`--no-links`), and `out/` then goes
       through the same checks as an import: no links or special files, every path through `bundle::safe_path`, and
       manifest entries without `file`, `bytes` and `sha256` rejected.
   - Model downloads and missing secrets are shown before the run (the dry run already reports both). Secrets live
     in the OS keychain.
3. **Analysis export and a Python bundle reader.** In hyperstudy-perception: load a bundle, apply the op log, and
   return tables (faces, speakers, captions, ...), raw and corrected side by side. No HyperStudy dependency. It is a
   second implementation of rules the app enforces, so it carries them over:
   - paths resolved as `bundle::safe_path` does (relative components only, no symlink out of the bundle), and
     manifest entries without `file`, `bytes` and `sha256` rejected: analysts will point it at bundles from anywhere;
   - `perception-corrections/1` (with the `opFromV1` id mapping), `/2` and whatever the app writes next accepted,
     unknown fields ignored;
   - `fold` giving what `corrections.ts` gives. Both implementations are tested against shared fixtures (a bundle,
     an op log and the expected folded result), so neither can drift. The fixtures are synthetic: real bundles carry
     face crops and frames of study videos.
4. **HyperStudy integration (paused, to be designed).** Endpoints for bundles and corrections of record, the
   Python SDK building on the reader of step 3, and `Workspace.svelte` embedded in HyperStudy through a third
   `BundleSource`. Design questions: where bundles are stored (next to the videos, keyed by sha256?), how the
   correction log of record is kept (Firestore documents are limited to 1 MB, so a subcollection or a file), how the
   desktop app authenticates (decided: an API key created in HyperStudy, pasted into Settings), and how a local edit
   becomes a HyperStudy edit (and the reverse).

## Status

**Step 1 (2026-10-24): carrying corrections over, built.** `model/carryover.ts` matches each id an op refers to in the
newer bundle:
- segments (faces, utterances, shots, sounds, text, events, object tracks) one-to-one by time overlap, and faces by box
  overlap at the same moments;
- people, voices and object identities by where their members went (tracks weighted by samples, so a face seen once
  still counts).

Ops that cannot be matched are listed in the Review tab with the reason and the moment, until dismissed. Migration 2
adds `carryovers`; the carried ops are copies appended to the new version's log, each with `carried_from` (bundle, index).
- Checked in Chrome (browser mode, `&previous=`) on OOO clip 2: the Mac run's 93 corrections onto the L4 run, 91
  carried. Of the other two, one person's only face is unassigned in the L4 run, and one face track has no counterpart.
  The Mac log was unchanged.
- Not yet: the library listing versions under one video; checking the native app's offer by hand (as for port step 9);
  each op's author (needs a user identity in Settings) and base version (implicit in which log holds it, today).
  Importing a file into a re-run follows the rule above (2026-10-24).

**Op ids and undo as an op (2026-11-02): `perception-corrections/3`**, the first step of HyperStudy's log of record
(a log several people and the desktop app write must name its ops, and cannot be cut back by index).
- Each op carries `op_id` (random, unique in its log; not `id`, which `entity.include`, `annotation.edit` and others
  already use for what they act on), `batch` (shared by one edit's ops), `at`, and `base` (the manifest sha256 it was
  made on); `author` is reserved for HyperStudy, which sets it from the signed-in user.
- Undo appends `{op: 'revert', batches: [...]}` naming the newest batch still in effect; `live()` leaves out reverts
  and what they name, and `fold`, Session's `ops`, exports and carry-over read only that. The stored log never shrinks
  except by import (`replace`), so `truncate_corrections` is gone. A revert counts only while no later revert in effect
  names its batch, so a revert of a revert is a redo (2026-11-06; read newest first). The app offers no redo yet; a
  shared log can hold one. **To settle before any writer offers redo** (PR #63's review): a redone batch keeps its
  place in the log, so redoing an edit undone before a carry-over puts it back *older* than the carried ops, and
  `fold`'s last-write-wins lets them win, against "carried ops never override newer edits". Either redo appends
  fresh copies of the batch, or carry-over is refused while the log has an undone batch that could be redone.
- Ops from before: their batch is `'at:' || at` (they were batched by sharing `at`), read so by `batchOf` everywhere.
  Migration 5 writes that batch and `op_id` `v2-<row id>` into every stored op; `/1` and `/2` files are named on import
  (`upgrade`: `v2-<place in the file>`). The library's counts, the earlier version to carry from and the refusal to
  carry onto a log with edits of its own count only ops in effect (`count_live`, the same rule in Rust), so an undone
  carry-over can be carried again.
- Checked: Rust and unit tests (85, 166), the browser tests (226); migration 5 on a copy of this Mac's library (267 ops
  over four videos): every op unchanged but for the two fields, each video folds to the same state as before, and undoing
  the newest old commit takes the same ops the old undo did; in Chrome on ooo-genz-clip1, an edit, undo, the edit again,
  a reload (still in effect), undo, and an undo with nothing left (nothing appended).

**Step 2 (2026-10-24): running the pipeline from the app, first part.** The library's *Run pipeline…* opens a
dialog (`PipelineDialog.svelte`) that goes in order:
- **Pipeline folder.** The hyperstudy-perception folder (a setting, migration 3), checked with `perception doctor`.
  *Superseded 2026-10-26: no folder; the app installs the pipeline (Decisions). The setting is no longer read.*
- **Video and graph.** A video, and one of the pipeline's `graphs/*.yaml`.
- **Plan.** Placement, cache hits, model downloads, missing secrets and cost per node. (Downloads were first allowed
  explicitly, as uploads were; both are now part of running the features chosen, see Features below.)
- **Run.** Node by node as it happens. On success the bundle is exported, imported into the library, its video's
  sha256 checked and its location recorded, and the dialog offers to open it.

How it is built:
- `src-tauri/src/pipeline.rs` runs `perception --json` (protocol 1, `docs/cli-json.md` there) with **the uv the app
  bundles**. `scripts/fetch-uv.sh` fetches a pinned uv release (0.13.5, the latest on 2026-10-24), checks it against the sha256 pinned for each target, and
  puts it in `src-tauri/binaries/` before `tauri dev` and `tauri build` (`bundle.externalBin`). The app never uses a
  uv found on the machine. uv is MIT OR Apache-2.0.
- One run at a time, since GPU nodes are exclusive.

Checked:
- Rust tests, including the real CLI end to end through the bundled uv: installed as the app installs it (from PyPI,
  or the wheel `PERCEPTION_WHEEL` names; `PERCEPTION_REPO` for a checkout), under the Finder's PATH, a synthetic clip
  (src-tauri/tests/clip.mp4) decoded, exported and imported.
- The dialog in Chrome against a scripted stand-in (`?pipeline-demo` in browser mode, where Tauri is absent).

**Step 2, second part (2026-10-24): where each node runs, and how long it takes** (annotator #8, perception #11).
- A node that can run in several places here has a menu (`native:mps`, `native:cpu`...). Changing it plans again, and
  the places go to `plan`, to the consent re-check and to `run` as `--place NODE=PLACE` (`place_args` checks their form:
  a node id that is not an option, `backend:target`). Places reset with a new graph.
- Each node that will run shows its estimated time: the median of its measured seconds per minute of video for that
  node and place on this machine, times this video's length; the reason when there is none. The total counts only
  what will run.
- From review: a cancel is never lost between the consent check and the CLI starting, nor kept past its run
  (`RunControl`, one lock); upload consent is re-checked with the same places.

- **Stage picker** (perception #12): each step of the chosen graph has a checkbox; unticking one leaves out every step
  that needs it, and ticking one ticks back what it needs. The time, cost, consent and blockers count only the steps
  that run; the run gets `--only` with them (`only_args` checks their form) and places only for them. A preset graph
  is pruned rather than a graph built from manifests: wiring nodes by artifact type is ambiguous (captions consumes and
  refines shots).

- Each place in the menu shows its own estimate (perception #13's per-option `estimates`), so places can be compared
  before moving a node. Step checkboxes appear only when the plan says what every step needs (an older CLI's plan
  would let a step run without its inputs); without them the whole graph runs.

- **Features** (perception #14): the app runs the pipeline's `graphs/full.yaml` and offers each node as a feature by its
  title. Turning one on brings what it needs, held on while something needs it ("Needed by …"); a feature that sends
  data off the machine or costs money starts off. Each step opens to its details (what it makes, the models it uses
  and their licences, what leaves the machine, where it can run and how long each place takes) and its fixed-choice
  settings (a model, with its price), sent as `--set`. Nothing asks for approval: a step's models download as part
  of running, and turning on a feature that sends data to a cloud API (it starts off) is the choice to send it; a
  feature that would bring such a step along waits until the user turns that step on ("Turn on Shot captions first"),
  so sending is never chosen by bringing a step along. A feature in several steps (objects: its tracks and itself, since
  perception #51 named its things in the captions call; the pipeline's `part_of`) is one row, and turning it on turns on its steps: that agrees to what a step sends
  only when the feature itself sends it (the same kinds, to the same place), or when it is the step's inputs going to
  another machine the user chose for it. A step that would send more is a row of its own, turned on by itself. The app passes `--allow-uploads` then, after holding a fresh
  plan to exactly what the steps the user turned on send (`upload_gate`, per node and kind). A step that runs on a hosted
  API shows it ("Anthropic API (cloud)"). Progress is one colour: a running step fills against its estimate, a
  finished one is full. A pipeline with no full graph offers its graphs instead.

- **Other machines** (perception #15, #16): a lab server added with `perception hosts add` and, with `perception cloud
  on`, a cloud GPU started for the step and deleted after it, join each step's place menu after this machine's places,
  named by the plan's `places` ("NVIDIA GPU on lab (SSH)", "Cloud GPU (AWS L4)") with each one's time and price ("up
  to $0.49": a cloud machine is priced for its whole deadline). Choosing another machine is the choice to send that
  step's inputs there: the app records what the plan says it would send from there (`placeTick`), the agreement stands
  while the place does (for a step held on for another feature too), and `upload_gate` holds a fresh plan to it per
  node, kind and destination (`upload_to`; a step on another machine always sends its inputs, even holding none of the
  kinds, so `--allow-uploads` is passed whenever anything was agreed). The run's cap is the graph's (it covers the
  APIs), or the user's own limit for the API steps when one is kept in Settings > Models (apiLimit.ts: it stands in
  for the graph's, above it or below), raised by each cloud machine's price (`spendingCap`, sent as `--max-cost-usd`).

- **Machines** (with perception #15, #16): set in Settings > Machines: remote servers (add, check, clear the cache on
  and remove them: `perception hosts`, reached with the user's own SSH keys) and cloud GPU providers (RunPod with its
  API key, AWS with the computer's credentials: `perception cloud on|off [runpod]`, which checks the provider first).
  On Extract, a step that can run in more than one place has a menu on its row: choosing another machine is the choice
  to send that step its inputs there. Back on Extract it loads the
  machines again and plans again, and Start run waits while a change in Settings is under way. Names,
  destinations and folders are checked in Rust before the CLI sees them (`host_args`, positional words after `--`). A
  pipeline from before these says so on the row.

- **Offered once tested** (2026-11-01): another machine is offered on Extract, in Run on and in a step's menu, only
  once its Test passes, asked each time Extract loads the machines (a server: `hosts probe`, which changes nothing; a
  cloud provider: `cloud check`). One that fails is left out with one line saying why and leading to its Test in
  Settings; Run on and the steps placed there go back to this Mac. A pipeline from before the tests offers its machines
  untested.

- **Run on RunPod** (perception #53, 0.1.4): a whole run on a pod made for it (`remote run runpod`), beside the lab
  servers in Run on once RunPod is set up and its Test passes. The footer says what the pod reserves (its hourly price
  for its whole deadline, from the video's length); the run's cap is raised by it in Rust (`with_pod_reserve`, from a
  dry run), as a cloud GPU's for one step raises it, so the API steps keep their cap: the graph's, or the user's limit. A pod
  run estimates its API steps from the video's length before it starts, which a long video takes past that cap: the
  footer then says the estimate and the limit in the app's words (the pipeline's name a command-line flag), with a
  raise to the estimate for this run alone (gone when the video, graph, machine or steps change; offered only of the
  pod's own plan while RunPod is chosen) and a link to the limit in Settings. On this Mac or a lab server the same is said of the plan's own API steps
  (`apiCost`) against the user's limit, and Start run waits (the pipeline would refuse the run once started, in its
  own words); a limit changed in Settings ends a raise made before it. The page sends the
  reservation it showed, and a start whose fresh dry run reserves more (a GPU's price rose) is refused, to plan again.
  Its keys need RunPod's own yes in Settings (`cloud keys runpod on`). Followed to its end, the run is fetched into this
  machine's store and its pod deleted by the CLI, then exported here for the library; one nobody followed is fetched
  (and its pod deleted) when the runs are listed, one that failed or was canceled has its pod deleted then (a pod that
  cannot be deleted yet keeps its run listed, and putting a run away deletes its pod first), and a pod whose run can no
  longer end there (its coordinator gone, the run not on it, the pod never started) is canceled, which deletes it. Once
  the run is back the footer says the pod was deleted and what it cost, or that RunPod still has it.

- **Awake during remote steps** (run-anywhere plan A1): a step on another machine is driven from the Mac, and one out of
  touch with it for 600 s is ended (perception's `lost_after_s`). While a run's plan puts a step on a lab server or a
  cloud GPU, the app holds a macOS power assertion against idle sleep (`awake.rs`, IOKit; `pmset -g assertions` lists
  it, named with the run), from when the CLI names the run until it ends, however it ends; the system drops it with the
  app's process. It does not stop a closed lid's sleep (plan phase 7: runs coordinated off the Mac). A run on the Mac
  alone holds none: none of its steps is watched from another machine. Elsewhere than macOS it does nothing.

- **Continue** (perception 0.1.10: `continue RUN`, `remote continue HOST RUN`): a run that failed or was canceled is
  finished from where it stopped, where it was or on another machine (Run on, open again after a failure; it starts at
  where the run was). The steps that finished keep their results and send nothing again; the replies a step paid for
  before it stopped are kept by the pipeline and not paid for again.
  - *Consent*: the steps left may send what the run was turned on to send (`choices.uploads`, recorded at its
    start), checked against the pipeline's own plan of the run's graph (`continue RUN --dry-run`, its steps marked
    `done`): never a plan of choices the page sends. A record from before that was kept, and a step that would send
    more, ask first. Another machine is said first, with what it receives (and a pod's reservation), as for a new run.
  - *Cap*: Continue sends none. The run goes on under the cap it was started with and what it has spent; on another
    machine the new run has what the first had left. A run that was on a pod holds only what its API steps had left
    (the pod's unused reservation is not theirs to spend), and a new pod's reservation is added as for a new run.
  - *One run, once*: the run that carries another on says which (`choices.continues`). Whoever imports it (its
    follower, or a later listing) finishes every run it carried on, and meanwhile those are not listed to be continued
    again. A lab server's run is fetched before it is carried on; the pipeline leaves a run carried on here as it is
    on any later fetch.
  - The Mac is kept awake for steps left on other machines, as for a run started here.

Not yet:
- the native window checked by hand.

## Also to sort out

- Long films: per-frame samples in a binary sidecar (Parquet) instead of JSON (2 minutes of faces is ~14 MB of
  JSON); timeline performance at 2 hours.
- Playback: webview codec support differs by platform; a re-encoded H.264 proxy when a video does not play.
- Licences: academic-only layers carry a warning when exported or shared (the export records the strictest licence; nothing warns yet).
- Distribution: Windows build (fetch-uv.sh
  does not fetch the Windows .zip yet), auto-update, bundle schema migrations.
- Several annotators on one video: merging op logs, agreement statistics.
