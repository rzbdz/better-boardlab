/**
 * What a package would write, drawn as maps: one per medium, a lane for the partition table and one for what the
 * package writes into it, at true scale, with a tick at every boundary. A block's name sits inside it when it fits;
 * a name too wide for its block goes in the rows just below, laid out from its own offset, in the fewest rows that
 * keep names from overlapping — measured at the track's real width, so no two names ever collide, whatever the
 * medium's proportions. A legend lists every partition with its size and range and lights its block on hover or focus.
 * The boot chain's own partitions (a plan's `system`) are marked, and nothing else about them differs. It draws a
 * `FlashPlan` as the backend gave it and knows no medium, partition name or backend.
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { FlashMedium, FlashPartition, FlashPlan } from 'boardlab-core/shared/types.ts'

export function sizeText(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes >= 2 ** 30) return `${(bytes / 2 ** 30).toFixed(bytes % 2 ** 30 ? 1 : 0)} GiB`
  if (bytes >= 2 ** 20) return `${(bytes / 2 ** 20).toFixed(bytes % 2 ** 20 ? 1 : 0)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(bytes % 1024 ? 1 : 0)} KiB`
  return `${bytes} B`
}

export interface Block { name: string, offset: number, size: number, rest: boolean, system: boolean }
interface Lane { label: string, kind: 'partition' | 'write', blocks: Block[] }

/** The lanes of a medium and the length they are drawn against: the medium's size when it is known and holds them all. */
function lanesOf(medium: FlashMedium, chosen: Set<string> | null): { lanes: Lane[], total: number } {
  const placed = medium.partitions.filter(part => part.offset !== null)
  const reach = (part: FlashPartition) => part.size ?? part.payload ?? 1
  const end = Math.max(0, ...placed.map(part => part.offset! + reach(part)))
  const total = medium.size !== null && medium.size >= end ? medium.size : end
  // A partition with no size runs to the end of the medium, when the medium's size is known.
  const span = (part: FlashPartition) => part.size ?? (medium.size !== null ? medium.size - part.offset! : part.payload ?? 1)
  const block = (part: FlashPartition, size: number): Block => ({ name: part.name, offset: part.offset!, size: Math.max(1, size), rest: part.size === null, system: !!part.system })
  const lanes: Lane[] = []
  if (placed.length) lanes.push({ label: '分区表', kind: 'partition', blocks: placed.map(part => block(part, span(part))) })
  const written = placed.filter(part => part.image && part.payload && (!chosen || chosen.has(part.name)))
  if (written.length) lanes.push({ label: chosen ? '将写入' : '包里的内容', kind: 'write', blocks: written.map(part => block(part, part.payload!)) })
  return { lanes, total }
}

/** The track's real width, read once it is laid out and again whenever it changes. */
function useTrackWidth(): [RefObject<HTMLDivElement>, number] {
  const track = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const node = track.current
    if (!node) return
    const read = () => setWidth(node.clientWidth)
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [track, width]
}

/**
 * Where each name goes: inside its block when the block is at least as wide as the name (the 系统 badge included),
 * else in the rows below, first-fit from the name's own offset, so no two names ever share space. Widths are measured
 * from a probe in the same font; before the first measure (a test's jsdom, a page still laying out) a name is taken
 * to fit only when its block holds a character's worth of room per letter at a typical track width, so the drawing
 * never waits on measurement to say something sensible.
 */
export function placeNames(blocks: Block[], total: number, width: number, names: Map<string, number>): { below: Set<string>, rows: Map<string, number> } {
  const outside: string[] = []
  const rows = new Map<string, number>()
  const ends: number[] = []
  for (const item of [...blocks].sort((a, b) => a.offset - b.offset)) {
    const room = width * item.size / total
    const need = names.get(item.name) ?? 0
    if (room >= need) continue
    outside.push(item.name)
    // A name at the very end of the medium is drawn back from the edge, never past the card.
    const left = Math.min(width * item.offset / total, Math.max(0, width - need))
    const right = Math.min(width, left + need)
    let row = ends.findIndex(end => end <= left)
    if (row < 0) { row = ends.length; ends.push(0) }
    ends[row] = Math.max(ends[row]!, right)
    rows.set(item.name, row)
  }
  return { below: new Set(outside), rows }
}

function useNames(lane: Lane, total: number, width: number, probe: RefObject<HTMLSpanElement>): { below: Set<string>, rows: Map<string, number> } {
  const [places, setPlaces] = useState<{ below: Set<string>, rows: Map<string, number> }>({ below: new Set(), rows: new Map() })
  useLayoutEffect(() => {
    const measured = new Map<string, number>()
    for (const item of lane.blocks) {
      // The badge (系统) is part of what a block's label takes: a name that fits without it would clip it.
      const text = item.name + (item.system ? '  系统' : '')
      const node = probe.current
      if (node) { node.textContent = text; measured.set(item.name, node.getBoundingClientRect().width + 8) } else measured.set(item.name, text.length * 7 + 8)
    }
    if (!width) {
      // Not laid out yet (a test's jsdom, a page still arranging): guess from a typical proportion of the track, and
      // say nothing too wide; the real measurement follows at once.
      for (const [name, at] of measured) measured.set(name, at * 0.35)
      setPlaces(placeNames(lane.blocks, total, 480, measured))
      return
    }
    setPlaces(placeNames(lane.blocks, total, width, measured))
  }, [lane, total, width, probe])
  return places
}

