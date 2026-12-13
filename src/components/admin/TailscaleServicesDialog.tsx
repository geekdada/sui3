import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import type { TailscaleServiceItem } from '#/lib/tailscale-service'
import TailscaleServiceRow from './TailscaleServiceRow'

export default function TailscaleServicesDialog({
  open,
  onOpenChange,
  services,
  disabled,
  onSavePath,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  services: TailscaleServiceItem[]
  disabled: boolean
  onSavePath: (serviceId: string, path: string) => Promise<string | null>
}) {
  const [query, setQuery] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      setFeedback(null)
    }
  }, [open])

  const trimmedQuery = query.trim().toLowerCase()
  const filtered = trimmedQuery
    ? services.filter(
        (service) =>
          service.name.toLowerCase().includes(trimmedQuery) ||
          service.url.toLowerCase().includes(trimmedQuery),
      )
    : services

  const customizedCount = services.filter((service) => service.path !== '').length

  async function handleSavePath(
    serviceId: string,
    path: string,
  ): Promise<string | null> {
    setFeedback(null)
    const error = await onSavePath(serviceId, path)
    if (!error) {
      setFeedback(path ? 'Service path saved.' : 'Service path cleared.')
    }
    return error
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
        <DialogHeader className="pr-8">
          <DialogTitle>Tailscale service paths</DialogTitle>
          <DialogDescription>
            Set an optional path appended to each service URL. Leave blank to
            use the root URL.
          </DialogDescription>
        </DialogHeader>

        {services.length > 0 ? (
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter services..."
            aria-label="Filter Tailscale services"
            className="h-9 shrink-0"
          />
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {services.length === 0 ? (
            <p className="m-0 py-6 text-center text-sm text-muted-foreground">
              No Tailscale services listen on port 80 or 443.
            </p>
          ) : filtered.length === 0 ? (
            <p className="m-0 py-6 text-center text-sm text-muted-foreground">
              No matching services.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {filtered.map((service) => (
                <TailscaleServiceRow
                  key={service.id}
                  service={service}
                  disabled={disabled}
                  onSavePath={handleSavePath}
                />
              ))}
            </ul>
          )}
        </div>

        <DialogFooter
          showCloseButton
          className="items-center sm:justify-between"
        >
          <span className="text-xs text-muted-foreground">
            {feedback ??
              `${customizedCount} of ${services.length} customized`}
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
