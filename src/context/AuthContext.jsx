import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { mockClients } from '../data/mockClients'
import api, { hasRemoteApi } from '../services/api'
import '../utils/migrateLegacyStorage'

const AuthContext = createContext(null)
const normalizePhone = (value = '') => {
  const input = String(value).trim()
  let digits = input.replace(/\D/g, '')
  if (input.startsWith('+')) return `+${digits}`
  if (digits.startsWith('00')) return `+${digits.slice(2)}`
  if (digits.startsWith('20')) return `+${digits}`
  if (digits.startsWith('0')) return `+20${digits.slice(1)}`
  return `+${digits}`
}
const storedUsers = JSON.parse(localStorage.getItem('hm_users') || 'null')
const savedUsers = Array.isArray(storedUsers)
  ? storedUsers.filter((item) => !/^client\d+@example\.com$/i.test(item.email || ''))
  : null
if (Array.isArray(storedUsers) && savedUsers.length !== storedUsers.length) {
  localStorage.setItem('hm_users', JSON.stringify(savedUsers))
}
const storedUser = JSON.parse(localStorage.getItem('hm_user') || 'null')
if (/^client\d+@example\.com$/i.test(storedUser?.email || '')) {
  localStorage.removeItem('hm_token')
  localStorage.removeItem('hm_user')
  localStorage.removeItem('hm_auth_mode')
}
const getInitialUser = () => {
  if (hasRemoteApi && localStorage.getItem('hm_auth_mode') !== 'remote') {
    localStorage.removeItem('hm_token')
    localStorage.removeItem('hm_user')
    return null
  }
  return JSON.parse(localStorage.getItem('hm_user') || 'null')
}

