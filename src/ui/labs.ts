/**
 * The settings section of a module that brings labs: one section per module, holding every lab the module brought as a
 * row, with the row's own settings, its verification and its removal. How many labs there are changes at runtime, so a
 * lab is never a section of its own in the page's list — the module's section is; the module says what that section is
 * called and what its rows do beyond being configured.
 *
 * A module from a market builds one with `labsView(state, { module, title })`; a module that brings none (an older one,
 * or one only boardd's configuration names) gets the same section from the page, so its labs are still configured
 * somewhere without the page naming the module.
 */
import type { LabSettings } from 'boardlab-core/shared/types.ts'
import { action, open, notice, text, type Badge, type Element, type Operation, type Rich, type View } from './contract.ts'
import type { PageState } from './api.ts'
import { api } from './api.ts'

/** The extra a section carries, so the page knows a module's labs already have a section of their own. */
export const LABS_EXTRA = 'labs.module'

/** What a module says about the section its labs live in. */
export interface LabsSection {
  /** The module whose labs this section holds (its id). */
  module: string
  /** The section's id, for `#/settings/<id>`; `<module>-labs` by default. */
  id?: string
  /** The section's title in the settings list: what this module's labs are, in its own words. */
  title: string
  /** One line on what setting these up is for. */
  summary?: string
  /** A help page about it, by name, as a view's `help`. */
  help?: string
  /** Where it belongs in the settings list, a lower number first. */
  order?: number
  /** A line of guidance above the labs. */
  intro?: Rich
  /**
   * The button that adds a lab, by its label: the form asks for a name and — when the module offers more than one — the
   * kind. `false` for a module that adds labs its own way; it puts its own elements in `footer` instead.
   */
  add?: { label: string } | false
  /** The module's own actions on a lab's row (reinstall, its own page), before the ones every lab has. */
  actions?(lab: LabSettings): Operation[]
  /**
   * More on a lab's row than its actions hold: a link the module renders itself (a host's page), the latest line it
   * reports. Put together with the row's own description by the module, since only it knows what it says.
   */
  describe?(lab: LabSettings): Rich | null
  /** Elements below the labs that only the module can give (what it keeps on a host, say); loaded when shown. */
  details?(lab: LabSettings): Element[]
  /**
   * Whether a lab added at runtime is removed from its row by the page (forgetting it, and its boards). `false` for a
   * module whose removal does more first (uninstalling what it put on the machine): it gives its own action.
   */
  removal?: boolean
  /** The module's own elements after the list, for a lab it adds its own way (an install's form, say); needs `add: false`. */
  footer?: Element[]
  /** Whether setting these up is done, for a page that leads someone through them; the module alone knows. */
  done?(labs: LabSettings[]): boolean
  /** How the section stands, in a badge. */
  status?(labs: LabSettings[]): Badge | undefined
}

/** The labs a module brought, as boardd lists them. */
export function labsOf(state: PageState, module: string): LabSettings[] {
  return state.labs.filter(lab => lab.module === module)
}

/** Whether a lab's driver declares access settings of its own, which the page draws and saves. */
const configurable = (lab: LabSettings) => Object.keys(lab.fields).length > 0

