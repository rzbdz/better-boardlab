/**
 * boardd's event stream, kept open by this page rather than left to the browser's own retry.
 *
 * A browser retries an `EventSource` only while it has had no answer it cannot use: a proxy that answers 502 while
 * boardd restarts, or a 401 from a session that just expired, closes the source for good, and the page then stays stale
 * until someone reloads it. This opens a new source after any drop — and says when it is lost and when it is back — so
 * a page behind a reverse proxy under `/boardlab/`, or one left open while boardd is replaced, comes back by itself.
 *
 * The path is relative to the page, as every call in api.ts is, so it works under whatever prefix the page is served at.
 */
export type EventHandler = (name: string, data: unknown) => void

export interface Events {
  /**
   * Follow the stream; returns the way to stop following. Every listener hears every named event (and `message`);
   * `lost`/`back` say when the stream itself comes and goes. The source is open while anyone listens.
   */
  listen(handlers: { event: EventHandler, lost?: () => void, back?: () => void }): () => void
}

/** boardd writes these; a listener is needed for each and unknown names arrive as `message`. */
const NAMED = ['hello', 'ping', 'changed', 'scan', 'lease-stolen', 'lease-granted', 'attention', 'lab-ports', 'error'] as const
const MAX_RETRY_MS = 15_000
const QUIET_MS = 45_000          // boardd pings every 15 s; this long without a frame means the proxy is gone

type Handlers = Parameters<Events['listen']>[0]
let shared: Events | null = null

/** The page's one event stream (a second call gets the same one). */
export function events(path = 'api/events'): Events {
  return shared ??= open(path)
}

function open(path: string): Events {
  const listeners = new Set<Handlers>()
  let source: EventSource | null = null
  let live = false, attempts = 0
  let retry: number | undefined, quiet: number | undefined

  const alive = () => { window.clearTimeout(quiet); quiet = window.setTimeout(drop, QUIET_MS) }
  const tell = (name: 'lost' | 'back') => { for (const listener of listeners) listener[name]?.() }
  /** Close what is open, keeping the record of whether the page had a live stream (drop() reports it). */
  const closeSource = () => {
    window.clearTimeout(retry); window.clearTimeout(quiet)
    source?.close(); source = null
  }
  function drop() {
    closeSource()
    if (!listeners.size) { live = false; return }
    if (live) { live = false; tell('lost') }
    retry = window.setTimeout(connect, Math.min(500 * 2 ** attempts++, MAX_RETRY_MS))
  }
  const accept = (name: string) => (event: Event) => {
    if (!source) return
    alive()
    // The keepalive is a sign of life, not news: it must not make listeners re-read anything.
    if (name === 'ping') return
    const data = event as MessageEvent
    let value: unknown = data.data
    try { value = JSON.parse(String(data.data)) } catch { /* a plain string is a value too */ }
    for (const listener of listeners) listener.event(name, value)
  }
  function connect() {
    if (!listeners.size) return
    window.clearTimeout(retry)
    source?.close()
    const stream = source = new EventSource(path)
    stream.onopen = () => {
      if (stream !== source) return
      attempts = 0
      alive()
      if (!live) { live = true; tell('back') }
    }
    stream.onerror = () => { if (stream === source) drop() }
    stream.onmessage = accept('message')
    for (const name of NAMED) stream.addEventListener(name, accept(name))
  }

  // A page in a background tab has nothing to keep alive; coming back to it (or the network coming back) is when a
  // dead stream is noticed at once rather than at the next retry.
  const wake = () => { if (!source && listeners.size) { attempts = 0; connect() } }
  const onVisible = () => { if (document.visibilityState === 'visible') wake() }
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', wake)

  return {
    listen(handlers) {
      listeners.add(handlers)
      if (!source) connect()
      return () => {
        listeners.delete(handlers)
        if (listeners.size) return
        document.removeEventListener('visibilitychange', onVisible)
        window.removeEventListener('online', wake)
        closeSource()
        live = false
        shared = null            // a page that comes back to this stream starts a fresh one, with its own retries
      }
    },
  }
}