function LaneRow({ lane, total }: { lane: Lane, total: number }) {
  const [hot, setHot] = useState<string | null>(null)
  const [track, width] = useTrackWidth()
  const probe = useRef<HTMLSpanElement>(null)
  const { below, rows } = useNames(lane, total, width, probe)
  const edges = new Set<number>()
  for (const item of lane.blocks) { edges.add(item.offset); edges.add(item.offset + item.size) }
  const range = (item: Block) => `${sizeText(item.offset)}–${item.rest ? '末尾' : sizeText(item.offset + item.size)}`
  const describe = (item: Block) => `${item.name}${item.system ? '（系统）' : ''} · ${item.rest ? '剩余空间' : sizeText(item.size)} · ${range(item)}`
  return (
    <div className='fl-map-lane'>
      <span className='fl-lane-label'>{lane.label}</span>
      <div className='fl-map-body'>
        <div className='fl-map-track' ref={track}>
          {lane.blocks.map(item => (
            <span key={item.name} data-kind={lane.kind} data-system={item.system ? 'true' : undefined}
              data-highlight={hot === item.name ? 'true' : 'false'}
              style={{ left: `${100 * item.offset / total}%`, width: `${100 * item.size / total}%` }}
              onMouseEnter={() => setHot(item.name)} onMouseLeave={() => setHot(null)} title={describe(item)}>
              {!below.has(item.name) && <b>{item.name}{item.system && <i className='fl-map-sys'>系统</i>}</b>}
            </span>
          ))}
          {[...edges].filter(at => at > 0 && at < total).map(at => <i key={at} className='fl-map-boundary' style={{ left: `${100 * at / total}%` }} />)}
        </div>
        {/* Names that did not fit: one row per line a lane needs, each at its block's own offset. */}
        {rows.size > 0 && <div className='fl-map-names' style={{ height: `${rows.size * 16}px` }}>
          {lane.blocks.filter(item => below.has(item.name)).map(item => (
            <span key={item.name} className='tight' data-system={item.system ? 'true' : undefined}
              style={{ left: `${100 * item.offset / total}%`, top: `${rows.get(item.name)! * 16}px` }}
              onMouseEnter={() => setHot(item.name)} onMouseLeave={() => setHot(null)} title={describe(item)}>{item.name}{item.system && <em className='fl-map-sys'>系统</em>}</span>
          ))}
        </div>}
        {/* The ruler for names: hidden, same font, never shown. */}
        <span ref={probe} className='fl-measure' aria-hidden='true' />
        <ul className='fl-map-legend'>
          {lane.blocks.map(item => (
            <li key={item.name} data-kind={lane.kind} data-system={item.system ? 'true' : undefined} tabIndex={0} title={describe(item)}
              onMouseEnter={() => setHot(item.name)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(item.name)} onBlur={() => setHot(null)}>
              <strong>{item.name}</strong>{item.system && <em className='fl-sys'>系统</em>}
              <span>{item.rest ? '剩余空间' : sizeText(item.size)} · {range(item)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** One medium: its kind, label and size, then its lanes. `chosen`, when given, limits the written lane to those. */
export function MediumMap({ medium, chosen = null }: { medium: FlashMedium, chosen?: Set<string> | null }) {
  const { lanes, total } = lanesOf(medium, chosen)
  // The backend's own `kind` (a flash, a disk) says what the medium is; a kind this page does not know is left to
  // the label, which the backend gives anyway.
  const kind = medium.kind === 'nor' ? 'NOR' : medium.kind === 'emmc' ? '块设备' : medium.kind || null
  return (
    <div className='fl-map'>
      <div className='fl-map-heading'>
        <strong className='fl-map-title'>{medium.label}</strong>
        <span className='fl-map-meta'>{kind && <span className='tag'>{kind}</span>}{total ? sizeText(total) : ''}</span>
      </div>
      {lanes.length && total ? lanes.map(lane => <LaneRow key={lane.label} lane={lane} total={total} />) : <div className='sub small'>这个介质上没有可以画出来的分区。</div>}
    </div>
  )
}

export function PlanMap({ plan, chosen = null }: { plan: FlashPlan, chosen?: Set<string> | null }) {
  return <div className='fl-maps'>{plan.media.map(medium => <MediumMap key={medium.id} medium={medium} chosen={chosen} />)}</div>
}