/** A lab's settings as a form: the fields its driver declares, by key, and the device range. Empty when it declares none. */
function settingsForm(lab: LabSettings): Element[] {
  const values = lab.values ?? {}
  const fields = Object.entries(lab.fields).filter(([, field]) => !!field).map(([key, field]) => {
    // The four transport settings are named by core; every other key is a secret only when the driver says so.
    const secret = key === 'password' || field!.secret === true
    const placeholder = key === 'password' && lab.hasPassword ? '已保存，留空不改'
      : key === 'jump' ? lab.defaultJump ?? field!.placeholder ?? undefined : field!.placeholder ?? undefined
    return { kind: 'text' as const, id: `field.${key}`, label: field!.label, initial: secret ? '' : values[key] ?? '', placeholder, required: field!.required && !secret, wide: false }
  })
  return [{
    kind: 'form',
    fields: [
      ...fields,
      { kind: 'text', id: 'devices', label: '只列这些板子', initial: lab.devices ?? '', placeholder: '设备名或带 * 的模式，空格分开；留空列出全部', wide: true },
      { kind: 'switch', id: 'enabled', label: '使用这个实验室（保存时验证并打开）', initial: lab.enabled },
    ],
    submitLabel: '保存并验证',
    submit: action('save', '保存并验证', async input => {
      // A secret left empty is sent as none at all: boardd keeps the one it has, as for the password.
      const typed = Object.fromEntries(Object.keys(lab.fields).map(key => [key, String(input[`field.${key}`] ?? '')]))
      const next = await api.configureLab({
        id: lab.id, enabled: input.enabled === true, devices: String(input.devices ?? ''),
        url: typed.url ?? '', username: typed.username ?? '', jump: typed.jump ?? '', password: typed.password || undefined,
        fields: Object.keys(lab.fields).some(key => lab.fields[key]?.custom)
          ? Object.fromEntries(Object.entries(typed).filter(([key]) => lab.fields[key]?.custom))
          : undefined,
      })
      if (next.verifyOk === false) return { message: `保存了，但连不上：${next.verifyMessage ?? ''}` }
      return { message: `保存了${next.enabled ? '，打开了' : ''}${next.verifyMessage ? `：${next.verifyMessage}` : ''}` }
    }, { intent: 'primary' }),
    note: '留空的密码保持已保存的那个。',
  }]
}

/** A lab's settings, over the page; its row opens this. */
function settingsDialog(lab: LabSettings): Element[] {
  const body: Element[] = []
  if (configurable(lab)) body.push(text('这里的每一项都由这个实验室的模块声明；留空的密码保持已保存的那个。'), ...settingsForm(lab))
  else body.push(notice('这个实验室没有能在这里填的访问设置：它按自己模块的页面设置。', 'neutral'))
  if (lab.verifiedAt) body.push(text([lab.verifyOk ? '上次验证通过：' : '上次验证失败：', lab.verifyMessage ?? '', ' · ', { time: lab.verifiedAt }]))
  return body
}

/** Open or close a lab, keeping every setting it has (boardd reads a configure as the whole of the settings it is given). */
const switchOperation = (lab: LabSettings): Operation => action(`switch-${lab.id}`, lab.enabled ? '关闭' : '打开', async () => {
  const values = Object.fromEntries(Object.keys(lab.fields).map(key => [key, (lab.values ?? {})[key] ?? '']))
  const next = await api.configureLab({
    id: lab.id, enabled: !lab.enabled, url: lab.url ?? '', username: lab.username ?? '', jump: lab.jump ?? '', devices: lab.devices ?? '',
    fields: Object.keys(lab.fields).some(key => lab.fields[key]?.custom) ? values : undefined,
  })
  return next.enabled ? `打开了 ${lab.id}${next.verifyMessage ? `：${next.verifyMessage}` : ''}` : `关掉了 ${lab.id}：它的板子从列表里去掉`
})

/** One lab's row: how it stands, what its module offers it, and the settings and removal every lab has. */
function labRow(section: LabsSection, lab: LabSettings) {
  const where = [lab.kind, lab.url?.replace(/^[a-z0-9]+\+/, '') ?? '还没设置', ...(lab.verifyMessage ? [lab.verifyMessage] : []), ...(lab.hosts.length ? [`${lab.hosts.length} 台主机`] : [])].join(' · ')
  return {
    key: lab.id,
    title: lab.id as Rich,
    description: section.describe ? section.describe(lab) ?? where : where as Rich,
    status: lab.busy ? { tone: 'neutral' as const, text: lab.busy.line ? `${lab.busy.label}：${lab.busy.line.slice(0, 60)}` : `${lab.busy.label}…` }
      : !lab.enabled ? { tone: 'warn' as const, text: '关着' } : lab.verifyOk === false ? { tone: 'error' as const, text: '连不上' } : { tone: 'ok' as const, text: lab.verifiedAt ? '在用' : '没用过' },
    actions: [
      ...(section.actions?.(lab) ?? []),
      ...(configurable(lab) ? [open(`settings-${lab.id}`, '设置', `${lab.id} 的设置`, () => settingsDialog(lab))] : []),
      switchOperation(lab),
      action(`test-${lab.id}`, '重新验证', async () => {
        const next = await api.testLab(lab.id)
        if (next.verifyOk === false) throw new Error(next.verifyMessage ?? '连不上')
        return next.verifyMessage ? `连上了：${next.verifyMessage}` : '连上了'
      }),
      ...(lab.addedAs && section.removal !== false ? [action(`remove-${lab.id}`, '删除', async () => {
        await api.removeLab(lab.id)
        return `删除了实验室 ${lab.id}`
      }, { intent: 'danger', confirm: { title: `删除实验室 ${lab.id}`, body: '它的板子从 boardlab 里去掉。有人拿着它的板子时不能删。', action: '删除' } })] : []),
    ],
  }
}

