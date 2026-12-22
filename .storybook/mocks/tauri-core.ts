const _Channel = class {
  onmessage = undefined
}
const _Resource = class {
  rid = 0
  async close() {}
}
const _PluginListener = class {
  async unlisten() {}
}

export const Channel = _Channel
export const Resource = _Resource
export const PluginListener = _PluginListener
export const invoke = async (_cmd: string, _args?: Record<string, unknown>): Promise<undefined> => undefined
export const convertFileSrc = (f: string): string => f
export const isTauri = (): boolean => false
export const checkPermissions = async (): Promise<Record<string, string>> => ({})
export const requestPermissions = async (): Promise<Record<string, string>> => ({})
export const addPluginListener = async (
  _p: string,
  _e: string,
  _cb: (payload: unknown) => void
): Promise<{ unlisten: () => Promise<void> }> => ({ unlisten: async () => {} })
export const transformCallback = (cb: (payload: unknown) => void, _once?: boolean) => cb
export const SERIALIZE_TO_IPC_FN = 'toJSON'
