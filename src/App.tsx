import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth'
import type { ReactNode } from 'react'

const Auth = lazy(() => import('./pages/Auth'))
const Layout = lazy(() => import('./pages/Layout'))
const ItemsSuppliers = lazy(() => import('./pages/ItemsSuppliers'))
const Invoices = lazy(() => import('./pages/Invoices'))
const DailyStock = lazy(() => import('./pages/DailyStock'))
const Reports = lazy(() => import('./pages/Reports'))

function Loading() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50">
      <div className="w-8 h-8 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin" />
    </div>
  )
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { profile, loading } = useAuth()
  if (loading) return <Loading />
  if (!profile) return <Navigate to="/auth" replace />
  return <>{children}</>
}

function AppRoutes() {
  const { profile, loading } = useAuth()

  // Trigger the automatic daily backup once per signed-in session.
  // The edge function skips itself if today's backup already ran.
  useEffect(() => {
    if (!profile) return
    fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/daily-backup`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json',
      },
    }).catch(() => {})
  }, [profile])

  if (loading) return <Loading />
  return (
    <Routes>
      <Route path="/auth" element={profile ? <Navigate to="/items" replace /> : <Auth />} />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route path="/items" element={<ItemsSuppliers />} />
        <Route path="/invoices" element={<Invoices />} />
        <Route path="/daily" element={<DailyStock />} />
        <Route path="/reports" element={<Reports />} />
        <Route path="*" element={<Navigate to="/items" replace />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<Loading />}>
          <AppRoutes />
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
  )
}
