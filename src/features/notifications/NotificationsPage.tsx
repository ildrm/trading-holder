import { Bell, Check, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { apiRequest } from '../../api/client'
import { useI18n } from '../../i18n/I18nProvider'

type NotificationItem = {
  id: string
  severity: 'information' | 'operational' | 'warning' | 'critical'
  eventType: string
  title: string
  message: string
  objectType: string | null
  objectId: string | null
  correlationId: string | null
  occurredAt: string
  readAt: string | null
}

export function NotificationsPage() {
  const { locale, t } = useI18n()
  const [items, setItems] = useState<NotificationItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await apiRequest<{ items: NotificationItem[] }>('/api/v1/notifications?limit=100')
      setItems(result.items)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => { void refresh() }, [refresh])

  const markRead = async (item: NotificationItem) => {
    if (item.readAt) return
    try {
      const result = await apiRequest<{ readAt: string }>(`/api/v1/notifications/${item.id}/read`, { method: 'POST', body: JSON.stringify({ read: true }) })
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, readAt: result.readAt } : entry))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('workspace.loadError'))
    }
  }

  return (
    <div className="workspace-page notifications-page">
      <header className="page-header workspace-header">
        <div><h1>{t('nav.notifications')}</h1><p>{t('notifications.description')}</p></div>
        <button className="icon-button" onClick={() => void refresh()} aria-label={t('workspace.refresh')}><RefreshCw size={16} className={loading ? 'is-spinning' : ''} /></button>
      </header>
      {error && <div className="inline-warning" role="alert">{error}</div>}
      <section className="notification-center" aria-busy={loading}>
        {loading && items.length === 0 && <div className="workspace-empty"><RefreshCw className="is-spinning" size={18} />{t('workspace.loading')}</div>}
        {!loading && items.length === 0 && <div className="workspace-empty"><Bell size={20} />{t('notifications.empty')}</div>}
        {items.map((item) => (
          <button className={`notification-row notification-row--${item.severity}${item.readAt ? ' is-read' : ''}`} key={item.id} onClick={() => void markRead(item)}>
            <span className="notification-row__icon">{item.readAt ? <Check size={16} /> : <Bell size={16} />}</span>
            <span className="notification-row__body"><strong>{item.title}</strong><span>{item.message}</span><small><time dateTime={item.occurredAt}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.occurredAt))}</time>{item.objectType && <> · <bdi dir="ltr">{item.objectType}:{item.objectId}</bdi></>}</small></span>
            <span className="notification-row__status">{item.readAt ? t('notifications.read') : t('notifications.unread')}</span>
          </button>
        ))}
      </section>
    </div>
  )
}
