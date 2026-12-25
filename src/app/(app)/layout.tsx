import AppChrome from '@/components/layout/AppChrome'
import SessionMonitor from '@/components/SessionMonitor'
import LearnAsk from '@/components/shift/LearnAsk'

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppChrome>
      {/* Shift watches signed-in sessions: crashes, failed requests, dead taps and freezes become fix reports. */}
      <SessionMonitor />
      {/* Shift asks once whether it may learn from this person's work (migration 014). */}
      <LearnAsk />
      {children}
    </AppChrome>
  )
}
