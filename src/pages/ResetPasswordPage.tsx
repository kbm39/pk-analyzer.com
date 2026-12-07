import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'

// The page a password-reset email links to. Supabase signs the user in from
// the link, then this page lets them choose a new password.
export default function ResetPasswordPage() {
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  const [linkProblem, setLinkProblem] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (!supabase) {
      setLinkProblem('The app is not connected to its database.')
      return
    }

    // Supabase reports a bad or expired link in the address, e.g. #error_description=...
    const params = new URLSearchParams(window.location.hash.replace(/^#/, '') || window.location.search)
    const linkError = params.get('error_description')
    if (linkError) {
      setLinkProblem(linkError.replace(/\+/g, ' '))
      return
    }

    let cancelled = false
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (!cancelled && session && (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
        setReady(true)
      }
    })
    supabase.auth.getSession().then(({ data: current }) => {
      if (!cancelled && current.session) setReady(true)
    })
    // If no session shows up, the link was already used or has expired.
    const timer = window.setTimeout(() => {
      supabase!.auth.getSession().then(({ data: current }) => {
        if (!cancelled && !current.session) {
          setLinkProblem('This reset link has expired or was already used.')
        }
      })
    }, 4000)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      data.subscription.unsubscribe()
    }
  }, [])

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    if (password.length < 8) {
      setError('Use at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    if (!supabase) return

    setIsSubmitting(true)
    const { error: updateError } = await supabase.auth.updateUser({ password })
    setIsSubmitting(false)
    if (updateError) {
      setError(updateError.message)
      return
    }
    setMessage('Your password has been changed. Taking you to your dashboard…')
    window.setTimeout(() => navigate('/dashboard', { replace: true }), 1500)
  }

  return (
    <main className="page auth-page">
      <h1>Choose a new password</h1>

      {linkProblem ? (
        <>
          <p className="status error">{linkProblem}</p>
          <div className="auth-links">
            <Link to="/forgot-password">Send a new reset link</Link>
          </div>
        </>
      ) : !ready ? (
        <p className="muted">Checking your reset link…</p>
      ) : (
        <form className="auth-form" onSubmit={handleSubmit}>
          <label>
            New password
            <input
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <label>
            Confirm new password
            <input
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              required
            />
          </label>
          <button type="submit" disabled={isSubmitting || Boolean(message)}>
            {isSubmitting ? 'Saving…' : 'Save New Password'}
          </button>
        </form>
      )}

      {error ? <p className="status error">{error}</p> : null}
      {message ? <p className="status success">{message}</p> : null}
    </main>
  )
}
