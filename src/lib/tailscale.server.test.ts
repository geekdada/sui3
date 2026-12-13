import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TailscaleCachedService } from '#/lib/tailscale-service'

type IntegrationRow = {
  client_id: string
  client_secret_ciphertext: string
  client_secret_iv: string
  tailnet_dns_name: string
  cached_services_json: string
  last_sync_at: number | null
  last_sync_attempt_at: number | null
  last_sync_error: string | null
  updated_at: number
}

class FakeD1 {
  row: IntegrationRow | null = null
  overrides = new Map<string, { service_id: string; path: string; updated_at: number }>()

  prepare(sql: string) {
    let values: unknown[] = []
    return {
      bind: (...bound: unknown[]) => {
        values = bound
        return this.statement(sql, () => values)
      },
      first: async () => this.copyRow(),
      all: async () => this.allRows(sql),
      run: async () => this.statement(sql, () => values).run(),
    }
  }

  private allRows(sql: string) {
    if (sql.includes('FROM tailscale_service_overrides')) {
      return {
        results: [...this.overrides.values()].map((entry) => ({
          service_id: entry.service_id,
          path: entry.path,
        })),
      }
    }
    return { results: [] }
  }

  private statement(sql: string, values: () => unknown[]) {
    return {
      first: async () => this.copyRow(),
      all: async () => this.allRows(sql),
      run: async () => {
        const bound = values()
        if (sql.includes('INSERT INTO tailscale_integration')) {
          this.row = {
            client_id: String(bound[1]),
            client_secret_ciphertext: String(bound[2]),
            client_secret_iv: String(bound[3]),
            tailnet_dns_name: String(bound[4]),
            cached_services_json: String(bound[5]),
            last_sync_at: Number(bound[6]),
            last_sync_attempt_at: Number(bound[7]),
            last_sync_error: null,
            updated_at: Number(bound[8]),
          }
        } else if (sql.includes('SET tailnet_dns_name = ?')) {
          if (!this.row) throw new Error('Missing integration row')
          this.row.tailnet_dns_name = String(bound[0])
          this.row.cached_services_json = String(bound[1])
          this.row.last_sync_at = Number(bound[2])
          this.row.last_sync_attempt_at = Number(bound[3])
          this.row.last_sync_error = null
        } else if (sql.includes('SET last_sync_attempt_at = ?')) {
          if (!this.row) throw new Error('Missing integration row')
          this.row.last_sync_attempt_at = Number(bound[0])
          this.row.last_sync_error = String(bound[1])
        } else if (sql.includes('DELETE FROM tailscale_integration')) {
          this.row = null
        } else if (sql.includes('INSERT INTO tailscale_service_overrides')) {
          const serviceId = String(bound[0])
          this.overrides.set(serviceId, {
            service_id: serviceId,
            path: String(bound[1]),
            updated_at: Number(bound[2]),
          })
        } else if (
          sql.includes('DELETE FROM tailscale_service_overrides WHERE service_id = ?')
        ) {
          this.overrides.delete(String(bound[0]))
        } else if (sql.includes('DELETE FROM tailscale_service_overrides')) {
          this.overrides.clear()
        }
        return { success: true }
      },
    }
  }

  private copyRow() {
    return this.row ? structuredClone(this.row) : null
  }
}

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  nowSeconds: vi.fn(),
  fetchTailscaleServicesSnapshot: vi.fn(),
}))

vi.mock('#/lib/env', () => ({
  getDb: mocks.getDb,
  getCredentialEncryptionKey: () =>
    btoa(String.fromCharCode(...new Uint8Array(32).fill(9))),
}))

vi.mock('#/lib/crypto', () => ({
  nowSeconds: mocks.nowSeconds,
}))

vi.mock('#/lib/icons', () => ({
  getAppIconSvg: () => '<svg />',
  domainFromUrl: (url: string) => new URL(url).hostname,
}))

vi.mock('#/lib/tailscale-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/lib/tailscale-service')>()),
  fetchTailscaleServicesSnapshot: mocks.fetchTailscaleServicesSnapshot,
}))

import {
  deleteTailscaleSettings,
  getTailscaleSettings,
  getTailscaleStartpageCategory,
  refreshTailscaleServices,
  saveTailscaleSettings,
  updateTailscaleServicePath,
} from '#/lib/tailscale.server'

const webService: TailscaleCachedService = {
  id: 'tailscale:svc:web',
  name: 'web',
  url: 'https://web.tail1234.ts.net/',
}

const grafanaService: TailscaleCachedService = {
  id: 'tailscale:vrf123',
  name: 'Grafana',
  url: 'https://grafana.tail1234.ts.net/',
}

