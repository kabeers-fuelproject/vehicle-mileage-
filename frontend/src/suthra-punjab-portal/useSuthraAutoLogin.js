import { useCallback, useEffect, useState } from 'react'
import {
  autoSuthraLogin,
  extractSuthraToken,
  extractSuthraUser,
} from './suthraApi'

function readSession() {
  const token = localStorage.getItem('suthra_token')
  if (!token) return null
  try {
    return { token, user: JSON.parse(localStorage.getItem('suthra_user') || 'null') }
  } catch {
    return { token, user: null }
  }
}

function clearSession() {
  localStorage.removeItem('suthra_token')
  localStorage.removeItem('suthra_user')
}

function isTransient(err) {
  // Network failures and gateway/timeout/rate-limit responses are worth retrying.
  return (
    !err?.status ||
    err.status === 429 ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504
  )
}

export function useSuthraAutoLogin() {
  const [session, setSession] = useState(readSession)
  const [autoError, setAutoError] = useState('')
  const [autoSigning, setAutoSigning] = useState(() => !readSession())
  const [attempt, setAttempt] = useState(0)

  const retry = useCallback(() => {
    setAutoError('')
    setAutoSigning(true)
    setAttempt((value) => value + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    let timer = null
    let tries = 0
    const maxTries = 3

    if (readSession()) {
      setAutoSigning(false)
      return
    }

    const tryLogin = async () => {
      if (cancelled) return
      setAutoSigning(true)
      try {
        const data = await autoSuthraLogin()
        const token = extractSuthraToken(data)
        if (!token) {
          throw new Error('The portal did not return a session token.')
        }
        const user = extractSuthraUser(data)
        localStorage.setItem('suthra_token', token)
        localStorage.setItem('suthra_user', JSON.stringify(user))
        if (!cancelled) {
          setSession({ token, user })
          setAutoError('')
        }
      } catch (err) {
        if (cancelled) return
        tries += 1
        if (isTransient(err) && tries < maxTries) {
          timer = setTimeout(tryLogin, 2000)
        } else {
          clearSession()
          setSession(null)
          setAutoError(err.message || 'Automatic Suthra sign-in failed.')
        }
      } finally {
        if (!cancelled) setAutoSigning(false)
      }
    }

    tryLogin()

    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [attempt])

  return { session, setSession, autoError, autoSigning, retry }
}

export { clearSession, readSession }
