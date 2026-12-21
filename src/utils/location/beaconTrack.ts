/**
 * Beacon 历史轨迹地图视口与投影计算。
 *
 * `StaticProxyMap` 使用 Web Mercator 256 像素瓦片体系：请求的静态图宽度/高度
 * 正好等于容器宽高，因此在地图上叠加 SVG 轨迹时，可把经纬度投影到
 * `[0, 256 * 2^zoom]` 世界像素后，以视口中心做平移映射到容器像素坐标。
 */

export interface TrackGeoPoint {
  latitude: number
  longitude: number
}

export interface TrackViewport {
  centerLatitude: number
  centerLongitude: number
  zoom: number
}

export interface TrackPixel {
  x: number
  y: number
}

export const TRACK_MIN_ZOOM = 3
export const TRACK_MAX_ZOOM = 18
const SINGLE_POINT_ZOOM = 16
const PADDING_RATIO = 0.8

const worldSize = (zoom: number) => 256 * 2 ** zoom

/**
 * 经纬度转 Web Mercator 世界像素。
 */
export function lonLatToMapPixel(longitude: number, latitude: number, zoom: number): TrackPixel {
  const size = worldSize(zoom)
  const x = ((longitude + 180) / 360) * size
  const sin = Math.sin((latitude * Math.PI) / 180)
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size
  return { x, y }
}

/**
 * Web Mercator 世界像素转经纬度。
 */
export function mapPixelToLonLat(x: number, y: number, zoom: number): { lon: number; lat: number } {
  const size = worldSize(zoom)
  const lon = (x / size) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI
  return { lon, lat }
}

/**
 * 计算能完整容纳轨迹的视口（中心经纬度与缩放级别）。
 * 地图在回放期间保持静止，仅移动标记点，避免每一步都请求静态图。
 */
export function computeTrackViewport(points: TrackGeoPoint[], width: number, height: number): TrackViewport | null {
  if (!points.length) return null

  const safeWidth = Math.max(1, width)
  const safeHeight = Math.max(1, height)

  // zoom=0 时世界尺寸为 256 像素，用其归一化坐标计算包围盒与缩放级别
  const normalized = points.map((point) => lonLatToMapPixel(point.longitude, point.latitude, 0))
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const pixel of normalized) {
    minX = Math.min(minX, pixel.x)
    maxX = Math.max(maxX, pixel.x)
    minY = Math.min(minY, pixel.y)
    maxY = Math.max(maxY, pixel.y)
  }

  const spanX = maxX - minX
  const spanY = maxY - minY

  let zoom: number
  if (spanX === 0 && spanY === 0) {
    zoom = SINGLE_POINT_ZOOM
  } else {
    const limitX = spanX > 0 ? Math.log2((safeWidth * PADDING_RATIO) / spanX) : Number.POSITIVE_INFINITY
    const limitY = spanY > 0 ? Math.log2((safeHeight * PADDING_RATIO) / spanY) : Number.POSITIVE_INFINITY
    zoom = Math.floor(Math.min(TRACK_MAX_ZOOM, limitX, limitY))
    zoom = Math.max(TRACK_MIN_ZOOM, zoom)
  }

  const scale = 2 ** zoom
  const center = mapPixelToLonLat(((minX + maxX) / 2) * scale, ((minY + maxY) / 2) * scale, zoom)
  return {
    centerLatitude: center.lat,
    centerLongitude: center.lon,
    zoom
  }
}

/**
 * 将地图上的某个点投影到容器像素坐标（原点在容器左上角）。
 */
export function projectTrackPoint(
  point: TrackGeoPoint,
  viewport: TrackViewport,
  width: number,
  height: number
): TrackPixel {
  const pixel = lonLatToMapPixel(point.longitude, point.latitude, viewport.zoom)
  const center = lonLatToMapPixel(viewport.centerLongitude, viewport.centerLatitude, viewport.zoom)
  return {
    x: width / 2 + (pixel.x - center.x),
    y: height / 2 + (pixel.y - center.y)
  }
}

const distanceToSegmentSq = (point: TrackPixel, start: TrackPixel, end: TrackPixel): number => {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (dx === 0 && dy === 0) {
    return (point.x - start.x) ** 2 + (point.y - start.y) ** 2
  }
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)))
  const projX = start.x + t * dx
  const projY = start.y + t * dy
  return (point.x - projX) ** 2 + (point.y - projY) ** 2
}

/**
 * 使用 Ramer-Douglas-Peucker 算法对已投影的像素轨迹抽稀，
 * 保留首尾点与超出容差的拐点，减少轨迹点较多时 SVG 的绘制量。
 */
export function simplifyTrackPath(points: TrackPixel[], tolerancePx: number = 0.75): TrackPixel[] {
  if (points.length <= 2 || !Number.isFinite(tolerancePx) || tolerancePx <= 0) return points.slice()

  const toleranceSq = tolerancePx * tolerancePx
  const keep = new Array<boolean>(points.length).fill(false)
  keep[0] = true
  keep[points.length - 1] = true
  const stack: Array<[number, number]> = [[0, points.length - 1]]

  while (stack.length) {
    const [startIndex, endIndex] = stack.pop() as [number, number]
    const start = points[startIndex]
    const end = points[endIndex]
    let maxDistanceSq = 0
    let maxIndex = -1
    for (let i = startIndex + 1; i < endIndex; i += 1) {
      const distanceSq = distanceToSegmentSq(points[i], start, end)
      if (distanceSq > maxDistanceSq) {
        maxDistanceSq = distanceSq
        maxIndex = i
      }
    }
    if (maxIndex !== -1 && maxDistanceSq > toleranceSq) {
      keep[maxIndex] = true
      stack.push([startIndex, maxIndex], [maxIndex, endIndex])
    }
  }

  return points.filter((_, index) => keep[index])
}
