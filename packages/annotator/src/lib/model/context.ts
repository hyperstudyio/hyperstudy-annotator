// The open session and its source, shared with every component under the viewer, and how the embedding app opens a
// page outside the annotator.
import { getContext, setContext } from 'svelte';
import type { Session } from './session.svelte';
import type { BundleSource, Theme } from '../source';
import { browserOpen, type OpenExternal } from '../links';

const SESSION = Symbol('session'), SOURCE = Symbol('source'), OPEN = Symbol('open'), THEME = Symbol('theme');
/** `theme`: asked for each time it is read, so the app can change it while the viewer is open. */
export const provideSession = (s: Session, source: BundleSource, open: OpenExternal = browserOpen, theme: () => Theme = () => 'dark') => {
  setContext(SESSION, s); setContext(SOURCE, source); setContext(OPEN, open); setContext(THEME, theme);
};
export const useSession = () => getContext<Session>(SESSION);
export const useSource = () => getContext<BundleSource>(SOURCE);
/** The look in effect, for what is drawn outside the viewer's root (a panel on the page's body) or on a canvas. */
export const useTheme = () => getContext<(() => Theme) | undefined>(THEME) ?? (() => 'dark' as Theme);
export const useOpenExternal = () => getContext<OpenExternal | undefined>(OPEN) ?? browserOpen;
