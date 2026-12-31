import { createContext, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { supabase } from './supabase'
import type { Profile } from './types'

interface AuthState {
  profile: Profile | null
  loading: boolean
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState>({
  profile: null,
  loading: true,
  refreshProfile: async () => {},
  signOut: async () => {},
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  async function loadProfile(userId: string) {
    const { data } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle()
    if (data) {
      setProfile(data as Profile)
    } else {
      // Trigger may have missed (e.g. user created before migration);
      // create the profile now. First user ever becomes owner.
      const { data: anyProfile } = await supabase
        .from('profiles')
        .select('id')
        .limit(1)
        .maybeSingle()
      const role = anyProfile ? 'staff' : 'owner'
      const { data: created } = await supabase
        .from('profiles')
        .insert({ id: userId, role })
        .select()
        .maybeSingle()
      setProfile((created as Profile) ?? null)
    }
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) loadProfile(data.session.user.id)
      else setLoading(false)
    })
    supabase.auth.onAuthStateChange((_event, session) => {
      ;(async () => {
        if (session?.user) await loadProfile(session.user.id)
        else setProfile(null)
        setLoading(false)
      })()
    })
  }, [])

  async function refreshProfile() {
    const { data } = await supabase.auth.getUser()
    if (data.user) await loadProfile(data.user.id)
  }

  async function signOut() {
    await supabase.auth.signOut()
    setProfile(null)
  }

  return (
    <AuthContext.Provider value={{ profile, loading, refreshProfile, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}
