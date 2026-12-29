import { Component, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'

/** Keeps the menu usable when a screen cannot be loaded or shown. */
export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <div role="alert" className="mx-auto max-w-md space-y-4 py-24 text-center">
      <p>{messages.app.pageFailed}</p>
      <Button variant="outline" onClick={() => window.location.reload()}>{messages.app.reload}</Button>
    </div>
  }
}
