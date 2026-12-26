import { useEffect, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import './App.css'
import LoginPage from './pages/LoginPage'
import SignupPage from './pages/SignupPage'
import ForgotPasswordPage from './pages/ForgotPasswordPage'
import ResetPasswordPage from './pages/ResetPasswordPage'
import DashboardPage from './pages/DashboardPage'
import AnalyzerPage from './pages/AnalyzerPage'
import WelcomePage from './pages/WelcomePage'
import TaxPage from './pages/TaxPage'
import ReportsPage from './pages/ReportsPage'
import SubscribePage from './pages/SubscribePage'
import { getBillingStatus } from './lib/billing'
import { supabase } from './lib/supabase'

function AuthGuard({
  session,
  children,
}: {
  session: Session | null
  children: React.ReactNode
}) {
  if (!session) {
    return <Navigate to="/login" replace />
  }
  return <>{children}</>
}

// Signed in AND a member (or on the free list). Others go to the Subscribe page.
function MemberGuard({ session, children }: { session: Session | null; children: React.ReactNode }) {
  const [state, setState] = useState<'checking' | 'ok' | 'subscribe'>('checking')
  useEffect(() => {
    if (!session) return
    let live = true
    const force = new URLSearchParams(window.location.search).has('welcome')
    getBillingStatus(force)
      .then((s) => live && setState(s.membership.active ? 'ok' : 'subscribe'))
      // If the check itself fails, do not lock a member out.
      .catch(() => live && setState('ok'))
    return () => {
      live = false
    }
  }, [session])
  if (!session) return <Navigate to="/login" replace />
  if (state === 'checking') {
    return (
      <main className="page auth-page">
        <h1>Loading...</h1>
      </main>
    )
  }
  if (state === 'subscribe') return <Navigate to="/subscribe" replace />
  return <>{children}</>
}

function GuestGuard({
  session,
  children,
}: {
  session: Session | null
  children: React.ReactNode
}) {
  if (session) {
    return <Navigate to="/dashboard" replace />
  }
  return <>{children}</>
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    if (!supabase) {
      setIsLoading(false)
      return
    }

    let isMounted = true

    supabase.auth.getSession().then(({ data }) => {
      if (isMounted) {
        setSession(data.session)
        setIsLoading(false)
      }
    })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
    })

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [])

  if (isLoading) {
    return (
      <main className="page auth-page">
        <h1>Loading...</h1>
      </main>
    )
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/"
          element={
            <GuestGuard session={session}>
              <WelcomePage />
            </GuestGuard>
          }
        />
        {/* Public explanation page, open whether or not the visitor is signed in. */}
        <Route path="/welcome" element={<WelcomePage />} />
        <Route
          path="/login"
          element={
            <GuestGuard session={session}>
              <LoginPage />
            </GuestGuard>
          }
        />
        <Route
          path="/signup"
          element={
            <GuestGuard session={session}>
              <SignupPage />
            </GuestGuard>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <GuestGuard session={session}>
              <ForgotPasswordPage />
            </GuestGuard>
          }
        />
        {/* No guard: the reset link signs the user in, and they must still see this page. */}
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route
          path="/dashboard"
          element={
            <MemberGuard session={session}>
              <DashboardPage />
            </MemberGuard>
          }
        />
        <Route
          path="/reports"
          element={
            <MemberGuard session={session}>
              <ReportsPage />
            </MemberGuard>
          }
        />
        <Route
          path="/tax"
          element={
            <MemberGuard session={session}>
              <TaxPage />
            </MemberGuard>
          }
        />
        <Route
          path="/analyzer"
          element={
            <MemberGuard session={session}>
              <AnalyzerPage />
            </MemberGuard>
          }
        />
        <Route
          path="/subscribe"
          element={
            <AuthGuard session={session}>
              <SubscribePage />
            </AuthGuard>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
