import { nowSeconds } from '#/lib/crypto'
import {
  decryptCredential,
  encryptCredential,
} from '#/lib/credential-crypto'
import { getCredentialEncryptionKey, getDb } from '#/lib/env'
import { domainFromUrl } from '#/lib/icons'
import { TAILNET_DNS_DISCOVERY_ERROR_CODE } from '#/lib/tailscale-errors'
import {
  applyTailscaleServicePath,
  fetchTailscaleServicesSnapshot,
  normalizeTailscaleServicePath,
  shouldRefreshTailscaleCache,
  type TailscaleCachedService,
  type TailscaleServiceItem,
  type TailscaleSettingsSummary,
} from '#/lib/tailscale-service'

const INTEGRATION_ID = 1
const CACHE_TTL_SECONDS = 24 * 60 * 60
const TAILSCALE_CATEGORY_ID = 'integration:tailscale-services'

type TailscaleIntegrationRow = {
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

type SaveTailscaleSettingsInput = {
  clientId: string
  clientSecret?: string
  tailnetDnsNameFallback?: string
}

type TailscaleServiceOverrideRow = {
  service_id: string
  path: string
}

type UpdateTailscaleServicePathInput = {
  serviceId: string
  path: string
}

async function readIntegration(): Promise<TailscaleIntegrationRow | null> {
  return getDb()
    .prepare(
      `SELECT client_id, client_secret_ciphertext, client_secret_iv,
              tailnet_dns_name, cached_services_json, last_sync_at,
              last_sync_attempt_at, last_sync_error, updated_at
       FROM tailscale_integration WHERE id = ?`,
    )
    .bind(INTEGRATION_ID)
    .first<TailscaleIntegrationRow>()
}

function readCachedServices(row: TailscaleIntegrationRow): TailscaleCachedService[] {
  try {
    const parsed: unknown = JSON.parse(row.cached_services_json)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (service): service is TailscaleCachedService =>
        typeof service === 'object' &&
        service !== null &&
        typeof service.id === 'string' &&
        typeof service.name === 'string' &&
        typeof service.url === 'string',
    )
  } catch {
    return []
  }
}

async function readServiceOverrides(): Promise<Map<string, string>> {
  const { results } = await getDb()
    .prepare(`SELECT service_id, path FROM tailscale_service_overrides`)
    .all<TailscaleServiceOverrideRow>()
  const overrides = new Map<string, string>()
  for (const row of results ?? []) {
    if (typeof row.service_id === 'string' && typeof row.path === 'string') {
      overrides.set(row.service_id, row.path)
    }
  }
  return overrides
}

async function reconcileServiceOverrides(
  services: TailscaleCachedService[],
  legacyIdAliases?: Record<string, string>,
): Promise<void> {
  const existing = await readServiceOverrides()
  if (existing.size === 0) return

  const db = getDb()
  const activeIds = new Set(services.map((service) => service.id))
  const now = nowSeconds()

  if (legacyIdAliases) {
    for (const [legacyId, canonicalId] of Object.entries(legacyIdAliases)) {
      const legacyPath = existing.get(legacyId)
      if (!legacyPath || existing.has(canonicalId) || !activeIds.has(canonicalId)) {
        continue
      }
      await db
        .prepare(
          `INSERT INTO tailscale_service_overrides (service_id, path, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(service_id) DO UPDATE SET
             path = excluded.path,
             updated_at = excluded.updated_at`,
        )
        .bind(canonicalId, legacyPath, now)
        .run()
      existing.set(canonicalId, legacyPath)
    }
  }

  for (const serviceId of existing.keys()) {
    if (activeIds.has(serviceId)) continue
    await db
      .prepare(`DELETE FROM tailscale_service_overrides WHERE service_id = ?`)
      .bind(serviceId)
      .run()
  }
}

function enrichServices(
  services: TailscaleCachedService[],
  overrides: Map<string, string>,
): TailscaleServiceItem[] {
  return services.map((service) => {
    const rawPath = overrides.get(service.id) ?? ''
    let path = ''
    let url = service.url
    if (rawPath) {
      try {
        path = normalizeTailscaleServicePath(rawPath)
        url = applyTailscaleServicePath(service.url, path)
      } catch {
        path = ''
        url = service.url
      }
    }
    return {
      id: service.id,
      name: service.name,
      baseUrl: service.url,
      url,
      path,
    }
  })
}

