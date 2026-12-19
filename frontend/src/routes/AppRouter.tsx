import { lazy, Suspense, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { useAuth } from '../auth/authContext'
import { AuthProvider } from '../auth/AuthProvider'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { IdleLogout } from '../components/IdleLogout'
import { LoadingState } from '../components/ui/Feedback'
import { ToastProvider } from '../components/toast/ToastProvider'
import MainLayout from '../layouts/MainLayout'
import AuditPage from '../pages/AuditPage'
import ChangePasswordPage from '../pages/ChangePasswordPage'
import DashboardPage from '../pages/DashboardPage'
import IncidentClosurePage from '../pages/IncidentClosurePage'
import IncidentDetailPage from '../pages/IncidentDetailPage'
import IncidentEvidencePage from '../pages/IncidentEvidencePage'
import IncidentFollowUpPage from '../pages/IncidentFollowUpPage'
import IncidentFormPage from '../pages/IncidentFormPage'
import IncidentResolutionPage from '../pages/IncidentResolutionPage'
import IncidentSurveyPage from '../pages/IncidentSurveyPage'
import IncidentsPage from '../pages/IncidentsPage'
import LoginPage from '../pages/LoginPage'
import NotFoundPage from '../pages/NotFoundPage'
import ReportsPage from '../pages/ReportsPage'
import UsersPage from '../pages/UsersPage'
import VerifyActaPage from '../pages/VerifyActaPage'
import type { UserRole } from '../types/user'

// Pantallas pesadas que no todos usan: se descargan al abrirlas (bundle inicial < 500 kB)
const ActaPage = lazy(() => import('../pages/ActaPage'))
const IncidentCasePage = lazy(() => import('../pages/IncidentCasePage'))
const SettingsPage = lazy(() => import('../pages/SettingsPage'))
const PlatformPage = lazy(() => import('../pages/PlatformPage'))
const QualityPage = lazy(() => import('../pages/QualityPage'))
const UserImportPage = lazy(() => import('../pages/UserImportPage'))

function Deferred({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  // Si la pantalla no se puede descargar (p. ej., tras publicar una versión nueva), se avisa en lugar de quedar en blanco
  return (
    <ErrorBoundary resetKey={pathname}>
      <Suspense fallback={<LoadingState />}>{children}</Suspense>
    </ErrorBoundary>
  )
}

/** Cualquier error al dibujar una pantalla muestra un aviso con salida, nunca una página en blanco. */
function GuardedRoutes() {
  const { pathname } = useLocation()
  return (
    <ErrorBoundary resetKey={pathname}>
      <AppRoutes />
    </ErrorBoundary>
  )
}

/** Exige sesión iniciada; si la contraseña es temporal, obliga a cambiarla. */
function RequireAuth() {
  const { user, initializing, loggedOut } = useAuth()
  const location = useLocation()

  if (initializing) return <LoadingState label="Verificando sesión…" />
  if (!user) {
    return <Navigate replace state={loggedOut ? undefined : { from: location.pathname + location.search }} to="/login" />
  }
  if (user.mustChangePassword && location.pathname !== '/cambiar-contrasena') {
    return <Navigate replace to="/cambiar-contrasena" />
  }
  return (
    <>
      {/* Computadoras compartidas: cierra la sesión tras 30 min sin actividad */}
      <IdleLogout />
      <Outlet />
    </>
  )
}

function RequireRole({ roles, children }: { roles: UserRole[]; children: ReactNode }) {
  const { user } = useAuth()
  if (!user || !roles.includes(user.role)) return <NotFoundPage forbidden />
  return children
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { user, initializing } = useAuth()
  const location = useLocation()
  if (initializing) return <LoadingState label="Verificando sesión…" />
  if (user) {
    const from = (location.state as { from?: string } | null)?.from
    return <Navigate replace to={from && from !== '/login' ? from : '/dashboard'} />
  }
  return children
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Navigate replace to="/dashboard" />} path="/" />
      <Route
        element={
          <PublicOnly>
            <LoginPage />
          </PublicOnly>
        }
        path="/login"
      />
      {/* Enlace directo del colegio: precarga su código en el ingreso */}
      <Route
        element={
          <PublicOnly>
            <LoginPage />
          </PublicOnly>
        }
        path="/c/:prefix"
      />
      {/* Pública: verificación de actas impresas (sin sesión) */}
      <Route element={<VerifyActaPage />} path="/verificar" />
      <Route element={<RequireAuth />}>
        <Route element={<ChangePasswordPage />} path="/cambiar-contrasena" />
        <Route element={<MainLayout />}>
          <Route element={<DashboardPage />} path="/dashboard" />
          <Route element={<IncidentsPage />} path="/incidencias" />
          <Route element={<IncidentFormPage />} path="/incidencias/nueva" />
          <Route element={<IncidentDetailPage />} path="/incidencias/:code" />
          <Route element={<IncidentFormPage />} path="/incidencias/:code/editar" />
          <Route element={<IncidentFollowUpPage />} path="/incidencias/:code/seguimiento" />
          <Route element={<IncidentEvidencePage />} path="/incidencias/:code/evidencias" />
          <Route element={<Deferred><IncidentCasePage /></Deferred>} path="/incidencias/:code/convivencia" />
          <Route element={<IncidentResolutionPage />} path="/incidencias/:code/resolucion" />
          <Route element={<IncidentClosurePage />} path="/incidencias/:code/cierre" />
          <Route element={<Deferred><ActaPage /></Deferred>} path="/incidencias/:code/acta/:number" />
          <Route element={<IncidentSurveyPage />} path="/incidencias/:code/encuesta" />
          <Route
            element={
              <RequireRole roles={['Administrador']}>
                <UsersPage />
              </RequireRole>
            }
            path="/usuarios"
          />
          <Route
            element={
              <RequireRole roles={['Administrador']}>
                <Deferred>
                  <UserImportPage />
                </Deferred>
              </RequireRole>
            }
            path="/usuarios/carga"
          />
          <Route
            element={
              <RequireRole roles={['Orientador', 'Administrador']}>
                <ReportsPage />
              </RequireRole>
            }
            path="/reportes"
          />
          <Route
            element={
              <RequireRole roles={['Administrador']}>
                <AuditPage />
              </RequireRole>
            }
            path="/auditoria"
          />
          <Route
            element={
              <RequireRole roles={['Administrador']}>
                <Deferred>
                  <SettingsPage />
                </Deferred>
              </RequireRole>
            }
            path="/ajustes"
          />
          <Route
            element={
              <RequireRole roles={['Plataforma']}>
                <Deferred>
                  <PlatformPage />
                </Deferred>
              </RequireRole>
            }
            path="/plataforma"
          />
          <Route
            element={
              <RequireRole roles={['Plataforma']}>
                <Deferred>
                  <QualityPage />
                </Deferred>
              </RequireRole>
            }
            path="/plataforma/calidad"
          />
          <Route element={<NotFoundPage />} path="*" />
        </Route>
      </Route>
    </Routes>
  )
}

function AppRouter() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <GuardedRoutes />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  )
}

export default AppRouter
