/**
 * The alerts module's part of the page: recent notifications, and the channels they go to — a Feishu group when nobody
 * is at the desk, the browser when they are. A channel's rules are edited here: which topics and which tags it takes,
 * so a failure goes to the chat group and an aging run's matches go to the group that asked for the soak.
 */
import { call } from '../../ui/api.ts'
import { action, notice, text, type ModuleUi, type PageState, type View } from '../../ui/contract.ts'

const TOPICS = ['failed', 'attention', 'aging', 'free', 'granted', 'stolen'] as const
const TOPIC_TEXT: Record<string, string> = { failed: '失败', attention: '等人', aging: '老化', free: '空闲', granted: '拿锁', stolen: '被抢' }
interface Alert { id: number, at: string, topic: string, board: string | null, title: string, body: string, tags: string[], actor: string, delivered: Array<{ channel: string, ok: boolean, detail: string | null }> }
interface Channel { id: string, kind: string, title: string, enabled: boolean, url: string | null, rules: Array<{ topics: string[], tags: string[] }>, last: { at: string, ok: boolean, detail: string | null } | null }
interface Answer { alerts: Alert[], channels: Channel[] }

let known: Answer | null = null
const load = async () => { known = await call<Answer>('GET', 'api/alerts?limit=30'); return known }
void load().catch(() => {})
const ruleText = (rule: { topics: string[], tags: string[] }) => [rule.topics.length ? rule.topics.map(topic => TOPIC_TEXT[topic] ?? topic).join('/') : '', rule.tags.length ? `#${rule.tags.join(' #')}` : ''].filter(Boolean).join(' ') || '全部'

export const ui: ModuleUi = {
  module: 'alerts',
  views(state: PageState): View[] {
    const data = known
    const recent = data?.alerts ?? ((state as PageState & { alerts?: { recent: Alert[] } }).alerts?.recent ?? [])
    return [{
      id: 'alerts', slot: 'settings', title: '通知', order: 95, help: 'notifications',
      status: data ? { tone: recent.some(alert => alert.topic === 'failed') ? 'warn' : 'ok', text: `${data.channels.length} 个渠道` } : undefined,
      body: [
        text('要人知道的事都记在这里：失败、等人、老化监控匹配。浏览器通知由页面自己发；飞书群等渠道在 boardd 里推送，所以收通知的人不必开着页面。'),
        ...(data ? [] : [text('读取中…')]),
        ...(data?.channels.length ? [] : [notice('还没有通知渠道：用 boardlab alerts channel add feishu <webhook> 加一个飞书群（网页上只能看和改已有的）。', 'neutral')]),
        ...(data?.channels ?? []).map(channel => ({
          kind: 'group' as const,
          title: `${channel.title}  ${channel.enabled ? '' : '（关了）'}`,
          status: channel.last ? { tone: channel.last.ok ? 'ok' as const : 'error' as const, text: channel.last.ok ? '上次成功' : '上次失败' } : undefined,
          body: [
            text([{ code: channel.kind }, channel.url ? `  ${channel.url}` : '', channel.last ? `  上次：${new Date(channel.last.at).toLocaleString()}${channel.last.ok ? '' : `，${channel.last.detail ?? '失败'}`}` : '']),
            { kind: 'facts' as const, items: [{ label: '规则', value: channel.rules.length ? channel.rules.map(ruleText).join('；') : '全部通知' }] },
            {
              kind: 'form' as const, submitLabel: '改规则',
              fields: [
                { kind: 'text' as const, id: 'topics', label: '类型（逗号分开，留空=全部）', initial: channel.rules[0]?.topics.join(',') ?? '', placeholder: TOPICS.join(',') },
                { kind: 'text' as const, id: 'tags', label: '标签（逗号分开，留空=全部）', initial: channel.rules[0]?.tags.join(',') ?? '', placeholder: 'aging-1,board-1' },
              ],
              submit: action(`rules-${channel.id}`, '保存', async input => {
                const split = (value: unknown) => String(value ?? '').split(',').map(word => word.trim()).filter(Boolean)
                const topics = split(input.topics), tags = split(input.tags)
                await call('POST', `api/alerts/channels/${encodeURIComponent(channel.id)}`, { rules: topics.length || tags.length ? [{ topics, tags }] : [] })
                await load(); return '规则已保存'
              }, { intent: 'primary' }),
              secondary: [
                action(`test-${channel.id}`, '发测试', async () => { await call('POST', `api/alerts/channels/${encodeURIComponent(channel.id)}`, { test: true }); await load(); return '测试消息已发' }),
                action(`toggle-${channel.id}`, channel.enabled ? '关掉' : '打开', async () => { await call('POST', `api/alerts/channels/${encodeURIComponent(channel.id)}`, { enabled: !channel.enabled }); await load(); return channel.enabled ? '已关掉' : '已打开' }),
              ],
            },
          ],
        })),
        { kind: 'group' as const, title: '最近的通知', body: [{
          kind: 'list' as const, empty: '还没有通知',
          items: recent.map(alert => ({
            key: String(alert.id),
            title: alert.title,
            description: [alert.body, alert.board, `发到：${alert.delivered.map(item => `${item.channel}${item.ok ? '' : '（失败）'}`).join('、') || '没有渠道'}`].filter(Boolean).join(' · '),
            tag: TOPIC_TEXT[alert.topic] ?? alert.topic,
            status: { tone: alert.topic === 'failed' ? 'error' as const : alert.topic === 'aging' ? 'warn' as const : 'info' as const, text: TOPIC_TEXT[alert.topic] ?? alert.topic },
          })),
        }] },
      ],
    }]
  },
}
