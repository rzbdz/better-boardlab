/**
 * The console's colour schemes. Each family has a light and a dark palette, so every name here is a different scheme, not
 * the same one twice: a person picks one by name in the settings, and the page remembers it. `auto` is the dark scheme
 * the console has always drawn; a palette that leaves a colour out gets xterm's own.
 *
 * A scheme's background is what the console's *box* is painted with (`surface`) and, unless the page asks otherwise, what
 * xterm fills its cells with. A frontend whose look is translucent (the modern page's glass) asks for `transparent`:
 * then xterm draws no background at all — the page decides what is behind the text — and the box keeps the scheme's own
 * colour as its fallback. Nothing else about the palette changes, so a person's scheme is the same either way.
 */
export interface ConsoleTheme { title: string, dark: boolean, theme: Record<string, string> }
const scheme = (title: string, dark: boolean, palette: Record<string, string>): ConsoleTheme => ({ title, dark, theme: palette })

export const CONSOLE_THEMES: Record<string, ConsoleTheme> = {
  auto: scheme('默认（深）', true, { background: '#0b0d12', foreground: '#d7dde8', cursor: '#7aa2ff', selectionBackground: '#2a3a5c', black: '#1b1f27', brightBlack: '#5c6370' }),
  'monokai-dark': scheme('Monokai 深', true, {
    background: '#272822', foreground: '#f8f8f2', cursor: '#f8f8f0', selectionBackground: '#49483e',
    black: '#272822', red: '#f92672', green: '#a6e22e', yellow: '#f4bf75', blue: '#66d9ef', magenta: '#ae81ff', cyan: '#a1efe4', white: '#f8f8f2',
    brightBlack: '#75715e', brightRed: '#f92672', brightGreen: '#a6e22e', brightYellow: '#f4bf75', brightBlue: '#66d9ef', brightMagenta: '#ae81ff', brightCyan: '#a1efe4', brightWhite: '#f9f8f5' }),
  'monokai-light': scheme('Monokai 浅', false, {
    background: '#fafaf5', foreground: '#3a3a34', cursor: '#272822', selectionBackground: '#e3e3d4',
    black: '#272822', red: '#c0185a', green: '#5e8c00', yellow: '#9a6a00', blue: '#0077a0', magenta: '#7a44c0', cyan: '#0d7a72', white: '#d8d8cc',
    brightBlack: '#8a8a7e', brightRed: '#e03a70', brightGreen: '#739e00', brightYellow: '#b07d00', brightBlue: '#0089b8', brightMagenta: '#8d55d6', brightCyan: '#16918a', brightWhite: '#f5f5ee' }),
  'solarized-dark': scheme('Solarized 深', true, {
    background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selectionBackground: '#073642',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3' }),
  'solarized-light': scheme('Solarized 浅', false, {
    background: '#fdf6e3', foreground: '#586e75', cursor: '#073642', selectionBackground: '#eee8d5',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#93a1a1', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#2aa198', brightWhite: '#fdf6e3' }),
  'dracula-dark': scheme('Dracula 深', true, {
    background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selectionBackground: '#44475a',
    black: '#21222c', red: '#ff5555', green: '#50fa7b', yellow: '#f1fa8c', blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
    brightBlack: '#6272a4', brightRed: '#ff6e6e', brightGreen: '#69ff94', brightYellow: '#ffffa5', brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff' }),
  'dracula-light': scheme('Dracula 浅', false, {
    background: '#f8f8f2', foreground: '#3b3d4a', cursor: '#282a36', selectionBackground: '#e2e2ea',
    black: '#282a36', red: '#c0182e', green: '#1c8a3c', yellow: '#8a6a00', blue: '#5044b8', magenta: '#b0207a', cyan: '#0d7a8c', white: '#d0d0dc',
    brightBlack: '#6272a4', brightRed: '#e0304a', brightGreen: '#26a84a', brightYellow: '#a88200', brightBlue: '#6558d0', brightMagenta: '#c8328a', brightCyan: '#1496a8', brightWhite: '#ffffff' }),
  'gruvbox-dark': scheme('Gruvbox 深', true, {
    background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selectionBackground: '#504945',
    black: '#282828', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
    brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2' }),
  'gruvbox-light': scheme('Gruvbox 浅', false, {
    background: '#fbf1c7', foreground: '#3c3836', cursor: '#3c3836', selectionBackground: '#ebdbb2',
    black: '#3c3836', red: '#9d0006', green: '#79740e', yellow: '#b57614', blue: '#076678', magenta: '#8f3f71', cyan: '#427b58', white: '#7c6f64',
    brightBlack: '#a89984', brightRed: '#cc241d', brightGreen: '#98971a', brightYellow: '#d79921', brightBlue: '#458588', brightMagenta: '#b16286', brightCyan: '#689d6a', brightWhite: '#f9f5d7' }),
  'nord-dark': scheme('Nord 深', true, {
    background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selectionBackground: '#434c5e',
    black: '#3b4252', red: '#bf616a', green: '#a3be8c', yellow: '#ebcb8b', blue: '#81a1c1', magenta: '#b48ead', cyan: '#88c0d0', white: '#e5e9f0',
    brightBlack: '#4c566a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#8fbcbb', brightWhite: '#eceff4' }),
  'nord-light': scheme('Nord 浅', false, {
    background: '#eceff4', foreground: '#3b4252', cursor: '#2e3440', selectionBackground: '#d8dee9',
    black: '#2e3440', red: '#a5404a', green: '#5e7c4a', yellow: '#9a7428', blue: '#4a6b8f', magenta: '#7a4f79', cyan: '#3a7c88', white: '#d8dee9',
    brightBlack: '#7c8a9a', brightRed: '#bf616a', brightGreen: '#a3be8c', brightYellow: '#ebcb8b', brightBlue: '#81a1c1', brightMagenta: '#b48ead', brightCyan: '#88c0d0', brightWhite: '#ffffff' }),
  'one-dark': scheme('One Dark', true, {
    background: '#282c34', foreground: '#abb2bf', cursor: '#528bff', selectionBackground: '#3e4451',
    black: '#1e2127', red: '#e06c75', green: '#98c379', yellow: '#d19a66', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#abb2bf',
    brightBlack: '#5c6370', brightRed: '#e06c75', brightGreen: '#98c379', brightYellow: '#e5c07b', brightBlue: '#61afef', brightMagenta: '#c678dd', brightCyan: '#56b6c2', brightWhite: '#ffffff' }),
  'one-light': scheme('One Light', false, {
    background: '#fafafa', foreground: '#383a42', cursor: '#526fff', selectionBackground: '#e5e5e6',
    black: '#383a42', red: '#e45649', green: '#50a14f', yellow: '#986801', blue: '#4078f2', magenta: '#a626a4', cyan: '#0184bc', white: '#a0a1a7',
    brightBlack: '#a0a1a7', brightRed: '#e45649', brightGreen: '#50a14f', brightYellow: '#c18401', brightBlue: '#4078f2', brightMagenta: '#a626a4', brightCyan: '#0184bc', brightWhite: '#ffffff' }),
  'github-light': scheme('GitHub 浅', false, {
    background: '#ffffff', foreground: '#24292f', cursor: '#24292f', selectionBackground: '#b3d4ff',
    black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#4d2d00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
    brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f' }),
}

const THEME_KEY = 'boardlab.consoleTheme'
/** A scheme by its stored name, or the default when the name is unknown (or storage is not readable). */
export function consoleTheme(name?: string | null): string {
  try {
    const want = name ?? localStorage.getItem(THEME_KEY)
    return want && Object.hasOwn(CONSOLE_THEMES, want) ? want : 'auto'
  } catch { return 'auto' }
}
/** The scheme this browser keeps, as a name `CONSOLE_THEMES` has. */
export const savedConsoleTheme = (): string => consoleTheme()

/**
 * Whether xterm should draw no background of its own. The page sets it on <html> (`data-console-transparent`) before
 * the first console is created, because xterm takes `allowTransparency` only at creation: every console on the page then
 * paints text and selection over whatever the page put behind it. It is a page-level answer, not a per-console one, so a
 * console that was already open when the page changed still matches the rest.
 */
export function transparentConsole(): boolean { return document.documentElement.dataset.consoleTransparent === 'true' }

/** The theme xterm is given: the scheme's palette, with or without its background. */
export function xtermTheme(name: string): Record<string, string> {
  const scheme = CONSOLE_THEMES[consoleTheme(name)]!.theme
  return transparentConsole() ? { ...scheme, background: 'rgba(0,0,0,0)' } : scheme
}

const THEME_EVENT = 'boardlab:console-theme'

/** Someone picked a scheme: keep it, and tell every console on the page (the event is what an open terminal listens to). */
export function rememberConsoleTheme(name: string) {
  try { localStorage.setItem(THEME_KEY, name) } catch {}
  applyConsoleSurface(name)
  window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: name }))
}

/**
 * The surface a console is drawn on, as the chosen scheme's own background: the box the terminal sits in, its toolbar
 * and the log beside it are painted from it (the terminal's viewport is the same colour, so the box and the terminal
 * read as one). Kept on the root element as custom properties rather than a class each frontend must know: a scheme is
 * chosen once, and a frontend's stylesheet reads the properties, falling back to its own colours when there is none.
 */
export function applyConsoleSurface(name = consoleTheme()) {
  const theme = CONSOLE_THEMES[name] ?? CONSOLE_THEMES.auto!
  const root = document.documentElement.style
  // The box keeps the scheme's own background as its fallback even when xterm is transparent: a page that draws glass
  // behind it may thin it, but a page that does not still gets the scheme's colour rather than the page's ground.
  root.setProperty('--console-bg', theme.theme.background ?? '')
  root.setProperty('--console-fg', theme.theme.foreground ?? '')
  // For the browser's own widgets in a console (a date picker, a scrollbar): they cannot be mixed, only told which side.
  root.setProperty('--console-scheme', theme.dark ? 'dark' : 'light')
}

/** Told when this browser's console colour changes (here, or in another tab). Returns the unsubscribe. */
export function onConsoleTheme(fn: (name: string) => void): () => void {
  applyConsoleSurface()
  const pick = (event: Event) => { const name = (event as CustomEvent<string>).detail ?? consoleTheme(); applyConsoleSurface(name); fn(name) }
  const storage = (event: StorageEvent) => { if (event.key !== THEME_KEY) return; const name = consoleTheme(); applyConsoleSurface(name); fn(name) }
  window.addEventListener(THEME_EVENT, pick); window.addEventListener('storage', storage)
  return () => { window.removeEventListener(THEME_EVENT, pick); window.removeEventListener('storage', storage) }
}
