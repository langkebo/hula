import { type Ref, ref } from 'vue'
import { formatMatrixError } from '@/common/matrixErrorTranslator'
import {
  adminCasService,
  type CasServiceCreateRequest,
  type CasServiceInfo,
  type CasSetAttributeRequest,
  type CasUserAttribute
} from '@/services/matrix/admin'

interface UseAdminCasResult {
  services: Ref<CasServiceInfo[]>
  servicesLoading: Ref<boolean>
  servicesError: Ref<string | null>
  servicesUnsupported: Ref<boolean>
  creating: Ref<boolean>
  deleting: Ref<boolean>

  attributes: Ref<CasUserAttribute[]>
  attributesLoading: Ref<boolean>
  attributesSaving: Ref<boolean>
  attributesError: Ref<string | null>
  attributesUnsupported: Ref<boolean>

  loadServices: () => Promise<void>
  createService: (data: CasServiceCreateRequest) => Promise<boolean>
  deleteService: (serviceId: string) => Promise<boolean>
  loadUserAttributes: (userId: string) => Promise<boolean>
  saveUserAttribute: (userId: string, body: CasSetAttributeRequest) => Promise<boolean>
}

/**
 * CAS 管理端点在 synapse-rust 未实现时统一返回 404/405（或 M_UNRECOGNIZED）。
 * 这类「服务端不支持」与真实请求失败要分开呈现：前者是能力缺失，给出可读提示，
 * 而不是把原始 MatrixError 文案直接抛给用户。
 */
function isUnsupportedEndpoint(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { errcode?: unknown; httpStatus?: unknown; status?: unknown }
  if (e.errcode === 'M_UNRECOGNIZED') return true
  const status = typeof e.httpStatus === 'number' ? e.httpStatus : typeof e.status === 'number' ? e.status : undefined
  return status === 404 || status === 405
}

function toMessage(err: unknown): string {
  return formatMatrixError(err)
}

/**
 * CAS 服务管理 composable。
 *
 * 覆盖 ADM-05 组 c 的 5 条 CAS 管理端点：服务列表/注册/删除、用户属性读取/单属性写入。
 * 用户属性写接口一次只接受一个属性，写入成功后回读列表以保证与服务端一致。
 */
export function useAdminCas(): UseAdminCasResult {
  const services = ref<CasServiceInfo[]>([])
  const servicesLoading = ref(false)
  const servicesError = ref<string | null>(null)
  const servicesUnsupported = ref(false)
  const creating = ref(false)
  const deleting = ref(false)

  const attributes = ref<CasUserAttribute[]>([])
  const attributesLoading = ref(false)
  const attributesSaving = ref(false)
  const attributesError = ref<string | null>(null)
  const attributesUnsupported = ref(false)

  function markServicesError(err: unknown): void {
    servicesError.value = toMessage(err)
    servicesUnsupported.value = isUnsupportedEndpoint(err)
  }

  function markAttributesError(err: unknown): void {
    attributesError.value = toMessage(err)
    attributesUnsupported.value = isUnsupportedEndpoint(err)
  }

  async function loadServices(): Promise<void> {
    servicesLoading.value = true
    servicesError.value = null
    servicesUnsupported.value = false
    try {
      const response = await adminCasService.listServices()
      services.value = response.services
    } catch (err) {
      services.value = []
      markServicesError(err)
    } finally {
      servicesLoading.value = false
    }
  }

  async function createService(data: CasServiceCreateRequest): Promise<boolean> {
    creating.value = true
    servicesError.value = null
    try {
      await adminCasService.createService(data)
      await loadServices()
      return true
    } catch (err) {
      markServicesError(err)
      return false
    } finally {
      creating.value = false
    }
  }

  async function deleteService(serviceId: string): Promise<boolean> {
    deleting.value = true
    servicesError.value = null
    try {
      await adminCasService.deleteService(serviceId)
      await loadServices()
      return true
    } catch (err) {
      markServicesError(err)
      return false
    } finally {
      deleting.value = false
    }
  }

  async function loadUserAttributes(userId: string): Promise<boolean> {
    attributesLoading.value = true
    attributesError.value = null
    attributesUnsupported.value = false
    attributes.value = []
    try {
      attributes.value = await adminCasService.getUserAttributes(userId)
      return true
    } catch (err) {
      markAttributesError(err)
      return false
    } finally {
      attributesLoading.value = false
    }
  }

  async function saveUserAttribute(userId: string, body: CasSetAttributeRequest): Promise<boolean> {
    attributesSaving.value = true
    attributesError.value = null
    try {
      await adminCasService.setUserAttribute(userId, body)
      await loadUserAttributes(userId)
      return true
    } catch (err) {
      markAttributesError(err)
      return false
    } finally {
      attributesSaving.value = false
    }
  }

  return {
    services,
    servicesLoading,
    servicesError,
    servicesUnsupported,
    creating,
    deleting,
    attributes,
    attributesLoading,
    attributesSaving,
    attributesError,
    attributesUnsupported,
    loadServices,
    createService,
    deleteService,
    loadUserAttributes,
    saveUserAttribute
  }
}
