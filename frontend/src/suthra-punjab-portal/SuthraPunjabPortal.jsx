import { useCallback, useState } from 'react'
import Spinner from '../components/Spinner'
import LoaderRickshawBeatReport from './LoaderRickshawBeatReport'
import { clearSession, useSuthraAutoLogin } from './useSuthraAutoLogin'

export default function SuthraPunjabPortal() {
  const { session, setSession, autoError, autoSigning, retry } =
    useSuthraAutoLogin()
  const [notice, setNotice] = useState('')

  const handleRefreshSession = useCallback(() => {
    clearSession()
    setSession(null)
    setNotice('Refreshing Suthra session…')
    retry()
  }, [retry, setSession])

  if (autoSigning && !session) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner size="md" />
          <p className="text-sm text-neutral-500">
            Automatically signing in to Suthra Punjab Portal…
          </p>
        </div>
      </div>
    )
  }

  if (!session) {
    const message = autoError || notice
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-4">
        <div className="w-full max-w-md overflow-hidden rounded-2xl border border-amber-200 bg-amber-50 text-center">
          <div className="px-6 py-6">
            <p className="text-sm font-semibold text-amber-900">
              Could not sign in to Suthra Punjab Portal automatically.
            </p>
            {message && (
              <p className="mt-2 text-xs leading-relaxed text-amber-800">
                {message}
              </p>
            )}
            <button
              type="button"
              onClick={retry}
              className="mt-4 rounded-full bg-green-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-green-700 active:scale-95 focus:outline-none focus:ring-2 focus:ring-green-500/30"
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    )
  }

  const user = session.user ?? {}
  const displayName =
    [user.first_name, user.last_name].filter(Boolean).join(' ') || 'Suthra user'
  const office =
    user.active_office?.name || user.office_name || user.designation || ''

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-green-100 bg-green-50 px-4 py-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold tracking-widest text-green-700 uppercase">
            Suthra Punjab Portal
          </p>
          <p className="truncate text-sm font-medium text-green-900">
            Signed in as {displayName}
            {office ? <span className="text-green-700"> · {office}</span> : null}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefreshSession}
          className="rounded-full border border-green-200 bg-white px-4 py-2 text-xs font-semibold text-green-700 transition-colors hover:border-green-600 hover:bg-green-50 active:scale-95 focus:outline-none focus:ring-2 focus:ring-green-500/20"
        >
          Refresh session
        </button>
      </div>

      <LoaderRickshawBeatReport
        token={session.token}
        onAuthError={handleRefreshSession}
      />
    </div>
  )
}
