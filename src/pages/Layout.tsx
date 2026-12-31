import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { ShopStockIcon } from '../components/icons'

const NAV_ITEMS = [
  { to: '/items', label: 'Items & Suppliers' },
  { to: '/invoices', label: 'Invoices' },
  { to: '/daily', label: 'Daily Stock' },
  { to: '/reports', label: 'Reports' },
]

export default function Layout() {
  const { profile, signOut } = useAuth()
  const navigate = useNavigate()

  async function handleSignOut() {
    await signOut()
    navigate('/auth')
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-slate-900 text-white sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center gap-6">
          <div className="flex items-center gap-2 font-semibold">
            <ShopStockIcon className="w-6 h-6 text-emerald-400" />
            <span>StockRoom</span>
          </div>
          <nav className="flex-1 flex gap-1 overflow-x-auto">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `px-3 py-1.5 rounded-lg text-sm whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          {profile && (
            <div className="flex items-center gap-3">
              <div className="text-right hidden sm:block">
                <div className="text-sm font-medium">{profile.full_name || profile.email}</div>
                <div className={`text-xs ${profile.role === 'owner' ? 'text-amber-400' : 'text-slate-400'}`}>
                  {profile.role === 'owner' ? 'Owner' : 'Staff'}
                </div>
              </div>
              <button
                onClick={handleSignOut}
                className="text-sm text-slate-300 hover:text-white px-3 py-1.5 rounded-lg hover:bg-slate-800 transition-colors"
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-4 py-8">
        <Outlet />
      </main>
    </div>
  )
}
