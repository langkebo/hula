import { describe, expect, it } from 'vitest'
import {
  computeTrackViewport,
  lonLatToMapPixel,
  mapPixelToLonLat,
  projectTrackPoint,
  simplifyTrackPath,
  TRACK_MAX_ZOOM,
  TRACK_MIN_ZOOM
} from '@/utils/location/beaconTrack'

describe('lonLatToMapPixel / mapPixelToLonLat', () => {
  it('经纬度与世界像素可相互还原', () => {
    const zoom = 10
    const pixel = lonLatToMapPixel(116.3974, 39.9093, zoom)
    const coordinate = mapPixelToLonLat(pixel.x, pixel.y, zoom)
    expect(coordinate.lon).toBeCloseTo(116.3974, 6)
    expect(coordinate.lat).toBeCloseTo(39.9093, 6)
  })

  it('经度 0 纬度 0 落在世界中心', () => {
    const zoom = 0
    const pixel = lonLatToMapPixel(0, 0, zoom)
    expect(pixel.x).toBeCloseTo(128)
    expect(pixel.y).toBeCloseTo(128)
  })
})

describe('computeTrackViewport', () => {
  it('空轨迹返回 null', () => {
    expect(computeTrackViewport([], 320, 220)).toBeNull()
  })

  it('单点轨迹使用固定缩放级别并以该点为中心', () => {
    const viewport = computeTrackViewport([{ latitude: 39.9093, longitude: 116.3974 }], 320, 220)
    expect(viewport).not.toBeNull()
    expect(viewport?.zoom).toBe(16)
    expect(viewport?.centerLatitude).toBeCloseTo(39.9093, 6)
    expect(viewport?.centerLongitude).toBeCloseTo(116.3974, 6)
  })

  it('多点轨迹缩放落在允许范围内且中心位于包围盒中心', () => {
    const viewport = computeTrackViewport(
      [
        { latitude: 39.9, longitude: 116.3 },
        { latitude: 39.95, longitude: 116.45 }
      ],
      320,
      220
    )
    expect(viewport).not.toBeNull()
    expect(viewport?.zoom).toBeGreaterThanOrEqual(TRACK_MIN_ZOOM)
    expect(viewport?.zoom).toBeLessThanOrEqual(TRACK_MAX_ZOOM)
    expect(viewport?.centerLatitude).toBeGreaterThan(39.9)
    expect(viewport?.centerLatitude).toBeLessThan(39.95)
    expect(viewport?.centerLongitude).toBeGreaterThan(116.3)
    expect(viewport?.centerLongitude).toBeLessThan(116.45)
  })

  it('跨洲大跨度轨迹缩放被限制到最小级别', () => {
    const viewport = computeTrackViewport(
      [
        { latitude: -30, longitude: -120 },
        { latitude: 50, longitude: 120 }
      ],
      320,
      220
    )
    expect(viewport?.zoom).toBe(TRACK_MIN_ZOOM)
  })
})

describe('projectTrackPoint', () => {
  it('视口中心投影到容器中心', () => {
    const viewport = { centerLatitude: 39.9093, centerLongitude: 116.3974, zoom: 12 }
    const pixel = projectTrackPoint({ latitude: 39.9093, longitude: 116.3974 }, viewport, 320, 220)
    expect(pixel.x).toBeCloseTo(160, 6)
    expect(pixel.y).toBeCloseTo(110, 6)
  })

  it('东侧点横坐标更大，北侧点纵坐标更小', () => {
    const viewport = { centerLatitude: 39.9093, centerLongitude: 116.3974, zoom: 12 }
    const east = projectTrackPoint({ latitude: 39.9093, longitude: 116.41 }, viewport, 320, 220)
    const north = projectTrackPoint({ latitude: 39.92, longitude: 116.3974 }, viewport, 320, 220)
    expect(east.x).toBeGreaterThan(160)
    expect(east.y).toBeCloseTo(110, 6)
    expect(north.x).toBeCloseTo(160, 6)
    expect(north.y).toBeLessThan(110)
  })
})

describe('simplifyTrackPath', () => {
  it('点数不超过 2 或容差非正时原样返回副本', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 10 }
    ]
    const result = simplifyTrackPath(points)
    expect(result).toEqual(points)
    expect(result).not.toBe(points)
    expect(simplifyTrackPath(points, 0)).toEqual(points)
  })

  it('移除共线中间点并保留首尾点', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 10, y: 0 },
      { x: 15, y: 0 }
    ]
    expect(simplifyTrackPath(points, 0.75)).toEqual([
      { x: 0, y: 0 },
      { x: 15, y: 0 }
    ])
  })

  it('保留超出容差的关键拐点并丢弃容差内噪点', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 5, y: 5.1 },
      { x: 10, y: 10 },
      { x: 15, y: 5.1 },
      { x: 20, y: 0 }
    ]
    expect(simplifyTrackPath(points, 0.75)).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 }
    ])
  })

  it('容差变化会影响保留点数量', () => {
    const points = [
      { x: 0, y: 0 },
      { x: 5, y: 2 },
      { x: 10, y: 0 }
    ]
    expect(simplifyTrackPath(points, 1)).toHaveLength(3)
    expect(simplifyTrackPath(points, 3)).toHaveLength(2)
  })
})