export function AuthProvider({ children }) {
  const [users, setUsers] = useState(savedUsers || mockClients)
  const [user, setUser] = useState(getInitialUser)

  useEffect(() => {
    const sync = (event) => {
      if (!event.key || event.key === 'hm_users') {
        const nextUsers = JSON.parse(localStorage.getItem('hm_users') || 'null')
        if (Array.isArray(nextUsers)) {
          const currentUsers = nextUsers.filter((item) => !/^client\d+@example\.com$/i.test(item.email || ''))
          if (currentUsers.length !== nextUsers.length) localStorage.setItem('hm_users', JSON.stringify(currentUsers))
          setUsers(currentUsers)
          const currentUser = JSON.parse(localStorage.getItem('hm_user') || 'null')
          if (currentUser?.role === 'client') {
            const updatedUser = nextUsers.find((item) => item.id === currentUser.id)
            if (updatedUser) {
              if (updatedUser.status !== 'active') {
                localStorage.removeItem('hm_token')
                localStorage.removeItem('hm_user')
                setUser(null)
              } else {
                const { password: _password, ...safeUser } = updatedUser
                const sessionUser = { ...safeUser, role: 'client' }
                setUser(sessionUser)
                localStorage.setItem('hm_user', JSON.stringify(sessionUser))
              }
            }
          }
        }
      }
      if (event.key === 'hm_user') setUser(JSON.parse(localStorage.getItem('hm_user') || 'null'))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  useEffect(() => {
    if (!hasRemoteApi || !user || localStorage.getItem('hm_auth_mode') !== 'remote') return undefined
    let active = true
    const syncAccount = async () => {
      try {
        const { data } = await api.get('/auth/me')
        if (!active) return
        setUser(data.user)
        localStorage.setItem('hm_user', JSON.stringify(data.user))
      } catch (error) {
        if (!active) return
        if ([401, 403, 404].includes(error.response?.status)) {
          localStorage.removeItem('hm_token')
          localStorage.removeItem('hm_auth_mode')
          localStorage.removeItem('hm_user')
          setUser(null)
          return
        }
        console.error('Unable to refresh the authenticated account:', error)
      }
    }
    syncAccount()
    const intervalId = window.setInterval(syncAccount, 30_000)
    return () => {
      active = false
      window.clearInterval(intervalId)
    }
  }, [user?.id, user?.role])

  const saveUsers = (next) => {
    setUsers(next)
    localStorage.setItem('hm_users', JSON.stringify(next))
  }

  const login = async (identifier, password) => {
    if (hasRemoteApi) {
      try {
        const { data } = await api.post('/auth/login', { identifier, password })
        localStorage.setItem('hm_token', data.token)
        localStorage.setItem('hm_auth_mode', 'remote')
        localStorage.setItem('hm_user', JSON.stringify(data.user))
        setUser(data.user)
        return { ok: true, user: data.user }
      } catch (error) {
        if (error.response?.status !== 401) {
          return { ok: false, message: error.response?.data?.message || 'تعذر الاتصال بالخادم. حاول مرة أخرى.' }
        }
        return { ok: false, message: error.response.data?.message || 'رقم الهاتف أو البريد الإلكتروني أو كلمة المرور غير صحيحة.' }
      }
    }

    const adminPhone = normalizePhone(import.meta.env.VITE_ADMIN_PHONE || '')
    const adminPassword = String(import.meta.env.VITE_ADMIN_PASSWORD || '')
    const trimmedIdentifier = String(identifier || '').trim()
    const normalizedIdentifier = normalizePhone(trimmedIdentifier)
    const adminIdentifierMatches = trimmedIdentifier.toLowerCase() === 'admin@hm.com' || normalizedIdentifier === adminPhone

    if (adminIdentifierMatches && password === adminPassword && adminPassword) {
      const adminUser = {
        id: 'admin',
        name: 'مدير النظام',
        email: 'admin@hm.com',
        phone: import.meta.env.VITE_ADMIN_PHONE || '',
        role: 'admin',
      }
      localStorage.setItem('hm_token', 'demo-admin')
      localStorage.setItem('hm_user', JSON.stringify(adminUser))
      setUser(adminUser)
      return { ok: true, user: adminUser }
    }

    const client = users.find((item) => normalizePhone(item.phone) === normalizedIdentifier)
    if (!client || password !== client.password) return { ok: false, message: 'رقم الهاتف أو كلمة المرور غير صحيحة.' }
    if (client.status === 'pending') return { ok: false, message: 'حسابك قيد المراجعة. سنبلغك فور اعتماد طلبك.' }
    if (client.status === 'suspended') return { ok: false, message: 'تم إيقاف حسابك مؤقتاً. يرجى التواصل مع الدعم.' }
    if (client.status === 'rejected') return { ok: false, message: `تعذر اعتماد الحساب: ${client.rejectionReason || 'يرجى التواصل مع الدعم.'}` }
    const activeUser = { ...client, password: undefined, role: 'client', forcePasswordChange: Boolean(client.forcePasswordChange) }
    localStorage.setItem('hm_token', `demo-${client.id}`)
    localStorage.setItem('hm_user', JSON.stringify(activeUser))
    setUser(activeUser)
    return { ok: true, user: activeUser }
  }

  const register = async ({ name, phone, password }) => {
    if (hasRemoteApi) {
      try {
        await api.post('/auth/register', { name, phone, password })
        return { ok: true }
      } catch (error) {
        if (!error.response) {
          return { ok: false, message: 'تعذر الاتصال بخادم التسجيل. تأكد من تشغيل MySQL ثم أعد تشغيل npm run dev.' }
        }
        return { ok: false, message: error.response.data?.message || 'تعذر إنشاء الحساب. حاول مرة أخرى.' }
      }
    }
    const normalizedPhone = normalizePhone(phone)
    if (users.some((item) => normalizePhone(item.phone) === normalizedPhone)) {
      return { ok: false, message: 'رقم الهاتف مسجل بالفعل.' }
    }
    const client = {
      id: `CL-${Date.now()}`, name, phone: normalizedPhone, password, status: 'pending', forcePasswordChange: false,
      tier: 'list', rejectionReason: '', createdAt: new Date().toISOString().slice(0, 10),
    }
    saveUsers([client, ...users])
    return { ok: true }
  }

  const updateClient = async (id, updates) => {
    if (hasRemoteApi) {
      const { data } = await api.patch(`/admin/clients/${encodeURIComponent(id)}`, updates)
      setUsers((current) => current.map((item) => item.id === id ? data : item))
      return data
    }
    const updated = users.map((item) => item.id === id ? { ...item, ...updates } : item)
    saveUsers(updated)
    if (user?.id === id) {
      const updatedUser = { ...user, ...updates }
      setUser(updatedUser)
      localStorage.setItem('hm_user', JSON.stringify(updatedUser))
    }
    return updated.find((item) => item.id === id)
  }

  const changePassword = async (password) => {
    if (hasRemoteApi) {
      const { data } = await api.patch('/auth/password', { password })
      setUser(data.user)
      localStorage.setItem('hm_user', JSON.stringify(data.user))
      return
    }
    const updatedUser = { ...user, forcePasswordChange: false }
    setUser(updatedUser)
    localStorage.setItem('hm_user', JSON.stringify(updatedUser))
    saveUsers(users.map((item) => item.id === user.id ? { ...updatedUser, password } : item))
  }

  const resetPassword = async (email, password) => {
    if (hasRemoteApi) return false
    const target = users.find((item) => item.email.toLowerCase() === email.toLowerCase())
    if (!target) return false
    saveUsers(users.map((item) => item.id === target.id ? { ...item, password } : item))
    return true
  }

  const logout = () => {
    localStorage.removeItem('hm_token')
    localStorage.removeItem('hm_user')
    localStorage.removeItem('hm_auth_mode')
    setUser(null)
  }

  const value = useMemo(() => ({
    user, users, login, register, updateClient, changePassword, resetPassword, logout,
    isAdmin: user?.role === 'admin',
  }), [user, users])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)
