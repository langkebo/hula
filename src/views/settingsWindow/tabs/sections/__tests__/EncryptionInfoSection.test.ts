import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { createI18nMock, interpolate, resolveMessage } from '~/tests/i18n-messages'

vi.mock('vue-i18n', () => createI18nMock())

import EncryptionInfoSection from '../EncryptionInfoSection.vue'

const resolved = (key: string) => {
  const text = resolveMessage(key)
  if (text === undefined) throw new Error(`i18n 缺失: ${key}`)
  return text
}

describe('EncryptionInfoSection', () => {
  const mountSection = () =>
    mount(EncryptionInfoSection, {
      props: { algorithm: 'm.megolm.v1.aes-sha2', verifiedCount: 3, unverifiedCount: 1 }
    })

  it('渲染标题与算法、已验证/未验证设备数量', () => {
    const wrapper = mountSection()

    expect(wrapper.find('.section-title').text()).toBe(resolved('setting.encryption.info_section'))
    const items = wrapper.findAll('.info-item')
    expect(items).toHaveLength(3)
    expect(items[0].find('.info-label').text()).toBe(resolved('setting.encryption.algorithm_label'))
    expect(items[0].find('.info-value').text()).toBe('m.megolm.v1.aes-sha2')
    expect(items[1].find('.info-label').text()).toBe(resolved('setting.encryption.verified_devices_label'))
    expect(items[1].find('.info-value').text()).toBe(
      interpolate(resolved('setting.encryption.device_count'), { count: '3' })
    )
    expect(items[2].find('.info-label').text()).toBe(resolved('setting.encryption.unverified_devices_label'))
    expect(items[2].find('.info-value').text()).toBe(
      interpolate(resolved('setting.encryption.device_count'), { count: '1' })
    )
  })

  it('属性变化时重新渲染设备数量', async () => {
    const wrapper = mountSection()

    await wrapper.setProps({ verifiedCount: 0, unverifiedCount: 5 })

    const values = wrapper.findAll('.info-value')
    expect(values[1].text()).toBe(interpolate(resolved('setting.encryption.device_count'), { count: '0' }))
    expect(values[2].text()).toBe(interpolate(resolved('setting.encryption.device_count'), { count: '5' }))
  })
})
