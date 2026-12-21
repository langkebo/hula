import type { BeaconLocation, BeaconLocationHistoryPage } from '@/services/matrix/media/MatrixBeaconService'

export function makeBeaconHistoryPage(locations: BeaconLocation[] = [], nextBatch?: string): BeaconLocationHistoryPage {
  return nextBatch === undefined ? { locations } : { locations, nextBatch }
}
