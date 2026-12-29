import { Menu } from 'lucide-react'
import * as React from 'react'

import { AppVersion } from '@/components/app-version'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { messages } from '@/i18n/messages'

import { Navigation } from './sidebar'

/** The complete menu, on screens too narrow for the sidebar. */
export function MobileMenu() {
  const [open, setOpen] = React.useState(false)
  return <>
    <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setOpen(true)}
      aria-haspopup="dialog" aria-label={messages.nav.openMenu} title={messages.nav.openMenu}>
      <Menu className="h-5 w-5" aria-hidden="true" />
    </Button>
    {open && <Dialog title={messages.nav.menu} onClose={() => setOpen(false)}
      className="m-0 h-dvh w-72 max-w-[85vw] border-y-0 border-l-0">
      <Navigation onNavigate={() => setOpen(false)} />
      <AppVersion className="p-3 text-xs text-muted-foreground" />
    </Dialog>}
  </>
}