/** The form that adds a lab of this module: a name, and which of the module's kinds when it offers more than one. */
async function addDialog(module: string): Promise<Element[]> {
  const mine = (await api.labKinds()).filter(kind => kind.module === module)
  if (!mine.length) return [notice('这个模块没有能在页面上添加的实验室种类：在 boardd 的配置里写它（例如一个 hub 的各台主机）。', 'neutral')]
  return [{
    kind: 'form',
    fields: [
      { kind: 'text', id: 'id', label: '名字', placeholder: '例如 bench-a（字母、数字、横线、下划线）', required: true },
      ...(mine.length > 1 ? [{ kind: 'choice' as const, id: 'kind', label: '种类', initial: mine[0]!.kind, options: mine.map(kind => ({ value: kind.kind, label: `${kind.title}：${kind.about}` })) }] : []),
    ],
    submitLabel: '添加',
    submit: action('add-lab', '添加', async input => {
      const lab = await api.addLab(String(input.id ?? '').trim(), String(input.kind ?? mine[0]!.kind))
      return { message: `添加了实验室 ${lab.id}：打开它的「设置」，填好访问方式。` }
    }, { intent: 'primary' }),
    note: '添加后它先关着：打开它的设置填好访问方式，保存时验证并打开。',
  }]
}

/**
 * A module's labs as one settings section: every lab a row, with its own actions, its settings over the page, and the
 * add form. The page renders this for a module that brings no section of its own, so every lab is configured somewhere.
 */
export function labsView(state: PageState, section: LabsSection): View {
  const labs = labsOf(state, section.module)
  const body: Element[] = [
    ...(section.intro ? [text(section.intro)] : []),
    ...(labs.length
      ? [{ kind: 'list' as const, items: labs.map(lab => labRow(section, lab)) }]
      : [notice(`还没有配置 ${section.title}：${section.add === false ? '在下面添加一个。' : '在这一页添加一个。'}`, 'neutral')]),
    ...labs.flatMap(lab => section.details?.(lab) ?? []),
  ]
  if (section.add !== false) {
    const label = section.add?.label ?? '添加'
    body.push({ kind: 'actions', actions: [open('add', label, label, () => [], { intent: labs.length ? 'default' : 'primary', load: () => addDialog(section.module) })] })
  } else body.push(...section.footer ?? [])
  return {
    id: section.id ?? `${section.module}-labs`,
    slot: 'settings',
    title: section.title,
    summary: section.summary,
    help: section.help,
    order: section.order,
    status: section.status?.(labs),
    done: section.done ? section.done(labs) : labs.length > 0 && labs.every(lab => lab.enabled && lab.verifyOk !== false),
    extra: { [LABS_EXTRA]: section.module },
    body,
  }
}

/** The section the page gives a module that brought none of its own: its labs are still configured, under its kind. */
export function fallbackLabsView(state: PageState, module: string): View {
  const labs = labsOf(state, module)
  return labsView(state, { module, title: labs[0]?.kind ?? module, summary: '这个模块带来的实验室。', add: { label: '添加实验室' } })
}
