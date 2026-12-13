// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TailscaleServicesDialog from './TailscaleServicesDialog'

const services = [
  {
    id: 'tailscale:vrf1',
    name: 'Grafana',
    baseUrl: 'https://grafana.tail1234.ts.net/',
    url: 'https://grafana.tail1234.ts.net/dashboards',
    path: '/dashboards',
  },
  {
    id: 'tailscale:vrf2',
    name: 'Prometheus',
    baseUrl: 'https://prom.tail1234.ts.net/',
    url: 'https://prom.tail1234.ts.net/',
    path: '',
  },
]

describe('TailscaleServicesDialog', () => {
  afterEach(cleanup)

  it('filters services and shows feedback after saving a path', async () => {
    const onSavePath = vi.fn().mockResolvedValue(null)
    render(
      <TailscaleServicesDialog
        open
        onOpenChange={vi.fn()}
        services={services}
        disabled={false}
        onSavePath={onSavePath}
      />,
    )

    expect(screen.getByText('1 of 2 customized')).toBeTruthy()

    const filter = screen.getByRole('searchbox', {
      name: 'Filter Tailscale services',
    })
    fireEvent.change(filter, { target: { value: 'prom' } })
    expect(screen.queryByText('Grafana')).toBeNull()
    expect(screen.getByText('Prometheus')).toBeTruthy()

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit path for Prometheus' }),
    )
    const input = screen.getByRole('textbox', { name: 'Path for Prometheus' })
    fireEvent.change(input, { target: { value: '/alerts' } })
    fireEvent.click(
      screen.getByRole('button', { name: 'Save path for Prometheus' }),
    )

    await waitFor(() => {
      expect(onSavePath).toHaveBeenCalledWith('tailscale:vrf2', '/alerts')
      expect(screen.getByText('Service path saved.')).toBeTruthy()
    })
  })

  it('cancels row edit on Escape without closing the dialog', () => {
    const onOpenChange = vi.fn()
    render(
      <TailscaleServicesDialog
        open
        onOpenChange={onOpenChange}
        services={services}
        disabled={false}
        onSavePath={vi.fn().mockResolvedValue(null)}
      />,
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit path for Grafana' }),
    )
    const input = screen.getByRole('textbox', { name: 'Path for Grafana' })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(
      screen.queryByRole('textbox', { name: 'Path for Grafana' }),
    ).toBeNull()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})
