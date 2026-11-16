/** Finding one board: whether the lab or a person brings it into download mode. */
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../src/ui/api.ts'
import type { LabPorts as LabPortsData, LabSettings } from 'boardlab-core/shared/types.ts'
import { Icon, refreshNow, useUI } from './kit.tsx'

/** A board is found by its host, or by one empty slot on it. */
export function DiscoverBoardDialog({ lab, host, slot, close }: { lab: LabSettings, host: string, slot?: string, close: () => void }) {  const ui = useUI()
  const auto = () => ui.layer(next => <AutoDiscoverDialog lab={lab} host={host} slot={slot} close={next} />)
  const manual = () => ui.layer(next => <ManualBindDialog lab={lab} host={host} close={next} />)
  return <>
    <h2>发现这块板 · {host}{slot ? ` / ${slot.split('/').at(-1)}` : ''}</h2>
    <div className="lead">板子得先进入下载模式，实验室才能认出它的串口和下载口。选由谁来让它进下载模式：</div>
    <div className="opts">
      <button className="opt" onClick={auto} disabled={!lab.canDiscover}><Icon name="zap" /><span><b>自动刷机</b><span>{slot ? '复位这个槽位的复位线，看串口认出插上的板子。只动这一个槽位。' : '实验室控制复位/下载线，自己让板子进下载模式并登记。接在空闲复位线上的板子会被复位。'}</span></span></button>
      <button className="opt" onClick={manual} disabled={!lab.canBind}><Icon name="hand" /><span><b>人工刷机</b><span>板子没有复位线或按钮：你按住 BOOT 再按 RESET，让它进下载模式，再按新出现的下载口登记。</span></span></button>
    </div>
    <div className="foot"><button className="pill" onClick={close}>取消</button></div>
  </>
}

/** The whole lab: choose the host, then how its board should enter download mode. */
export function DiscoverLabDialog({ lab, close }: { lab: LabSettings, close: () => void }) {
  const ui = useUI()
  const [host, setHost] = useState(lab.hosts[0] ?? '')
  const next = (mode: 'auto' | 'manual') => ui.layer(closeNext => mode === 'auto'
    ? <AutoDiscoverDialog lab={lab} host={host} close={closeNext} />
    : <ManualBindDialog lab={lab} host={host} close={closeNext} />)
  return <>
    <h2>发现板子 · 实验室 {lab.id}</h2>
    <div className="lead">先选板子在哪台主机上，再选由谁来让它进入下载模式：</div>
    <label className="field wide"><span>主机</span>
      <select className="select" value={host} onChange={event => setHost(event.target.value)} disabled={!lab.hosts.length}>
        {!lab.hosts.length && <option value="">实验室没有报告主机</option>}
        {lab.hosts.map(item => <option key={item} value={item}>{item}</option>)}
      </select>
    </label>
    <div className="opts">
      <button className="opt" onClick={() => next('auto')} disabled={!lab.canDiscover || !host}><Icon name="zap" /><span><b>自动刷机</b><span>实验室控制复位/下载线，自己让板子进下载模式并登记。接在空闲复位线上的板子会被复位。</span></span></button>
      <button className="opt" onClick={() => next('manual')} disabled={!lab.canBind || !host}><Icon name="hand" /><span><b>人工刷机</b><span>板子没有复位线或按钮：你按住 BOOT 再按 RESET，让它进下载模式，再按新出现的下载口登记。</span></span></button>
    </div>
    <div className="foot"><button className="pill" onClick={close}>取消</button></div>
  </>
}

/** Automatic discovery, of one host or one slot, with GPIO numbers tried first when the person knows them. */
function AutoDiscoverDialog({ lab, host, slot, close }: { lab: LabSettings, host: string, slot?: string, close: () => void }) {
  const ui = useUI()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const start = () => {
    setBusy(true)
    close()
    // Discovery can run for minutes; the page shows its progress and its cancel button as boardd reports it.
    void api.discoverLab(lab.id, { ...(slot ? { slots: [slot] } : { host }), prefer: typed || undefined })
      .then(out => ui.toast('开始发现', out.message), error => ui.fail('发现失败', error))
    // boardd marks the discovery running before it answers; read the state again so the cancel button appears now.
    window.setTimeout(() => void refreshNow().catch(() => {}), 400)
  }
  return <>
    <h2>自动刷机 · {host}{slot ? ` / ${slot.split('/').at(-1)}` : ''}</h2>
    <div className="lead">{slot ? <>复位这个槽位的复位线，看哪个串口有反应、哪个下载口出现，把板子配成一对并登记。<b>只动这一个槽位。</b></> : <>实验室逐个拉这台主机上还没用过的复位线，看哪个串口有反应、哪个下载口出现，把板子配成一对并登记。<b>接在这些线上的板子会被复位。</b>已经在用的板子不受影响。</>}</div>
    <label className="field wide" style={{ marginTop: 12 }}><span>先试这些 GPIO（可选）</span>
      <input className="input" placeholder="例如 12,13、GPIO12、gpio_13、P15" value={typed} onChange={event => setTyped(event.target.value)} />
      <span className="sub small">{typed ? '会先试这些，再按主机原来的顺序试别的；认不出编号会提示。' : '知道这批板子接在哪些排针上时填上，先试这些；不填就按主机原来的顺序。'}</span>
    </label>
    <div className="foot"><button className="pill" onClick={close}>返回</button><button className="pill danger" disabled={busy} onClick={start}>开始自动发现</button></div>
  </>
}

