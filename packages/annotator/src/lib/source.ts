// Where an open bundle's data comes from, and where its corrections are kept. The viewer only sees these interfaces;
// each app supplies its own: the desktop app's tauriSource (its SQLite library), webSource's httpSource (a bundle
// served over HTTP, corrections in localStorage), and HyperStudy's own.

import type { Unmatched } from './model/carryover';
import type { AnnotationType, Op } from './model/corrections';
import type { Manifest } from './types';

/** An HLS stream. `query`: added to every request the stream makes to the manifest's origin (the manifest and each
 *  segment), for a CDN whose signed URL covers a whole folder (CloudFront's `Policy`, `Signature` and `Key-Pair-Id`). */
export interface VideoStream { query?: string }

/** A measure over time that the host gives the editor to draw as lines on the timeline: ratings, physiology, a
 *  model's output. Not part of the bundle and never edited. One row per series; its lines share the row's scale. */
export interface Series {
  id: string;
  name: string;
  lines: SeriesLine[];
  /** The ends of the row's scale; the smallest and largest value of its lines when absent. */
  range?: [number, number];
  /** Said with a value (`%`, ` bpm`). */
  unit?: string;
  /** More about it, shown when the pointer rests on the row's name (who rated, how it was averaged). */
  note?: string;
}
/** One line: a value every `step` seconds from `t0` (0 when absent), or at each of `times` (seconds, increasing).
 *  A null value is a gap: the line stops there and starts again at the next value. */
export interface SeriesLine {
  id: string;
  name: string;
  /** #rrggbb; one of the editor's own when absent. */
  colour?: string;
  step?: number;
  t0?: number;
  times?: number[];
  values: (number | null)[];
}

/** The editor's look: dark (its own, and the default) or light, for a page that is light. */
export type Theme = 'dark' | 'light';

/** The op log of one bundle. Every method returns what the store holds afterwards, so the caller can tell when
 *  another writer (another browser tab) changed the log in between. */
export interface CorrectionStore {
  load(): Promise<Op[]>;
  /** Append ops; resolves to the number of ops the log holds now. Undo is an append too (a `revert` op): a log never
   *  shrinks, except by `replace`. */
  append(ops: Op[]): Promise<number>;
  /** Replace the whole log (importing a file). */
  replace(ops: Op[]): Promise<number>;
  /** Called when another writer changed the log (another tab of this page); returns an unsubscribe function. */
  subscribe?(onchange: () => void): () => void;
}

/** What happened to an earlier version's corrections when this version was opened. */
export interface CarryRecord { from_bundle_id: string; status: 'carried' | 'declined'; carried: number; unmatched: Unmatched[]; created_at: string }

/** An earlier version of the same video (a re-run's predecessor) whose corrections can start this one's log. */
export interface EarlierVersion { id: string; label: string; corrections: number; open(): Promise<BundleSource> }

/** Versions of one video. The earlier version's log is only read; carried ops go into this version's log. */
export interface Lineage {
  record(): Promise<CarryRecord | null>;
  /** The newest earlier version with corrections (asked when this one has none of its own and was not started fresh). */
  previous(): Promise<EarlierVersion | null>;
  carry(from: string, ops: Op[], unmatched: Unmatched[]): Promise<number>;
  decline(from: string): Promise<void>;
  /** Take one op (by its index in the earlier log) off the review list. */
  dismiss(index: number): Promise<CarryRecord>;
  /** How many other runs of this video the library holds. */
  others(): Promise<number>;
  /** Another run of this video, by its manifest sha256 (where an imported corrections file was made). */
  find(bundleSha256: string): Promise<EarlierVersion | null>;
}

/** A corrections file found next to the bundle (the prototype's `perception_corrections.json`). */
export interface FoundFile { path: string; text: string }

export interface BundleSource {
  title: string;
  manifest: Manifest;
  /** The bundle's identity: its manifest's sha256. */
  bundleSha256: string;
  /** The video: a file the browser plays itself, or an HLS stream's manifest (a path ending in `.m3u8`, or any URL
   *  when `videoStream` is given). */
  videoUrl: string | null;
  /** `videoUrl` is an HLS stream, and how its requests are made. */
  videoStream?: VideoStream;
  corrections: CorrectionStore;
  /** The bundle is shown, not edited: the editor offers nothing that changes its edits and writes none. For a page
   *  that publishes finished annotations, or a viewer who may not change them. `corrections.append` and `replace`
   *  are then never called, so such a source's store can refuse them. */
  readOnly?: boolean;
  /** Measures over time to draw as lines on the timeline (the Measures group). */
  series?: Series[];
  /** Earlier versions of this video, when the source knows about them. */
  lineage?: Lineage;
  /** A layer file, parsed; null when the manifest lists no such layer. */
  layer<T>(name: string): Promise<T | null>;
  /** A side file the manifest lists (e.g. layers/faces_detail.json), parsed. */
  file<T>(path: string): Promise<T>;
  /** A URL the webview can load for a bundle asset (a crop under assets/). */
  assetUrl(path: string): string;
  /** The prototype's corrections file for this bundle's run, if one sits next to it. */
  findPrototypeCorrections(): Promise<FoundFile | null>;
  /** Ask the user for a corrections file to import (null if they cancel). */
  pickCorrectionsFile(): Promise<string | null>;
  /** Save an exported corrections file (a save dialog in the app, a download in a browser). */
  saveCorrectionsFile(name: string, text: string): Promise<boolean>;
  /** The annotation types the library's other videos define, to copy from one. */
  typesElsewhere(): Promise<TypesElsewhere>;
}

/** By the log they come from (a bundle id, or a browser's storage key): runs of different videos can share a title. */
export type TypesElsewhere = { key: string; title: string; types: AnnotationType[] }[];
