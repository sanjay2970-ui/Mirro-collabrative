// Shown only when something needs the user's attention
export default function ConnectionBanner({ offlineSecs, rejected, retryNow }) {
  const cls = 'fixed top-16 left-1/2 -translate-x-1/2 bg-amber-100 px-4 py-2 text-sm shadow'
  if (rejected)
    return <div role="alert" className={cls}>Some changes you made offline were not saved, because your access is now read-only. They exist only on this device.</div>
  if (offlineSecs == null || offlineSecs < 8) return null
  return (
    <div role="alert" className={cls}>
      Cannot reach the server ({offlineSecs}s). Your changes are saved on this device and will sync when it is back.{' '}
      <button onClick={retryNow} className="underline">Retry now</button>
    </div>
  )
}
