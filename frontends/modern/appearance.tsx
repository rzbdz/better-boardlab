/**
 * The 外观 controls the `modern` module asks for: the glass's strength and the wallpaper. They are a
 * `modern.appearance` element — the custom type this page knows, the way it knows `terminal.page` — carrying
 * `{ defaults }` from the module; every other frontend draws that element's fallback instead, so the module is safe
 * anywhere.
 *
 * A change is felt at once: the strength redraws the page's custom properties, a wallpaper is painted behind the page
 * before the control settles. What a person picks is kept in this browser (settings.ts).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useUI } from './kit.tsx'
import { EVEREST_SOFT, glassOf } from './liquid.ts'
import { EVEREST_CREDIT } from './credits.ts'
import { adoptDefaults, look, setLook, subscribeLook } from './look.ts'
import { defaultsOf, prepare, type LiquidSettings } from './settings.ts'

/** The strength's own fill, so the native range's track shows how much glass is on. */
const fill = (strength: number) => ({ '--lg-fill': `${Math.max(0, Math.min(100, strength))}%` } as Record<string, string>)

/** The look now, re-rendered when it changes (the slider drags, another tab picks a picture). */
export const useLook = (): LiquidSettings => useSyncExternalStore(subscribeLook, look, look)

/** The module's appearance element: the defaults it carries are this page's look until a person picks their own. */
export function AppearanceElement({ data }: { data: unknown }) {
  const defaults = defaultsOf(data)
  // Only before the first choice: a person's own look must not be reset by a module upgrade.
  useEffect(() => { adoptDefaults(defaults) }, [defaults.glass, defaults.wall]) // eslint-disable-line react-hooks/exhaustive-deps
  return <AppearanceControls />
}

export function AppearanceControls() {
  const ui = useUI()
  const value = useLook()
  const file = useRef<HTMLInputElement>(null)
  const busy = useRef(false)
  const choose = async (picked: File) => {
    if (busy.current) return
    busy.current = true
    try { const custom = await prepare(picked); setLook({ ...value, wall: 'custom', custom }) }
    catch (error) { ui.fail('这张图片用不了', error) }
    finally { busy.current = false }
  }
  return (
    <div className="lg-ctl">
      <div className="lg-row">
        <span>玻璃强度</span>
        <input className="lg-range" type="range" min={0} max={100} step={1} value={value.glass} style={fill(value.glass)}
          aria-label="玻璃强度" onChange={e => setLook({ ...value, glass: Number(e.target.value) })} />
        <span className="lg-num">{value.glass}</span>
      </div>
      <p className="lead">0 是平的（没有玻璃和壁纸），越大玻璃越厚、背后的壁纸越模糊。只在你的浏览器里生效。</p>
      <div className="lg-row">
        <span>串口透明</span>
        <input className="lg-range" type="range" min={0} max={100} step={1} value={value.console ?? Math.round(100 - glassOf(value.glass).console)}
          style={fill(value.console ?? Math.round(100 - glassOf(value.glass).console))}
          aria-label="串口透明度" onChange={e => setLook({ ...value, console: Number(e.target.value) })} />
        <span className="lg-num">{value.console ?? Math.round(100 - glassOf(value.glass).console)}</span>
      </div>
      <p className="lead">串口背后露出多少壁纸：0 是串口自己的配色完全不透，越大越透明（字符仍然清晰）。默认跟随玻璃强度，也可以单独定。</p>
      {value.console !== null && <button className="lg-wall-pick" onClick={() => setLook({ ...value, console: null })}>跟随玻璃强度</button>}
      <div className="lg-walls">
        <button className={`lg-wall-pick${value.wall === 'everest' ? ' on' : ''}`} onClick={() => setLook({ ...value, wall: 'everest' })}>
          <span className="lg-thumb" style={{ backgroundImage: `url("${EVEREST_SOFT}")` }} />珠穆朗玛峰</button>
        {value.custom && <button className={`lg-wall-pick${value.wall === 'custom' ? ' on' : ''}`} onClick={() => setLook({ ...value, wall: 'custom' })}>
          <span className="lg-thumb" style={{ backgroundImage: `url("${value.custom}")` }} />我的图</button>}
        <button className={`lg-wall-pick${value.wall === 'none' ? ' on' : ''}`} onClick={() => setLook({ ...value, wall: 'none' })}>
          <span className="lg-thumb none">—</span>不要壁纸</button>
        <button className="lg-wall-pick" onClick={() => file.current?.click()} title="从这台电脑选一张图片">
          <span className="lg-thumb none">＋</span>换一张…</button>
      </div>
      <input ref={file} type="file" accept="image/*" hidden onChange={e => { const picked = e.target.files?.[0]; e.target.value = ''; if (picked) void choose(picked) }} />
      <p className="lg-credit">壁纸：<a href={EVEREST_CREDIT.source} target="_blank" rel="noreferrer">{EVEREST_CREDIT.title}</a>，{EVEREST_CREDIT.author}，{EVEREST_CREDIT.license}。你选的图片只留在这台电脑的浏览器里。</p>
    </div>
  )
}
