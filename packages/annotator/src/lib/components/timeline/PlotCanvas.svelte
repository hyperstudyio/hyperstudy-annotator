<script lang="ts">
  // A plot row (waveform, pitch, affect lines, a host's measure), drawn for the visible stretch of the timeline only.
  import { useSession, useTheme } from '../../model/context';
  import { drawAffect, drawPitch, drawSeries, drawWaveform } from '../../draw/plots';
  import { smoothPitch } from '../../draw/smooth';
  import { prosodySpeakerColour } from '../../timeline/rows';
  import type { Plot } from '../../timeline/rows';

  let { plot, height, x0, width, pps }: { plot: Plot; height: number; x0: number; width: number; pps: number } = $props();
  const s = useSession(), theme = useTheme();
  let canvas = $state<HTMLCanvasElement>();
  const P = $derived(s.bundle.layers.prosody);
  const pitchSmoothed = $derived(P ? smoothPitch(P.contour.f0_st, P.contour.speaker) : null);   // display only; data stay raw
  const H = $derived(Math.max(1, height - 2));
  const selectedUtt = $derived(s.selection?.kind === 'utt' ? s.selection.id : null);

  $effect(() => {
    if (!canvas || width <= 0) return;
    void theme();   // its faint lines are the look's (--color-rule): drawn again when the look changes
    const rule = getComputedStyle(canvas).getPropertyValue('--color-rule').trim() || 'rgba(255,255,255,0.12)';
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(H * dpr);
    const g = canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, H);
    const v = { x0, W: width, H, pps };
    if (plot.kind === 'waveform') {
      const w = s.bundle.layers.waveform;
      if (w) drawWaveform(g, v, w.peaks, w.hz, '#5c8fbf');
    } else if (plot.kind === 'pitch' && P) {
      const names = P.contour.speakers, colours = names.map((n) => prosodySpeakerColour(s, n));
      drawPitch(g, v, rule, { t0: P.contour.t0, step: P.contour.step, speaker: P.contour.speaker,
        f0: s.view.s.layers.smooth && pitchSmoothed ? pitchSmoothed : P.contour.f0_st }, (i) => colours[i]);
    } else if (plot.kind === 'affect') {
      drawAffect(g, v, rule, plot.points, plot.ranges, selectedUtt);
    } else if (plot.kind === 'series') {
      drawSeries(g, v, plot.lines, plot.range, rule);
    }
  });
</script>

<canvas bind:this={canvas} style="left:{x0}px; width:{width}px; height:{H}px" aria-hidden="true"></canvas>

<style>
  canvas { position: absolute; top: 0; pointer-events: none; }
</style>
