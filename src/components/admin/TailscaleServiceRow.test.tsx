// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TailscaleServiceRow from './TailscaleServiceRow'

const service = {
  id: 'tailscale:vrf123',
  name: 'Grafana',
  baseUrl: 'https://grafana.tail1234.ts.net/',
  url: 'https://grafana.tail1234.ts.net/dashboards',
  path: '/dashboards',
}

describe('TailscaleServiceRow', () => {
  afterEach(cleanup)

  it('edits and saves a normalized service path', async () => {
    const onSavePath = vi.fn().mockResolvedValue(null)
    render(
      <ul>
        <TailscaleServiceRow
          service={service}
          disabled={false}
          onSavePath={onSavePath}
        />
      </ul>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit path for Grafana' }))
    const input = screen.getByRole('textbox', { name: 'Path for Grafana' })
    fireEvent.change(input, { target: { value: 'explore?orgId=1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save path for Grafana' }))

    await waitFor(() => {
      expect(onSavePath).toHaveBeenCalledWith(
        'tailscale:vrf123',
        '/explore?orgId=1',
      )
    })
  })

  it('shows a validation error for non-relative paths without calling save', () => {
    const onSavePath = vi.fn().mockResolvedValue(null)
    render(
      <ul>
        <TailscaleServiceRow
          service={service}
          disabled={false}
          onSavePath={onSavePath}
        />
      </ul>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit path for Grafana' }))
    const input = screen.getByRole('textbox', { name: 'Path for Grafana' })
    fireEvent.change(input, { target: { value: 'https://evil.example/x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save path for Grafana' }))

    expect(screen.getByRole('alert').textContent).toContain('relative path')
    expect(onSavePath).not.toHaveBeenCalled()
  })

  it('cancels editing on Escape', () => {
    const onSavePath = vi.fn().mockResolvedValue(null)
    render(
      <ul>
        <TailscaleServiceRow
          service={service}
          disabled={false}
          onSavePath={onSavePath}
        />
      </ul>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit path for Grafana' }))
    const input = screen.getByRole('textbox', { name: 'Path for Grafana' })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(
      screen.queryByRole('textbox', { name: 'Path for Grafana' }),
    ).toBeNull()
  })
})
