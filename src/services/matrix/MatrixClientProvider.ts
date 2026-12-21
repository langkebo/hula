import type { MatrixClient } from '@/services/matrix/sdk'

export interface MatrixClientProvider {
  getClient(): MatrixClient | null
  waitForClientReady(opts?: { timeoutMs?: number; intervalMs?: number }): Promise<MatrixClient>
}
