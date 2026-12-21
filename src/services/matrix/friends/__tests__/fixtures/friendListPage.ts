import type { FriendListPage } from 'matrix-js-sdk/friend'

export function makeFriendListPage(
  friends: FriendListPage['friends'],
  total: number,
  nextBatch?: string
): FriendListPage {
  return nextBatch === undefined ? { friends, total } : { friends, total, nextBatch }
}
