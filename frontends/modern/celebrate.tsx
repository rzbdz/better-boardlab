/**
 * A celebration for a boardlab that was updated: the page reloads onto the new version (boardd serves this page from
 * the release it runs), and the first look at the new revision brings a small card and a burst of confetti. No library:
 * one canvas, a few hundred rectangles, gravity and drag, and it stops itself. A person who asked the system for less
 * motion gets the card alone.
 */
import { useEffect, useRef } from 'react'
import { Icon } from './kit.tsx'
import { Markdown } from './markdown.tsx'

interface Bit { x: number, y: number, vx: number, vy: number, w: number, h: number, a: number, spin: number, color: string, life: number }

const COLORS = ['#f6c445', '#f2724b', '#5ec2a8', '#5a8dee', '#c77dff', '#ff8fb1', '#7bd389']

/** A burst from the top centre and both top corners, about 5 s of falling paper. */
function confetti(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return () => {}
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const size = () => { canvas.width = canvas.clientWidth * dpr; canvas.height = canvas.clientHeight * dpr }
  size()
  const W = () => canvas.width / dpr, H = () => canvas.height / dpr
  const bits: Bit[] = []
  const burst = (x: number, y: number, n: number, speed: number, spread: number) => {
    for (let i = 0; i < n; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * spread
      const v = speed * (0.5 + Math.random())
      bits.push({ x, y, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v, w: 5 + Math.random() * 6, h: 8 + Math.random() * 8,
        a: Math.random() * Math.PI, spin: (Math.random() - 0.5) * 0.3, color: COLORS[i % COLORS.length]!, life: 1 })
    }
  }
  burst(W() / 2, H() * 0.32, 90, 9, 1.6)
  burst(W() * 0.12, H() * 0.22, 45, 7, 1.2)
  burst(W() * 0.88, H() * 0.22, 45, 7, 1.2)
  let last = performance.now(), raf = 0
  const frame = (now: number) => {
    const dt = Math.min(40, now - last) / 16.7
    last = now
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, W(), H())
    let alive = 0
    for (const b of bits) {
      b.vy += 0.16 * dt
      b.vx *= 0.995
      b.x += b.vx * dt
      b.y += b.vy * dt
      b.a += b.spin * dt
      if (b.y > H() * 0.55) b.life -= 0.012 * dt
      if (b.life <= 0) continue
      alive++
      ctx.save()
      ctx.globalAlpha = Math.max(0, Math.min(1, b.life))
      ctx.translate(b.x, b.y)
      ctx.rotate(b.a)
      ctx.fillStyle = b.color
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.a * 1.7)))
      ctx.restore()
    }
    if (alive) raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)
  return () => cancelAnimationFrame(raf)
}

export function Celebration({ version, revision, notes, close }: { version: string, revision: string, notes?: string | null, close: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const node = canvas.current
    if (!node || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    return confetti(node)
  }, [])
  // The card is a notice, never a wall: Escape, or a click on the page around it, puts it away like its button does.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])
  return <div className='party' role='dialog' aria-label='boardlab 已更新' aria-modal='false' onClick={event => { if (event.target === event.currentTarget) close() }}>
    <canvas ref={canvas} className='party-canvas' aria-hidden='true' />
    <div className='party-card' onClick={event => event.stopPropagation()}>
      <div className='party-emoji' aria-hidden='true'>🎉</div>
      <h2>boardlab 已更新</h2>
      <p className='lead'>现在是 <b>{version}</b><span className='mono sub'> · {revision.slice(0, 7)}</span>，这次刷新用的就是它的页面。</p>
      {notes && <div className='party-news'><div className='sub small'>这次的更新</div><Markdown text={notes.replace(/^#\s+boardlab[^\n]*\n+/, '').replace(/^\d{4}-\d{2}-\d{2}\n+/, '')} /></div>}
      <div className='foot'><button type='button' className='pill dark' onClick={close}><Icon name='check' />好</button></div>
    </div>
  </div>
}
