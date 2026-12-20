// Lazy service loaders (used by App composables): 按需加载 Matrix 服务，避免把重服务链拖入首屏

export function createLazyLoader<T, K extends keyof T>(importFn: () => Promise<T>, key: K): () => Promise<T[K]> {
  let cached: T[K] | undefined
  let loaded = false
  return async () => {
    if (!loaded) {
      const mod = await importFn()
      cached = mod[key]
      loaded = true
    }
    return cached as T[K]
  }
}

export const getMatrixClientService = createLazyLoader(
  () => import('@/services/matrix/MatrixClientService'),
  'matrixClientService'
)
export const getMatrixMessageService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixMessageService'),
  'matrixMessageService'
)
export const getMatrixReceiptService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixReceiptService'),
  'matrixReceiptService'
)
export const getMatrixReactionService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixReactionService'),
  'matrixReactionService'
)
export const getMatrixRoomService = createLazyLoader(
  () => import('@/services/matrix/room/RoomFacade'),
  'matrixRoomActionFacade'
)
export const getMatrixRoomCreationService = createLazyLoader(
  () => import('@/services/matrix/room/CreationService'),
  'matrixRoomCreationService'
)
export const getRoomOperations = createLazyLoader(
  () => import('@/services/matrix/room/RoomOperations'),
  'roomOperations'
)
const friendModule = () => import('@/services/matrix/friends/MatrixFriendService')
export const getMatrixFriendService = createLazyLoader(friendModule, 'matrixFriendService')
export const getMatrixFriendOperations = createLazyLoader(friendModule, 'matrixFriendOperations')
export const getMatrixBurnAfterReadService = createLazyLoader(
  () => import('@/services/matrix/messaging/MatrixBurnAfterReadService'),
  'matrixBurnAfterReadService'
)
export const getMatrixWidgetService = createLazyLoader(
  () => import('@/services/matrix/widget/MatrixWidgetService'),
  'matrixWidgetService'
)
