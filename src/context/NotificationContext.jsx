import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from './AuthContext'
import api, { hasRemoteApi } from '../services/api'

const NotificationContext = createContext(null)
const readNotifications = () => JSON.parse(localStorage.getItem('hm_notifications') || '[]')

export function NotificationProvider({ children }) {
  const { user } = useAuth()
  const [storedNotifications, setStoredNotifications] = useState(readNotifications)

  useEffect(() => {
    if (!hasRemoteApi || !user) return undefined
    let active = true
    const refresh = async () => {
      try {
        const { data } = await api.get('/notifications')
        if (active) setStoredNotifications(data)
      } catch (error) {
        if (active) console.error('Unable to load notifications:', error)
      }
    }
    refresh()
    const intervalId = window.setInterval(refresh, 30_000)
    return () => {
      active = false
      window.clearInterval(intervalId)
    }
  }, [user?.id, user?.role])

  useEffect(() => {
    const syncNotifications = (event) => {
      if (!hasRemoteApi && (!event.key || event.key === 'hm_notifications')) {
        setStoredNotifications(readNotifications())
      }
    }
    window.addEventListener('storage', syncNotifications)
    return () => window.removeEventListener('storage', syncNotifications)
  }, [])

  const addNotification = async (message, { audience = 'client', recipientId = user?.id } = {}) => {
    if (hasRemoteApi) {
      try {
        await api.post('/notifications', { message, audience, recipientId })
        const { data } = await api.get('/notifications')
        setStoredNotifications(data)
      } catch (error) {
        console.error('Unable to save notification:', error)
        throw error
      }
      return
    }
    const current = readNotifications()
    const notification = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      message,
      audience,
      ...(recipientId ? { recipientId } : {}),
      createdAt: new Date().toISOString(),
      read: false,
    }
    const next = [notification, ...current]
    setStoredNotifications(next)
    localStorage.setItem('hm_notifications', JSON.stringify(next))
  }

  const notifications = useMemo(() => {
    if (user?.role === 'admin') {
      // الإشعارات القديمة بلا جمهور كانت مخصصة للوحة الإدارة فقط.
      return storedNotifications.filter((item) => item.audience === 'admin' || !item.audience)
    }
    if (user?.role === 'client') {
      return storedNotifications.filter((item) =>
        item.audience === 'clients' ||
        (item.audience === 'client' && item.recipientId === user.id)
      )
    }
    return []
  }, [storedNotifications, user?.id, user?.role])

  const markRead = async () => {
    if (hasRemoteApi) {
      try {
        await api.patch('/notifications/read')
        const { data } = await api.get('/notifications')
        setStoredNotifications(data)
      } catch (error) {
        console.error('Unable to mark notifications as read:', error)
        throw error
      }
      return
    }
    const visibleIds = new Set(notifications.map((item) => item.id))
    const next = readNotifications().map((item) =>
      visibleIds.has(item.id) ? { ...item, read: true } : item
    )
    setStoredNotifications(next)
    localStorage.setItem('hm_notifications', JSON.stringify(next))
  }

  const value = useMemo(() => ({
    notifications,
    addNotification,
    markRead,
    unread: notifications.filter((item) => !item.read).length,
  }), [notifications, user?.id])
  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
}
export const useNotifications = () => useContext(NotificationContext)