/** The manual path: the board is already in download mode, so the port that just appeared is the board. */
function ManualBindDialog({ lab, host, close }: { lab: LabSettings, host: string, close: () => void }) {
  const ui = useUI()
  const [ports, setPorts] = useState<LabPortsData | null>(null)
  const [usb, setUsb] = useState('')
  const [consoleId, setConsoleId] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async (fresh: boolean) => {
    setError(null)
    setLoading(true)
    try {
      const next = await api.labPorts(lab.id, fresh)
      setPorts(next)
      const entry = next.hosts.find(item => item.host === host)
      const usbs = entry?.usb ?? [], consoles = entry?.consoles ?? []
      // The unique port (and unique console) is the board a person is holding; several are their decision.
      setUsb(pick => usbs.some(item => item.id === pick) ? pick : usbs.length === 1 ? usbs[0]!.id : '')
      setConsoleId(pick => consoles.some(item => item.id === pick) ? pick : consoles.length === 1 ? consoles[0]!.id : '')
      if (next.error) setError(`实验室没报全空闲端口：${next.error}`)
    } catch (failure) { setError((failure as Error).message) }
    finally { setLoading(false) }
  }, [lab.id, host])
  useEffect(() => { void load(true) }, [load])
  const entry = ports?.hosts.find(item => item.host === host)
  const submit = async () => {
    setBusy(true)
    try {
      const out = await api.bindLab(lab.id, { host, console: consoleId, usb, name: name.trim() || undefined })
      ui.toast('登记了手工板', `${out.board}：${out.host} 的串口 ${out.console}、下载口 ${out.usb}`)
      await refreshNow()
      close()
    } catch (failure) { ui.fail('登记手工板失败', failure) }
    finally { setBusy(false) }
  }
  return <>
    <h2>人工刷机 · {host}</h2>
    <div className="lead">没有复位线或按钮控制的板子用这个：板子已经在下载模式时，直接按它现在出现的下载口登记。
      <b>请保证此时只有一块还没登记的板子处于下载模式（BROM）</b>：只有一个未绑定的下载口时会自动选中；有多个就自己选，别把串口和下载口配错。</div>
    {error && <p className="warn" style={{ marginTop: 10 }}>{error}</p>}
    {loading && <p className="sub" style={{ marginTop: 12 }}>正在读取这台主机的空闲端口…</p>}
    {!ports ? null : <>
      <label className="field wide" style={{ marginTop: 12 }}><span>下载口</span>
        <select className="select" value={usb} onChange={event => setUsb(event.target.value)} disabled={loading}>
          <option value="">{entry?.usb.length ? `选一个（${entry.usb.length} 个未绑定）` : '没有未绑定的下载口'}</option>
          {(entry?.usb ?? []).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="field wide"><span>串口</span>
        <select className="select" value={consoleId} onChange={event => setConsoleId(event.target.value)} disabled={loading}>
          <option value="">{entry?.consoles.length ? `选一个（${entry.consoles.length} 个空闲）` : '没有空闲串口'}</option>
          {(entry?.consoles ?? []).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <label className="field wide"><span>板名（可选）</span>
        <input className="input" value={name} onChange={event => setName(event.target.value)} placeholder="留空用 tmp-<主机>-<串口>" />
      </label>
      {!entry && !loading && <p className="sub small">实验室还没有报告 {host} 的空闲端口；确认这台主机在实验室里后点「刷新」。</p>}
      {entry && !entry.usb.length && <p className="sub small">没有看到未绑定的下载口：让板子进下载模式（按住 BOOT 再按 RESET）后点「刷新」；已经登记的下载口不算。</p>}
    </>}
    <div className="foot">
      <button className="pill" onClick={() => void load(true)} disabled={busy || loading}>刷新</button>
      <button className="pill" onClick={close}>取消</button>
      <button className="pill dark" disabled={busy || loading || !usb || !consoleId} onClick={() => void submit()}>{busy ? '登记中…' : '登记'}</button>
    </div>
  </>
}
