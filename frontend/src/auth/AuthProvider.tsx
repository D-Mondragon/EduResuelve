import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { api, ApiError, flushPerformance, getToken, setToken, UNAUTHORIZED_EVENT } from '../lib/api'
import { writeLastActivity } from '../lib/idle'
import { purgePending } from '../lib/offlineQueue'
import type { User } from '../types/user'
import { AuthContext, type AuthContextValue } from './authContext'

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [initializing, setInitializing] = useState(() => getToken() !== null)
  const [sessionMessage, setSessionMessage] = useState('')
  const [loggedOut, setLoggedOut] = useState(false)

  // Restaura la sesión guardada
  useEffect(() => {
    if (!getToken()) return
    let active = true
    api
      .me()
      .then((me) => {
        if (active) setUser(me)
      })
      .catch(() => {
        if (active) setToken(null)
      })
      .finally(() => {
        if (active) setInitializing(false)
      })
    return () => {
      active = false
    }
  }, [])

  // Sesión expirada o cuenta desactivada desde otra pantalla
  useEffect(() => {
    function handleUnauthorized(event: Event) {
      setUser(null)
      setSessionMessage((event as CustomEvent<string>).detail ?? 'Tu sesión expiró.')
    }
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized)
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized)
  }, [])

  const login = useCallback(async (dni: string, password: string, institution?: string) => {
    try {
      const result = await api.login(dni, password, institution)
      if (!result.token || !result.user) {
        return { error: result.error ?? 'No se pudo iniciar sesión.', needsInstitution: result.needsInstitution }
      }
      setToken(result.token)
      writeLastActivity(Date.now()) // la cuenta de inactividad empieza de nuevo
      setSessionMessage('')
      setLoggedOut(false)
      setUser(result.user)
      return null
    } catch (error) {
      return { error: error instanceof ApiError ? error.message : 'No se pudo iniciar sesión.' }
    }
  }, [])

  const navigate = useNavigate()

  const logout = useCallback(async (message?: string) => {
    // Las llamadas toman el token antes de borrarlo; si falla la red, la sesión local se elimina igual.
    void flushPerformance()
    // Al cerrar sesión a propósito se borran las evidencias guardadas sin conexión (el menú avisa antes).
    // Si la sesión se cierra sola (inactividad), se conservan cifradas hasta volver a entrar (máx. 72 h).
    if (!message && user) void purgePending(user.id).catch(() => undefined)
    const request = api.logout().catch(() => undefined)
    setToken(null)
    setUser(null)
    setSessionMessage(message ?? '')
    setLoggedOut(true)
    navigate('/login', { replace: true })
    await request
  }, [navigate, user])

  const value = useMemo<AuthContextValue>(
    () => ({ user, initializing, sessionMessage, loggedOut, login, logout, updateUser: setUser }),
    [user, initializing, sessionMessage, loggedOut, login, logout],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