function syncResult(
  tailnetDnsName = 'tail1234.ts.net',
  services: TailscaleCachedService[] = [webService],
  legacyIdAliases?: Record<string, string>,
) {
  return { tailnetDnsName, services, legacyIdAliases }
}

describe('Tailscale integration persistence and cache', () => {
  let db: FakeD1

  beforeEach(() => {
    vi.clearAllMocks()
    db = new FakeD1()
    mocks.getDb.mockReturnValue(db)
    mocks.nowSeconds.mockReturnValue(1_000)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stores encrypted credentials while returning a secret-free summary', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValue(syncResult())

    const summary = await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'plaintext-client-secret',
    })

    expect(summary).toEqual({
      configured: true,
      clientId: 'client-id',
      tailnetDnsName: 'tail1234.ts.net',
      serviceCount: 1,
      services: [
        {
          id: 'tailscale:svc:web',
          name: 'web',
          baseUrl: 'https://web.tail1234.ts.net/',
          url: 'https://web.tail1234.ts.net/',
          path: '',
        },
      ],
      lastSyncAt: 1_000,
      lastSyncAttemptAt: 1_000,
      lastSyncError: null,
    })
    expect(JSON.stringify(summary)).not.toContain('plaintext-client-secret')
    expect(JSON.stringify(summary)).not.toContain('ciphertext')
    expect(db.row?.client_secret_ciphertext).not.toContain(
      'plaintext-client-secret',
    )
    expect(db.row?.client_secret_iv).not.toContain('plaintext-client-secret')
  })

  it('replaces settings only after a successful fetch', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(syncResult())
    await saveTailscaleSettings({
      clientId: 'original-client',
      clientSecret: 'original-secret',
    })
    const originalRow = structuredClone(db.row)

    mocks.fetchTailscaleServicesSnapshot.mockRejectedValueOnce(
      new Error('Tailscale OAuth request failed (401)'),
    )
    await expect(
      saveTailscaleSettings({
        clientId: 'replacement-client',
        clientSecret: 'replacement-secret',
      }),
    ).rejects.toThrow('Tailscale OAuth request failed (401)')
    expect(db.row).toEqual(originalRow)

    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(
      syncResult('new-tailnet.ts.net', []),
    )
    mocks.nowSeconds.mockReturnValue(1_100)
    const replacement = await saveTailscaleSettings({
      clientId: 'replacement-client',
      clientSecret: 'replacement-secret',
    })
    expect(replacement.clientId).toBe('replacement-client')
    expect(replacement.serviceCount).toBe(0)
    expect(db.row?.tailnet_dns_name).toBe('new-tailnet.ts.net')
  })

  it('updates the discovered DNS name and service URLs on refresh', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(syncResult())
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })

    const renamedService = {
      ...webService,
      url: 'https://web.renamed-tailnet.ts.net/',
    }
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(
      syncResult('renamed-tailnet.ts.net', [renamedService]),
    )
    mocks.nowSeconds.mockReturnValue(1_100)

    const summary = await refreshTailscaleServices()

    expect(mocks.fetchTailscaleServicesSnapshot).toHaveBeenLastCalledWith({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      tailnetDnsNameFallback: 'tail1234.ts.net',
    })
    expect(summary.tailnetDnsName).toBe('renamed-tailnet.ts.net')
    expect(db.row?.tailnet_dns_name).toBe('renamed-tailnet.ts.net')
    expect(JSON.parse(db.row?.cached_services_json ?? '[]')).toEqual([
      renamedService,
    ])
  })

  it('uses fresh cache and retains stale or empty last-good results on failure', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(syncResult())
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })
    mocks.fetchTailscaleServicesSnapshot.mockClear()

    mocks.nowSeconds.mockReturnValue(87_399)
    const fresh = await getTailscaleStartpageCategory()
    expect(mocks.fetchTailscaleServicesSnapshot).not.toHaveBeenCalled()
    expect(fresh?.apps.map((app) => app.name)).toEqual(['web'])

    mocks.nowSeconds.mockReturnValue(87_400)
    mocks.fetchTailscaleServicesSnapshot.mockRejectedValueOnce(
      new Error('raw upstream detail that must not persist'),
    )
    const stale = await getTailscaleStartpageCategory()
    expect(stale?.apps.map((app) => app.name)).toEqual(['web'])
    expect(stale?.emptyMessage).toBeUndefined()
    expect(db.row?.last_sync_error).toBe('Tailscale sync failed')
    const loggedError = consoleError.mock.calls.flat().join(' ')
    expect(loggedError).toContain(
      '[tailscale] Service refresh failed: Tailscale sync failed',
    )
    expect(loggedError).not.toContain('raw upstream detail')

    if (!db.row) throw new Error('Missing integration row')
    db.row.cached_services_json = '[]'
    db.row.last_sync_at = 2_000
    db.row.last_sync_attempt_at = 2_000
    db.row.last_sync_error = null
    mocks.nowSeconds.mockReturnValue(88_400)
    mocks.fetchTailscaleServicesSnapshot.mockRejectedValueOnce(
      new Error('Tailscale API request failed (503)'),
    )
    const emptyLastGood = await getTailscaleStartpageCategory()
    expect(emptyLastGood?.emptyMessage).toBe(
      'No Tailscale services listen on port 80 or 443.',
    )
  })

  it('deletes both the credential and cached services on disconnect', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValue(syncResult())
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })

    await deleteTailscaleSettings()

    expect(db.row).toBeNull()
    expect(db.overrides.size).toBe(0)
    await expect(getTailscaleSettings()).resolves.toEqual({
      configured: false,
      clientId: '',
      tailnetDnsName: '',
      serviceCount: 0,
      services: [],
      lastSyncAt: null,
      lastSyncAttemptAt: null,
      lastSyncError: null,
    })
  })

  it('stores only enriched paths, applies them on startpage, and deletes rows when cleared', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(
      syncResult('tail1234.ts.net', [webService, grafanaService]),
    )
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })
    expect(db.overrides.size).toBe(0)

    const updated = await updateTailscaleServicePath({
      serviceId: grafanaService.id,
      path: 'dashboards/main',
    })
    expect(db.overrides.size).toBe(1)
    expect(db.overrides.get(grafanaService.id)?.path).toBe('/dashboards/main')
    expect(updated.services).toEqual([
      {
        id: webService.id,
        name: 'web',
        baseUrl: 'https://web.tail1234.ts.net/',
        url: 'https://web.tail1234.ts.net/',
        path: '',
      },
      {
        id: grafanaService.id,
        name: 'Grafana',
        baseUrl: 'https://grafana.tail1234.ts.net/',
        url: 'https://grafana.tail1234.ts.net/dashboards/main',
        path: '/dashboards/main',
      },
    ])

    const startpage = await getTailscaleStartpageCategory()
    expect(startpage?.apps.map((app) => app.url)).toEqual([
      'https://web.tail1234.ts.net/',
      'https://grafana.tail1234.ts.net/dashboards/main',
    ])

    const cleared = await updateTailscaleServicePath({
      serviceId: grafanaService.id,
      path: '/',
    })
    expect(db.overrides.size).toBe(0)
    expect(cleared.services[1]?.url).toBe('https://grafana.tail1234.ts.net/')
    expect(cleared.services[1]?.path).toBe('')
  })

  it('rejects path edits for unknown services or invalid paths', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(syncResult())
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })

    await expect(
      updateTailscaleServicePath({
        serviceId: 'tailscale:missing',
        path: '/admin',
      }),
    ).rejects.toThrow('Tailscale service not found')

    await expect(
      updateTailscaleServicePath({
        serviceId: webService.id,
        path: 'https://evil.example/admin',
      }),
    ).rejects.toThrow('relative path')
    expect(db.overrides.size).toBe(0)
  })

  it('prunes overrides for deleted services and migrates legacy service IDs on sync', async () => {
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(
      syncResult('tail1234.ts.net', [webService, grafanaService]),
    )
    await saveTailscaleSettings({
      clientId: 'client-id',
      clientSecret: 'client-secret',
    })

    await updateTailscaleServicePath({
      serviceId: webService.id,
      path: '/console',
    })
    await updateTailscaleServicePath({
      serviceId: grafanaService.id,
      path: '/dashboards',
    })
    expect(db.overrides.size).toBe(2)

    const migratedWebService: TailscaleCachedService = {
      id: 'tailscale:vrfWeb',
      name: 'Web Renamed',
      url: 'https://web.tail1234.ts.net/',
    }
    mocks.fetchTailscaleServicesSnapshot.mockResolvedValueOnce(
      syncResult('tail1234.ts.net', [migratedWebService], {
        [webService.id]: migratedWebService.id,
      }),
    )

    const summary = await refreshTailscaleServices()

    expect([...db.overrides.keys()]).toEqual([migratedWebService.id])
    expect(db.overrides.get(migratedWebService.id)?.path).toBe('/console')
    expect(summary.services).toEqual([
      {
        id: migratedWebService.id,
        name: 'Web Renamed',
        baseUrl: 'https://web.tail1234.ts.net/',
        url: 'https://web.tail1234.ts.net/console',
        path: '/console',
      },
    ])

    await deleteTailscaleSettings()
    expect(db.overrides.size).toBe(0)
  })
})
