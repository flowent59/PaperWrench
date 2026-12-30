import { LogOut, Moon, Sun } from 'lucide-react'

import { useAuth } from '@/auth-context'
import { useTheme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'

import { MobileMenu } from './mobile-menu'

/** Account, language and connection live in the settings: they change once. */
export function Header() {
  const { theme, toggleTheme } = useTheme()
  const { session, logout } = useAuth()
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-4">
      <MobileMenu />
      <span className="ml-auto truncate text-sm text-muted-foreground">{session.display_name}</span>
      <Button variant="ghost" size="icon" onClick={toggleTheme}
        aria-label={messages.theme.toggle} title={messages.theme.toggle}>
        {theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden="true" />
          : <Moon className="h-4 w-4" aria-hidden="true" />}
      </Button>
      <Button variant="ghost" size="icon" onClick={() => void logout()}
        aria-label={messages.auth.signOut} title={messages.auth.signOut}>
        <LogOut className="h-4 w-4" aria-hidden="true" />
      </Button>
    </header>
  )
}