function summaryFromRow(
  row: TailscaleIntegrationRow | null,
  overrides: Map<string, string>,
): TailscaleSettingsSummary {
  if (!row) {
    return {
      configured: false,
      clientId: '',
      tailnetDnsName: '',
      serviceCount: 0,
      services: [],
      lastSyncAt: null,
      lastSyncAttemptAt: null,
      lastSyncError: null,
    }
  }
  const services = enrichServices(readCachedServices(row), overrides)
  return {
    configured: true,
    clientId: row.client_id,
    tailnetDnsName: row.tailnet_dns_name,
    serviceCount: services.length,
    services,
    lastSyncAt: row.last_sync_at,
    lastSyncAttemptAt: row.last_sync_attempt_at,
    lastSyncError: row.last_sync_error,
  }
}

function safeSyncError(error: unknown): string {
  if (!(error instanceof Error)) return 'Tailscale sync failed'
  const allowedPrefixes = [
    'Tailscale ',
    'Tailnet DNS name ',
    `${TAILNET_DNS_DISCOVERY_ERROR_CODE}: `,
    'Invalid Tailscale ',
    'Unable to determine Tailscale ',
    'Unable to decrypt ',
    'CREDENTIAL_ENCRYPTION_KEY ',
  ]
  return allowedPrefixes.some((prefix) => error.message.startsWith(prefix))
    ? error.message
    : 'Tailscale sync failed'
}

function logSafeTailscaleError(operation: string, error: unknown): void {
  console.error(`[tailscale] ${operation} failed: ${safeSyncError(error)}`)
}

async function decryptedSecret(row: TailscaleIntegrationRow): Promise<string> {
  return decryptCredential(
    {
      ciphertext: row.client_secret_ciphertext,
      iv: row.client_secret_iv,
    },
    getCredentialEncryptionKey(),
  )
}

async function syncRow(
  row: TailscaleIntegrationRow,
): Promise<TailscaleCachedService[]> {
  const attemptAt = nowSeconds()
  try {
    const result = await fetchTailscaleServicesSnapshot({
      clientId: row.client_id,
      clientSecret: await decryptedSecret(row),
      tailnetDnsNameFallback: row.tailnet_dns_name,
    })
    await getDb()
      .prepare(
        `UPDATE tailscale_integration
         SET tailnet_dns_name = ?, cached_services_json = ?, last_sync_at = ?,
             last_sync_attempt_at = ?, last_sync_error = NULL
         WHERE id = ?`,
      )
      .bind(
        result.tailnetDnsName,
        JSON.stringify(result.services),
        attemptAt,
        attemptAt,
        INTEGRATION_ID,
      )
      .run()
    await reconcileServiceOverrides(result.services, result.legacyIdAliases)
    return result.services
  } catch (error) {
    const safeError = safeSyncError(error)
    logSafeTailscaleError('Service refresh', error)
    await getDb()
      .prepare(
        `UPDATE tailscale_integration
         SET last_sync_attempt_at = ?, last_sync_error = ? WHERE id = ?`,
      )
      .bind(attemptAt, safeError, INTEGRATION_ID)
      .run()
    throw new Error(safeError)
  }
}

export async function getTailscaleSettings(): Promise<TailscaleSettingsSummary> {
  const row = await readIntegration()
  if (!row) return summaryFromRow(null, new Map())
  return summaryFromRow(row, await readServiceOverrides())
}

