/** When a person is needed at a board: getting their attention, and the panel to say it is done. */
import { useState } from 'react'
import { api, type PageState } from '../../../src/ui/api.ts'
import { who, type Run } from '../kit.tsx'

// ---------- a person is needed at a board ----------

/** Get the person's attention: a short tone, a flashing tab title, and a system notification where allowed. */
export function alertPerson(board: string, message: string) {
  try {
    const audio = new AudioContext()
    const tone = audio.createOscillator(), gain = audio.createGain()
    tone.frequency.value = 880
    gain.gain.setValueAtTime(0.15, audio.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.6)
    tone.connect(gain).connect(audio.destination)
    tone.start()
    tone.stop(audio.currentTime + 0.6)
  } catch {}
  flashTitle(`【需要操作】${board}`)
  if ('Notification' in window && Notification.permission === 'granted') {
    const note = new Notification(`${board}：需要你操作`, { body: `${message}\n做完后点这里确认`, tag: `attention-${board}`, requireInteraction: true })
    note.onclick = () => { window.focus(); document.getElementById('attention')?.scrollIntoView({ behavior: 'smooth' }); note.close() }
  }
}

let titleTimer: number | undefined
export function flashTitle(text: string) {
  const original = document.title.replace(/^【需要操作】.*? · /, '')
  window.clearInterval(titleTimer)
  let on = false, count = 0
  titleTimer = window.setInterval(() => {
    on = !on
    document.title = on ? `${text} · ${original}` : original
    if (++count > 40 || (document.hasFocus() && count > 6)) { window.clearInterval(titleTimer); document.title = original }
  }, 800)
}

/**
 * Boards waiting for a person (press RESET, hold BOOT, …), wherever the reset or boot was started: a panel that stays
 * until the board is done waiting, with the button that tells the lab the person did it.
 */
export function AttentionPanel({ state, onRun }: { state: PageState, onRun: Run }) {
  const [later, setLater] = useState<Record<string, string>>({})
  // What waits for a person, as boardd reports it (`state.attention`): a board's reset button, or a lab's search.
  const waiting = (state.attention ?? []).filter(item => later[item.target] !== item.message)
  const canNotify = 'Notification' in window && window.isSecureContext && Notification.permission === 'default'
  if (!waiting.length) return null
  return (
    <div className="attention-panel" id="attention" role="alertdialog" aria-label="需要人操作">
      {waiting.map(item => {
        const board = item.target.startsWith('lab:') ? null : state.boards.find(b => b.name === item.target)
        return (
          <div key={item.target} className="attention-item">
            <div className="grow">
              <b>{board ? board.name : item.target.slice(4)}</b>{board?.lease && <span className="muted"> · {who(board.lease.holder)} 在用</span>}
              <p>{item.message}</p>
            </div>
            <div className="actions">
              <button className="primary" onClick={() => onRun(`已确认：${item.target}`, () => api.confirm(item.target, item.request))}>我已完成</button>
              <button onClick={() => setLater({ ...later, [item.target]: item.message })}>稍后</button>
            </div>
          </div>
        )
      })}
      {canNotify && <button className="link" onClick={() => void Notification.requestPermission()}>开启系统通知（不在这个页面时也能看到）</button>}
    </div>
  )
}
