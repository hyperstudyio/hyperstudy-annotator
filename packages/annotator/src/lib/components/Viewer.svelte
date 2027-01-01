<script lang="ts">
  // Loads a bundle and its corrections, then shows the workspace.
  import type { Snippet } from 'svelte';
  import { Bundle } from '../model/bundle';
  import { Session } from '../model/session.svelte';
  import type { BundleSource, Theme } from '../source';
  import type { OpenExternal } from '../links';
  import Workspace from './Workspace.svelte';

  let { source, onback, active = true, onmodal, title, openExternal, theme = 'dark' }: {
    source: BundleSource; onback?: () => void; active?: boolean; onmodal?: (open: boolean) => void; title?: Snippet; openExternal?: OpenExternal; theme?: Theme;
  } = $props();
  let session = $state<Session | null>(null);
  let error = $state<string | null>(null);

  $effect(() => {
    const src = source;
    session = null; error = null;
    Bundle.load(src).then(async (bundle) => {
      const s = new Session(bundle, src.corrections);
      s.asset = src.assetUrl;
      await s.load();
      if (src === source) session = s;
    }).catch((e) => { error = String(e); });
  });
</script>

{#if session}
  <Workspace {session} {source} {onback} {active} {onmodal} {title} {openExternal} {theme} />
{:else}
  <div class="hs-annotator loading" data-theme={theme}>
    {#if error}<p class="error">{error}</p>{#if onback}<button onclick={onback}>Back to all videos</button>{/if}
    {:else}<p class="muted">Loading {source.title}…</p>{/if}
  </div>
{/if}

<style>
  .loading { padding: 24px; height: 100%; background: var(--color-bg-base); }
</style>
