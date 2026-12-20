import AppChrome from '@/components/layout/AppChrome'
import SessionMonitor from '@/components/SessionMonitor'

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppChrome>
      {/* Shift watches signed-in sessions: crashes, failed requests, dead taps and freezes become fix reports. */}
      <SessionMonitor />
      {children}
    </AppChrome>
  )
}
