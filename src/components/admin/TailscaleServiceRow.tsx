import { useEffect, useState } from 'react'
import FeatherIcon from '#/components/FeatherIcon'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Spinner } from '#/components/ui/spinner'
import {
  normalizeTailscaleServicePath,
  type TailscaleServiceItem,
} from '#/lib/tailscale-service'

const iconBtnClass =
  'inline-flex shrink-0 items-center justify-center border bg-card p-1.5 text-foreground transition-shadow hover:shadow-brut-stroke-sm'

function originFromBaseUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin
  } catch {
    return baseUrl.replace(/\/$/, '')
  }
}

export default function TailscaleServiceRow({
  service,
  disabled,
  onSavePath,
}: {
  service: TailscaleServiceItem
  disabled: boolean
  onSavePath: (serviceId: string, path: string) => Promise<string | null>
}) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [draftPath, setDraftPath] = useState(service.path)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!editing) {
      setDraftPath(service.path)
      setError(null)
    }
  }, [service.path, editing])

  const origin = originFromBaseUrl(service.baseUrl)

  function cancel() {
    setDraftPath(service.path)
    setError(null)
    setEditing(false)
  }

  async function submit() {
    let normalized: string
    try {
      normalized = normalizeTailscaleServicePath(draftPath)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid path')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const serverError = await onSavePath(service.id, normalized)
      if (serverError) {
        setError(serverError)
      } else {
        setEditing(false)
      }
    } finally {
      setSaving(false)
    }
  }

  const busy = disabled || saving

  return (
    <li className="border bg-card px-2.5 py-2">
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void submit()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              cancel()
            }
          }}
          className="flex flex-col gap-2"
        >
          <div className="flex items-center gap-2">
            <FeatherIcon
              name="Server"
              size={15}
              className="shrink-0 text-muted-foreground"
            />
            <span className="truncate text-sm font-medium">{service.name}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="hidden shrink-0 font-mono text-xs text-muted-foreground sm:inline">
                {origin}
              </span>
              <Input
                value={draftPath}
                onChange={(event) => {
                  setDraftPath(event.target.value)
                  if (error) setError(null)
                }}
                disabled={busy}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder="/path (leave blank for root)"
                aria-label={`Path for ${service.name}`}
                aria-invalid={error !== null}
                className="h-8 font-mono text-base sm:text-sm"
              />
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="submit"
                variant="outline"
                disabled={busy}
                className={iconBtnClass}
                aria-label={`Save path for ${service.name}`}
              >
                {saving ? <Spinner /> : <FeatherIcon name="Check" size={16} />}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={cancel}
                className={iconBtnClass}
                aria-label="Cancel edit"
              >
                <FeatherIcon name="X" size={16} />
              </Button>
            </div>
          </div>

          <p className="m-0 font-mono text-xs text-muted-foreground sm:hidden">
            {origin}
          </p>

          {error ? (
            <p role="alert" className="m-0 text-xs font-medium text-destructive">
              {error}
            </p>
          ) : null}
        </form>
      ) : (
        <div className="flex items-center gap-2">
          <FeatherIcon
            name="Server"
            size={15}
            className="shrink-0 text-muted-foreground"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing(true)}
            className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 sm:flex-row sm:items-center sm:gap-2"
            title="Edit path"
          >
            <span className="truncate text-sm font-medium text-foreground">
              {service.name}
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              {origin}
              <span
                className={
                  service.path ? 'font-medium text-foreground' : undefined
                }
              >
                {service.path || '/'}
              </span>
            </span>
          </button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setEditing(true)}
            className={iconBtnClass}
            aria-label={`Edit path for ${service.name}`}
          >
            <FeatherIcon name="Edit2" size={14} />
          </Button>
        </div>
      )}
    </li>
  )
}