export async function saveTailscaleSettings(
  input: SaveTailscaleSettingsInput,
): Promise<TailscaleSettingsSummary> {
  const existing = await readIntegration()
  const encryptionKey = getCredentialEncryptionKey()
  const clientId = input.clientId.trim()
  let clientSecret = input.clientSecret
  if (!clientSecret && existing) clientSecret = await decryptedSecret(existing)
  if (!clientSecret) {
    throw new Error('Enter a Tailscale OAuth client secret')
  }

  let result: Awaited<ReturnType<typeof fetchTailscaleServicesSnapshot>>
  try {
    result = await fetchTailscaleServicesSnapshot({
      clientId,
      clientSecret,
      tailnetDnsNameFallback: input.tailnetDnsNameFallback,
    })
  } catch (error) {
    logSafeTailscaleError('Credential validation', error)
    throw new Error(safeSyncError(error))
  }
  const encrypted = input.clientSecret
    ? await encryptCredential(clientSecret, encryptionKey)
    : {
        ciphertext: existing?.client_secret_ciphertext ?? '',
        iv: existing?.client_secret_iv ?? '',
      }
  const now = nowSeconds()

  await getDb()
    .prepare(
      `INSERT INTO tailscale_integration (
         id, client_id, client_secret_ciphertext, client_secret_iv,
         tailnet_dns_name, cached_services_json, last_sync_at,
         last_sync_attempt_at, last_sync_error, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
       ON CONFLICT(id) DO UPDATE SET
         client_id = excluded.client_id,
         client_secret_ciphertext = excluded.client_secret_ciphertext,
         client_secret_iv = excluded.client_secret_iv,
         tailnet_dns_name = excluded.tailnet_dns_name,
         cached_services_json = excluded.cached_services_json,
         last_sync_at = excluded.last_sync_at,
         last_sync_attempt_at = excluded.last_sync_attempt_at,
         last_sync_error = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(
      INTEGRATION_ID,
      clientId,
      encrypted.ciphertext,
      encrypted.iv,
      result.tailnetDnsName,
      JSON.stringify(result.services),
      now,
      now,
      now,
    )
    .run()
  await reconcileServiceOverrides(result.services, result.legacyIdAliases)

  return getTailscaleSettings()
}

export async function updateTailscaleServicePath(
  input: UpdateTailscaleServicePathInput,
): Promise<TailscaleSettingsSummary> {
  const row = await readIntegration()
  if (!row) throw new Error('Tailscale is not configured')
  const exists = readCachedServices(row).some(
    (service) => service.id === input.serviceId,
  )
  if (!exists) throw new Error('Tailscale service not found')

  const normalizedPath = normalizeTailscaleServicePath(input.path)
  if (normalizedPath === '') {
    await getDb()
      .prepare(`DELETE FROM tailscale_service_overrides WHERE service_id = ?`)
      .bind(input.serviceId)
      .run()
  } else {
    await getDb()
      .prepare(
        `INSERT INTO tailscale_service_overrides (service_id, path, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(service_id) DO UPDATE SET
           path = excluded.path,
           updated_at = excluded.updated_at`,
      )
      .bind(input.serviceId, normalizedPath, nowSeconds())
      .run()
  }

  return getTailscaleSettings()
}

export async function refreshTailscaleServices(): Promise<TailscaleSettingsSummary> {
  const row = await readIntegration()
  if (!row) throw new Error('Tailscale is not configured')
  await syncRow(row)
  return getTailscaleSettings()
}

export async function deleteTailscaleSettings(): Promise<void> {
  const db = getDb()
  await db
    .prepare(`DELETE FROM tailscale_integration WHERE id = ?`)
    .bind(INTEGRATION_ID)
    .run()
  await db.prepare(`DELETE FROM tailscale_service_overrides`).run()
}

export async function getTailscaleStartpageCategory() {
  const row = await readIntegration()
  if (!row) return null

  let services = readCachedServices(row)
  let unavailable = row.last_sync_error !== null && row.last_sync_at === null
  const now = nowSeconds()
  const stale = shouldRefreshTailscaleCache(
    {
      lastSyncAt: row.last_sync_at,
      lastSyncAttemptAt: row.last_sync_attempt_at,
      lastSyncError: row.last_sync_error,
    },
    now,
    CACHE_TTL_SECONDS,
  )
  if (stale) {
    try {
      services = await syncRow(row)
      unavailable = false
    } catch {
      unavailable = row.last_sync_at === null
    }
  }

  const enriched = enrichServices(services, await readServiceOverrides())
  return {
    id: TAILSCALE_CATEGORY_ID,
    name: 'Tailscale Services',
    visibility: 'auth' as const,
    sort_order: Number.MAX_SAFE_INTEGER,
    emptyMessage: unavailable
      ? 'Tailscale services are unavailable.'
      : enriched.length === 0
        ? 'No Tailscale services listen on port 80 or 443.'
        : undefined,
    apps: enriched.map((service, index) => ({
      id: service.id,
      category_id: TAILSCALE_CATEGORY_ID,
      name: service.name,
      url: service.url,
      icon: 'server',
      sort_order: index,
      domain: domainFromUrl(service.url),
    })),
  }
}
