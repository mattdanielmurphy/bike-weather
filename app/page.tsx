'use client'

import { ChangeEvent, CSSProperties, useEffect, useMemo, useState } from 'react'
import { ServiceWorkerRegister } from './service-worker-register'

type LocationState = {
    label: string
    latitude: string
    longitude: string
}

type RuleRange = {
    min: number
    max: number
    ideal: number
}

type RulesState = {
    rideDurationMin: number
    skinTypeNum: number
    autoRecommendedUvi: boolean
    feelsLike: RuleRange
    wind: RuleRange
    uvi: RuleRange
    rainChance: RuleRange
    requireDryness: boolean
    mosquito: {
        latestRideHour: number
        sunriseBufferMin: number
        sunsetBufferMin: number
    }
}

type Hourly = {
    time: string[]
    temperature_2m: number[]
    apparent_temperature: number[]
    wind_speed_10m: number[]
    uv_index: number[]
    precipitation_probability: number[]
    relative_humidity_2m: number[]
    shortwave_radiation: number[]
    cloud_cover: number[]
    is_day: number[]
    weather_code: number[]
}

type Daily = {
    time: string[]
    sunrise: string[]
    sunset: string[]
    weather_code: number[]
    temperature_2m_max: number[]
    temperature_2m_min: number[]
    apparent_temperature_max: number[]
    apparent_temperature_min: number[]
}

type ApiResponse = {
    current?: {
        time: string
        temperature_2m: number
        apparent_temperature: number
        weather_code: number
        wind_speed_10m: number
        uv_index: number
        relative_humidity_2m: number
        is_day: number
    }
    hourly: Hourly
    daily: Daily
}

type GeocodeResult = {
    id: number
    name: string
    latitude: number
    longitude: number
    country?: string
    admin1?: string
}

type GeocodeResponse = {
    results?: GeocodeResult[]
}

type HourPoint = {
    time: string
    date: string
    minutes: number
    endMinutes: number
    actualTemp: number
    feelsLike: number
    wind: number
    uvi: number
    rainChance: number
    humidity: number
    isDay: boolean
    weatherCode: number
    score: number
    valid: boolean
    reasons: string[]
}

type RideWindow = {
    date: string
    start: number
    end: number
    score: number
    feelsMin: number
    feelsMax: number
    windMin: number
    windMax: number
    uviMin: number
    uviMax: number
    rainMin: number
    rainMax: number
    isFallback?: boolean
}

const FORT_SASKATCHEWAN: LocationState = {
    label: 'Fort Saskatchewan',
    latitude: '53.7126',
    longitude: '-113.2133',
}

const DEFAULT_RULES: RulesState = {
    rideDurationMin: 20,
    skinTypeNum: 3,
    autoRecommendedUvi: true,
    feelsLike: { min: 20, max: 29, ideal: 26 },
    wind: { min: 0, max: 18, ideal: 6 },
    uvi: { min: 0, max: 5, ideal: 3 },
    rainChance: { min: 0, max: 35, ideal: 5 },
    requireDryness: true,
    mosquito: {
        latestRideHour: 21,
        sunriseBufferMin: 45,
        sunsetBufferMin: 75,
    },
}

/**
 * Fitzpatrick Skin Type Database & App Constants
 * Maps each skin type to its dermatological UV constant.
 */
const FITZPATRICK_SKIN_TYPES: Record<
    number,
    {
        name: string
        description: string
        demographics: string
        constant: number
    }
> = {
    1: {
        name: 'Type I',
        description: 'Extremely pale skin, red/blonde hair, heavy freckles.',
        demographics: 'Nordic, Celtic, Northern European heritage.',
        constant: 200, // Always burns, never tans
    },
    2: {
        name: 'Type II',
        description: 'Fair skin, light hair, burns easily, tans minimally.',
        demographics: 'Caucasian (e.g., German, Irish, English descent).',
        constant: 220, // Usually burns, tans minimally
    },
    3: {
        name: 'Type III',
        description: 'Average skin tone, burns moderately, tans gradually.',
        demographics:
            'Central/Eastern European, Mediterranean (fair skin), some Hispanic populations.',
        constant: 300, // Burns moderately, tans gradually
    },
    4: {
        name: 'Type IV',
        description: 'Olive or light brown skin, rarely burns, always tans well.',
        demographics:
            'Mediterranean, Middle Eastern, East/South Asian, Latino populations.',
        constant: 450, // Burns minimally, always tans well
    },
    5: {
        name: 'Type V',
        description: 'Dark brown skin, rarely burns, tans intensely.',
        demographics:
            'North African, Middle Eastern, South Asian, lighter Afro-Caribbean heritage.',
        constant: 600, // Rarely burns, tans intensely
    },
    6: {
        name: 'Type VI',
        description:
            'Deeply pigmented dark brown to black skin, never burns.',
        demographics:
            'Deeply pigmented African, Afro-Caribbean, and Indigenous Australian heritage.',
        constant: 1000, // Deeply pigmented skin, highly protected
    },
}

/**
 * Determines if riding window safe without sunscreen based on UV Index,
 * ride duration, and Fitzpatrick skin type.
 */
function evaluateUVSafety(
    uvi: number,
    rideDurationMinutes = 20,
    skinTypeNum = 3
) {
    if (uvi <= 0.5) {
        return {
            isSafe: true,
            status: 'safe' as const,
            minutesToBurn: Infinity,
            message: 'No sunscreen needed. UV radiation negligible.',
        }
    }

    const profile = FITZPATRICK_SKIN_TYPES[skinTypeNum] ?? FITZPATRICK_SKIN_TYPES[3]
    const minutesToBurn = Math.round(profile.constant / Math.max(uvi, 0.01))

    const safetyBuffer = 10
    const safeRideLimit = minutesToBurn - safetyBuffer

    if (rideDurationMinutes <= safeRideLimit) {
        return {
            isSafe: true,
            status: 'safe' as const,
            minutesToBurn,
            message: `Safe to ride without sunscreen. Burn starts ~${minutesToBurn} min.`,
        }
    }
    if (rideDurationMinutes < minutesToBurn) {
        return {
            isSafe: true,
            status: 'caution' as const,
            minutesToBurn,
            message: `OK for ${rideDurationMinutes} min, but sunscreen smart. Burn starts ~${minutesToBurn} min.`,
        }
    }
    return {
        isSafe: false,
        status: 'danger' as const,
        minutesToBurn,
        message: `Sunscreen/cover needed. Burn starts ~${minutesToBurn} min.`,
    }
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
}

function recommendedUvi(durationMin: number, skinTypeNum: number) {
    const profile = FITZPATRICK_SKIN_TYPES[skinTypeNum] ?? FITZPATRICK_SKIN_TYPES[3]
    const safetyBuffer = 10
    const targetMinutes = Math.max(durationMin + safetyBuffer, 5)

    // From t = Constant / UVI  =>  UVI_max ~= Constant / targetMinutes
    const rawMax = profile.constant / targetMinutes
    const max = clamp(Math.round(rawMax * 10) / 10, 0.5, 12)

    // "Ideal" slightly under max so score favors margin.
    const ideal = clamp(Math.round(max * 0.6 * 10) / 10, 0.5, max)

    return { max, ideal }
}

function getSafeUviLimit(skinTypeNum: number) {
    const profile =
        FITZPATRICK_SKIN_TYPES[skinTypeNum] ?? FITZPATRICK_SKIN_TYPES[3]
    // 20-min ride + 10-min buffer = 30 min sun budget
    return Math.round((profile.constant / 30) * 10) / 10
}

function applyRecommendedUvi(base: RulesState): RulesState {
    if (!base.autoRecommendedUvi) return base
    const recommendation = recommendedUvi(base.rideDurationMin, base.skinTypeNum)
    return {
        ...base,
        uvi: {
            ...base.uvi,
            max: recommendation.max,
            ideal: recommendation.ideal,
            min: Math.min(base.uvi.min, recommendation.ideal),
        },
    }
}

function datePart(isoLocal: string) {
    return isoLocal.slice(0, 10)
}

function minutesFromIso(isoLocal: string) {
    const [hours, mins] = isoLocal.slice(11, 16).split(':').map(Number)
    return hours * 60 + mins
}

function formatHour(minutes: number) {
    const normalized = ((minutes % 1440) + 1440) % 1440
    let hours = Math.floor(normalized / 60)
    const mins = normalized % 60
    const suffix = hours >= 12 ? 'pm' : 'am'
    hours = hours % 12 || 12
    return `${hours}${suffix}`
}

function prettyDate(date: string, index: number) {
    const label = new Date(`${date}T12:00:00`).toLocaleDateString('en-CA', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
    })
    if (index === 0) return `Today · ${label}`
    if (index === 1) return `Tomorrow · ${label}`
    return label
}

function average(values: number[]) {
    return values.reduce((sum, value) => sum + value, 0) / values.length
}

function normalizeToIdeal(value: number, range: RuleRange) {
    if (value < range.min || value > range.max) return 0
    const span = Math.max(range.ideal - range.min, range.max - range.ideal, 1)
    const distance = Math.abs(value - range.ideal)
    return clamp(1 - distance / span, 0, 1)
}

function weatherLabel(code: number) {
    const map: Record<number, string> = {
        0: 'Sunny',
        1: 'Mainly sunny',
        2: 'Partly cloudy',
        3: 'Mainly cloudy',
        4: 'Increasing cloudiness',
        5: 'Clearing',
        6: 'Chance of showers',
        7: 'Rain / Showers',
        8: 'Drizzle',
        9: 'Chance of rain',
        10: 'Cloudy',
        11: 'Light rain / drizzle',
        12: 'Rain / Periods of rain',
        13: 'Heavy rain',
        14: 'Freezing rain',
        15: 'Rain and snow',
        16: 'Snow flurries',
        17: 'Snow / periods of snow',
        18: 'Heavy snow',
        19: 'Thunderstorm',
        20: 'Blizzard',
        21: 'Blowing snow',
        22: 'Fog / mist',
        23: 'Haze / smoke',
        24: 'Windy',
        25: 'Dust storm',
        30: 'Clear',
        31: 'A few clouds',
        32: 'Cloudy periods',
        33: 'Mainly cloudy',
        34: 'Increasing cloudiness',
        35: 'Clearing',
        36: 'Chance of showers',
        37: 'Rain / Showers',
        38: 'Drizzle',
        39: 'Chance of showers',
        40: 'Cloudy',
        41: 'Light rain / drizzle',
        42: 'Rain / Periods of rain',
        43: 'Heavy rain',
        44: 'Freezing rain',
        45: 'Rain and snow',
        46: 'Snow flurries',
        47: 'Snow / periods of snow',
        48: 'Heavy snow',
        49: 'Thunderstorm',
    }
    return map[code] ?? 'Mixed weather'
}

function weatherEmoji(code: number, isDay: boolean) {
    if ([0, 30].includes(code)) return isDay ? '☀️' : '🌙'
    if ([1, 31, 2, 32].includes(code)) return isDay ? '⛅' : '☁️'
    if ([3, 10, 33, 40, 4, 34, 5, 35].includes(code)) return '☁️'
    if ([6, 7, 8, 9, 11, 12, 13, 14, 15, 36, 37, 38, 39, 41, 42, 43, 44, 45].includes(code)) return '🌧️'
    if ([16, 17, 18, 20, 46, 47, 48].includes(code)) return '❄️'
    if ([19, 49].includes(code)) return '⛈️'
    if ([22, 23].includes(code)) return '🌫️'
    if (code === 24) return '💨'
    return '🌤️'
}

function buildSunMap(daily: Daily) {
    const map = new Map<string, { sunrise: number; sunset: number }>()
    daily.time.forEach((date, index) => {
        map.set(date, {
            sunrise: minutesFromIso(daily.sunrise[index]),
            sunset: minutesFromIso(daily.sunset[index]),
        })
    })
    return map
}

function computeHourPoints(data: ApiResponse, rules: RulesState) {
    const sunMap = buildSunMap(data.daily)
    const hourly = data.hourly

    return hourly.time.map((time, index): HourPoint => {
        const date = datePart(time)
        const minutes = minutesFromIso(time)
        const actualTemp = hourly.temperature_2m[index]
        const feelsLike = hourly.apparent_temperature[index]
        const wind = hourly.wind_speed_10m[index]
        const uvi = hourly.uv_index[index]
        const rainChance = hourly.precipitation_probability[index] ?? 0
        const humidity = hourly.relative_humidity_2m[index] ?? 0
        const shortwaveRadiation = hourly.shortwave_radiation?.[index] ?? 0
        const cloudCover = hourly.cloud_cover?.[index] ?? 100
        const isDay = hourly.is_day[index] === 1
        const weatherCode = hourly.weather_code[index] ?? 0
        const reasons: string[] = []
        const sun = sunMap.get(date)

        if (!isDay) reasons.push('night')
        if (minutes >= rules.mosquito.latestRideHour * 60)
            reasons.push('too late')
        if (sun) {
            if (
                Math.abs(minutes - sun.sunrise) <
                rules.mosquito.sunriseBufferMin
            )
                reasons.push('near sunrise')
            if (Math.abs(minutes - sun.sunset) < rules.mosquito.sunsetBufferMin)
                reasons.push('near sunset')
        }
        if (feelsLike < rules.feelsLike.min) reasons.push('too cold')
        else if (feelsLike > rules.feelsLike.max) reasons.push('too hot')
        if (wind < rules.wind.min || wind > rules.wind.max)
            reasons.push('wind out of range')

        const safeUviLimit = getSafeUviLimit(rules.skinTypeNum)
        if (uvi > safeUviLimit) reasons.push('uv unsafe')
        const isWet = [
            6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 36, 37, 38, 39, 41, 42, 43, 44, 45, 46, 47, 48, 49
        ].includes(weatherCode)
        if (rules.requireDryness && isWet) reasons.push('precipitation')

        const drynessScore01 = isWet ? 0 : 1

        const radiation01 = clamp(shortwaveRadiation / 400, 0, 1)
        const cloudDampen01 = clamp(1 - cloudCover / 100, 0, 1)
        const brightness01 = isDay ? radiation01 * cloudDampen01 : 0

        const uvMinimize01 =
            safeUviLimit <= 0 ? 0 : clamp(1 - uvi / safeUviLimit, 0, 1)
        const humidityMinimize01 = clamp(1 - humidity / 100, 0, 1)

        const score01 = isWet
            ? 0
            : clamp(
                  normalizeToIdeal(feelsLike, rules.feelsLike) * 0.25 +
                      normalizeToIdeal(wind, rules.wind) * 0.1 +
                      normalizeToIdeal(rainChance, rules.rainChance) * 0.1 +
                      drynessScore01 * 0.2 +
                      uvMinimize01 * 0.15 +
                      humidityMinimize01 * 0.1 +
                      brightness01 * 0.1,
                  0,
                  1
              )

        return {
            time,
            date,
            minutes,
            endMinutes: minutes + 60,
            actualTemp,
            feelsLike,
            wind,
            uvi,
            rainChance,
            humidity,
            isDay,
            weatherCode,
            score: Math.round(score01 * 100),
            valid: reasons.length === 0,
            reasons,
        }
    })
}

function buildRideWindows(points: HourPoint[]) {
    const valid = points.filter((point) => point.valid)
    if (!valid.length) return [] as RideWindow[]

    const windows: RideWindow[] = []
    let bucket = [valid[0]]

    for (let index = 1; index < valid.length; index += 1) {
        const previous = valid[index - 1]
        const current = valid[index]
        const contiguous =
            previous.date === current.date &&
            current.minutes === previous.endMinutes
        if (contiguous) {
            bucket.push(current)
            continue
        }
        windows.push(toWindow(bucket))
        bucket = [current]
    }

    windows.push(toWindow(bucket))
    return windows
}

function toWindow(bucket: HourPoint[]): RideWindow {
    return {
        date: bucket[0].date,
        start: bucket[0].minutes,
        end: bucket[bucket.length - 1].endMinutes,
        score: Math.round(average(bucket.map((item) => item.score))),
        feelsMin: Math.min(...bucket.map((item) => item.feelsLike)),
        feelsMax: Math.max(...bucket.map((item) => item.feelsLike)),
        windMin: Math.min(...bucket.map((item) => item.wind)),
        windMax: Math.max(...bucket.map((item) => item.wind)),
        uviMin: Math.min(...bucket.map((item) => item.uvi)),
        uviMax: Math.max(...bucket.map((item) => item.uvi)),
        rainMin: Math.min(...bucket.map((item) => item.rainChance)),
        rainMax: Math.max(...bucket.map((item) => item.rainChance)),
    }
}

function getFallbackWindowForDay(points: HourPoint[]): RideWindow | null {
    if (!points.length) return null
    const daytime = points.filter((p) => p.isDay)
    const candidates = daytime.length ? daytime : points

    // Sort by score desc, then prefer proximity to midday (720 min)
    const sorted = [...candidates].sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        return Math.abs(a.minutes - 720) - Math.abs(b.minutes - 720)
    })

    const best = sorted[0]
    if (!best) return null

    return {
        date: best.date,
        start: best.minutes,
        end: best.endMinutes,
        score: best.score,
        feelsMin: best.feelsLike,
        feelsMax: best.feelsLike,
        windMin: best.wind,
        windMax: best.wind,
        uviMin: best.uvi,
        uviMax: best.uvi,
        rainMin: best.rainChance,
        rainMax: best.rainChance,
        isFallback: true,
    }
}

function distance(lat1: number, lon1: number, lat2: number, lon2: number) {
    const dLat = ((lat2 - lat1) * Math.PI) / 180
    const dLon = ((lon2 - lon1) * Math.PI) / 180
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
            Math.cos((lat2 * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2)
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    return 6371 * c // distance in km
}

function toLocalISOString(date: Date): string {
    const pad = (num: number) => String(num).padStart(2, '0')
    const year = date.getFullYear()
    const month = pad(date.getMonth() + 1)
    const day = pad(date.getDate())
    const hours = pad(date.getHours())
    const minutes = pad(date.getMinutes())
    const seconds = pad(date.getSeconds())
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`
}

function useWeather(location: LocationState, refreshToken: number) {
    const [data, setData] = useState<ApiResponse | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        const lat = parseFloat(location.latitude)
        const lon = parseFloat(location.longitude)

        // Construct bounding box around location (+/- 1.5 degrees)
        const minLat = (lat - 1.5).toFixed(4)
        const maxLat = (lat + 1.5).toFixed(4)
        const minLon = (lon - 1.5).toFixed(4)
        const maxLon = (lon + 1.5).toFixed(4)

        const params = new URLSearchParams({
            f: 'json',
            bbox: `${minLon},${minLat},${maxLon},${maxLat}`,
        })

        async function run() {
            try {
                setLoading(true)
                setError(null)
                const response = await fetch(
                    `https://api.weather.gc.ca/collections/citypageweather-realtime/items?${params.toString()}`,
                    {
                        signal: controller.signal,
                    }
                )
                if (!response.ok)
                    throw new Error(
                        `Weather request failed: ${response.status}`
                    )

                const json = await response.json()
                const features = json.features || []
                if (features.length === 0) {
                    throw new Error("No Canadian weather station found within search range.")
                }

                // Find the closest feature using geodesic distance
                const sorted = features.map((f: any) => {
                    const [fLon, fLat] = f.geometry.coordinates
                    const dist = distance(lat, lon, fLat, fLon)
                    return { feature: f, dist }
                }).sort((a: any, b: any) => a.dist - b.dist)

                const closest = sorted[0].feature
                const props = closest.properties
                const currentCond = props.currentConditions || {}
                const hourlyGroup = props.hourlyForecastGroup || {}
                const hourlyItems = hourlyGroup.hourlyForecasts || []
                const forecastGrp = props.forecastGroup || {}
                const forecasts = forecastGrp.forecasts || []
                const riseSet = props.riseSet || {}

                // Sunrise and Sunset dates
                const sunriseDate = riseSet.sunrise?.en ? new Date(riseSet.sunrise.en) : new Date()
                const sunsetDate = riseSet.sunset?.en ? new Date(riseSet.sunset.en) : new Date()

                // Baseline current values
                const currentTemp = currentCond.temperature?.value?.en !== undefined
                    ? parseFloat(currentCond.temperature.value.en)
                    : 0
                const currentWindSpeed = currentCond.wind?.speed?.value?.en !== undefined
                    ? (currentCond.wind.speed.value.en === 'calm' ? 0 : parseFloat(currentCond.wind.speed.value.en))
                    : 0
                const currentHumidity = currentCond.relativeHumidity?.value?.en !== undefined
                    ? parseFloat(currentCond.relativeHumidity.value.en)
                    : 50
                const currentCode = currentCond.iconCode?.value !== undefined
                    ? parseInt(currentCond.iconCode.value)
                    : 0

                // Map to Hourly structure
                const hourly: Hourly = {
                    time: [],
                    temperature_2m: [],
                    apparent_temperature: [],
                    wind_speed_10m: [],
                    uv_index: [],
                    precipitation_probability: [],
                    relative_humidity_2m: [],
                    shortwave_radiation: [],
                    cloud_cover: [],
                    is_day: [],
                    weather_code: []
                }

                hourlyItems.forEach((item: any) => {
                    const d = new Date(item.timestamp)
                    const localISO = toLocalISOString(d).slice(0, 16)
                    hourly.time.push(localISO)

                    const temp = item.temperature?.value?.en !== undefined
                        ? parseFloat(item.temperature.value.en)
                        : 0
                    hourly.temperature_2m.push(temp)

                    let feelsLike = temp
                    if (item.humidex?.value?.en !== undefined) {
                        feelsLike = parseFloat(item.humidex.value.en)
                    } else if (item.windChill?.value?.en !== undefined) {
                        feelsLike = parseFloat(item.windChill.value.en)
                    } else if (item.windchill?.value?.en !== undefined) {
                        feelsLike = parseFloat(item.windchill.value.en)
                    }
                    hourly.apparent_temperature.push(feelsLike)

                    const wind = item.wind?.speed?.value?.en !== undefined
                        ? (item.wind.speed.value.en === 'calm' ? 0 : parseFloat(item.wind.speed.value.en))
                        : 0
                    hourly.wind_speed_10m.push(wind)

                    const uvi = item.uv?.index?.value?.en !== undefined
                        ? parseFloat(item.uv.index.value.en)
                        : 0
                    hourly.uv_index.push(uvi)

                    const rainChance = item.lop?.value?.en !== undefined
                        ? parseFloat(item.lop.value.en)
                        : 0
                    hourly.precipitation_probability.push(rainChance)

                    // Fallback to current conditions relative humidity
                    hourly.relative_humidity_2m.push(currentHumidity)

                    const code = item.iconCode?.value !== undefined
                        ? parseInt(item.iconCode.value)
                        : 0
                    hourly.weather_code.push(code)

                    // Derived cloud cover
                    let cloudCover = 50
                    if ([0, 30].includes(code)) cloudCover = 0
                    else if ([1, 31].includes(code)) cloudCover = 20
                    else if ([2, 32].includes(code)) cloudCover = 50
                    else if ([3, 10, 33, 40].includes(code)) cloudCover = 90
                    else if ([4, 34].includes(code)) cloudCover = 70
                    else if ([5, 35].includes(code)) cloudCover = 30
                    else cloudCover = 100
                    hourly.cloud_cover.push(cloudCover)

                    // Determine isDay based on sunrise/sunset time comparison
                    const sunriseMin = sunriseDate.getHours() * 60 + sunriseDate.getMinutes()
                    const sunsetMin = sunsetDate.getHours() * 60 + sunsetDate.getMinutes()
                    const localMin = d.getHours() * 60 + d.getMinutes()
                    const isDay = localMin >= sunriseMin && localMin <= sunsetMin
                    hourly.is_day.push(isDay ? 1 : 0)

                    // Derived shortwave radiation
                    const shortwave = isDay ? (cloudCover < 30 ? 400 : cloudCover < 70 ? 250 : 100) : 0
                    hourly.shortwave_radiation.push(shortwave)
                })

                // Map to Daily structure using 7-day forecasts
                const baseDate = new Date(props.lastUpdated || forecastGrp.timestamp || Date.now())
                const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
                const dayNameToDateStr = new Map<string, string>()

                const formatTimePart = (dt: Date) => {
                    const pad = (num: number) => String(num).padStart(2, '0')
                    return `${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
                }

                // Populate weekday lookup
                const start = new Date(baseDate)
                for (let i = 0; i < 9; i++) {
                    const d = new Date(start.getTime() + i * 24 * 60 * 60 * 1000)
                    const dayName = weekdays[d.getDay()]
                    const pad = (num: number) => String(num).padStart(2, '0')
                    const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

                    if (!dayNameToDateStr.has(dayName)) {
                        dayNameToDateStr.set(dayName, dateStr)
                    }
                    if (i === 0) {
                        dayNameToDateStr.set("today", dateStr)
                        dayNameToDateStr.set("tonight", dateStr)
                    }
                }

                const dailyMap = new Map<string, { high?: number; low?: number; codes: number[] }>()

                forecasts.forEach((f: any) => {
                    const periodName = (f.period?.value?.en || f.period?.textForecastName?.en || "").toLowerCase()
                    const basePeriodName = periodName.replace(" night", "").trim()
                    const dateStr = dayNameToDateStr.get(basePeriodName)
                    if (!dateStr) return

                    if (!dailyMap.has(dateStr)) {
                        dailyMap.set(dateStr, { codes: [] })
                    }
                    const entry = dailyMap.get(dateStr)!

                    const tempObj = f.temperatures?.temperature?.[0]
                    if (tempObj) {
                        const tempVal = tempObj.value?.en !== undefined ? tempObj.value.en : tempObj.value
                        if (tempVal !== undefined) {
                            const t = typeof tempVal === 'number' ? tempVal : parseFloat(tempVal)
                            const isLow = tempObj.class === "low" || tempObj.class?.en === "low"
                            if (isLow) {
                                entry.low = t
                            } else {
                                entry.high = t
                            }
                        }
                    }

                    const iconVal = f.abbreviatedForecast?.icon?.value
                    if (iconVal !== undefined) {
                        entry.codes.push(parseInt(iconVal))
                    }
                })

                let defaultHigh = 20
                let defaultLow = 10
                const normals = forecastGrp.regionalNormals?.temperature || []
                normals.forEach((n: any) => {
                    const isHigh = n.class === "high" || n.class?.en === "high"
                    const isLow = n.class === "low" || n.class?.en === "low"
                    const val = n.value?.en !== undefined ? n.value.en : n.value
                    if (val !== undefined) {
                        const parsed = typeof val === 'number' ? val : parseFloat(val)
                        if (!isNaN(parsed)) {
                            if (isHigh) defaultHigh = parsed
                            if (isLow) defaultLow = parsed
                        }
                    }
                })

                const daily: Daily = {
                    time: [],
                    sunrise: [],
                    sunset: [],
                    weather_code: [],
                    temperature_2m_max: [],
                    temperature_2m_min: [],
                    apparent_temperature_max: [],
                    apparent_temperature_min: []
                }

                const sortedDates = Array.from(dailyMap.keys()).sort()
                sortedDates.forEach((dateStr) => {
                    const entry = dailyMap.get(dateStr)!
                    daily.time.push(dateStr)
                    daily.temperature_2m_max.push(entry.high !== undefined ? entry.high : defaultHigh)
                    daily.temperature_2m_min.push(entry.low !== undefined ? entry.low : defaultLow)

                    // Compute feels-like max/min from hourly apparent_temperature for this date
                    const dayApparentTemps = hourly.time
                        .map((t, i) => ({ date: t.slice(0, 10), val: hourly.apparent_temperature[i] }))
                        .filter(({ date }) => date === dateStr)
                        .map(({ val }) => val)
                    daily.apparent_temperature_max.push(
                        dayApparentTemps.length ? Math.max(...dayApparentTemps) : (entry.high !== undefined ? entry.high : defaultHigh)
                    )
                    daily.apparent_temperature_min.push(
                        dayApparentTemps.length ? Math.min(...dayApparentTemps) : (entry.low !== undefined ? entry.low : defaultLow)
                    )

                    const code = entry.codes.length > 0 ? entry.codes[0] : 0
                    daily.weather_code.push(code)

                    daily.sunrise.push(`${dateStr}T${formatTimePart(sunriseDate)}`)
                    daily.sunset.push(`${dateStr}T${formatTimePart(sunsetDate)}`)
                })

                const mappedResponse: ApiResponse = {
                    current: {
                        time: toLocalISOString(new Date()).slice(0, 16),
                        temperature_2m: currentTemp,
                        apparent_temperature: currentTemp, // fallback to currentTemp
                        weather_code: currentCode,
                        wind_speed_10m: currentWindSpeed,
                        uv_index: hourly.uv_index[0] || 0,
                        relative_humidity_2m: currentHumidity,
                        is_day: hourly.is_day[0] || 1
                    },
                    hourly,
                    daily
                }

                setData(mappedResponse)
            } catch (err) {
                if ((err as Error).name !== 'AbortError') {
                    setError((err as Error).message)
                }
            } finally {
                setLoading(false)
            }
        }

        run()
        return () => controller.abort()
    }, [location.latitude, location.longitude, refreshToken])

    return { data, loading, error }
}

function groupedByDate<T extends { date: string }>(items: T[]) {
    return items.reduce<Record<string, T[]>>((acc, item) => {
        acc[item.date] ??= []
        acc[item.date].push(item)
        return acc
    }, {})
}

function hourStatusLabel(hour: HourPoint) {
    if (hour.valid) {
        return {
            short: String(hour.score),
            title: `${hour.score}/100`,
        }
    }
    const reason = hour.reasons[0] ?? ''

    if (reason === 'uv unsafe') return { short: 'UV', title: reason }
    if (reason === 'wind out of range') return { short: 'W', title: reason }
    if (reason === 'too hot') return { short: '🥵', title: reason }
    if (reason === 'too cold') return { short: '🥶', title: reason }
    if (reason === 'precipitation') return { short: '☔', title: reason }
    if (reason === 'night') return { short: '🌙', title: reason }
    if (reason === 'too late') return { short: '🦟', title: reason }
    if (reason === 'near sunrise') return { short: '↑', title: reason }
    if (reason === 'near sunset') return { short: '↓', title: reason }

    return { short: '–', title: reason || 'Not rideable' }
}

function StatCard({
    label,
    value,
    sub,
}: {
    label: string
    value: string
    sub: string
}) {
    return (
        <div className="stat-card">
            <p className="eyebrow">{label}</p>
            <p className="stat-value">{value}</p>
            <p className="muted">{sub}</p>
        </div>
    )
}

function DayTempTooltip({
    feelsHigh,
    feelsLow,
    actualHigh,
    actualLow,
}: {
    feelsHigh: number
    feelsLow: number
    actualHigh: number
    actualLow: number
}) {
    const [visible, setVisible] = useState(false)
    const actualLabel = `Actual: ${actualHigh}° / ${actualLow}°`
    return (
        <span
            className={`day-temp-feels${visible ? ' tip-visible' : ''}`}
            data-actual={actualLabel}
            title={actualLabel}
            tabIndex={0}
            onTouchStart={() => setVisible(true)}
            onTouchEnd={() => setTimeout(() => setVisible(false), 1400)}
            onMouseLeave={() => setVisible(false)}
        >
            {feelsHigh}° / {feelsLow}°
        </span>
    )
}


function NumberField({
    label,
    value,
    step = 1,
    min,
    max,
    onChange,
}: {
    label: string
    value: number
    step?: number
    min?: number
    max?: number
    onChange: (value: number) => void
}) {
    const [localValue, setLocalValue] = useState<string>(String(value))
    const [isFocused, setIsFocused] = useState(false)

    // Sync from parent value only when not currently focused by the user
    useEffect(() => {
        if (!isFocused) {
            setLocalValue(String(value))
        }
    }, [value, isFocused])

    const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
        const valStr = e.target.value
        setLocalValue(valStr)

        const parsed = parseFloat(valStr)
        if (!isNaN(parsed) && isFinite(parsed)) {
            onChange(parsed)
        } else {
            // Send fallback value to parent to keep scoring functional,
            // but keep localValue as is (e.g. empty or minus sign) so user can continue typing
            onChange(0)
        }
    }

    const handleBlur = () => {
        setIsFocused(false)
        const parsed = parseFloat(localValue)
        if (isNaN(parsed) || !isFinite(parsed)) {
            onChange(0)
            setLocalValue('0')
        }
    }

    return (
        <label className="field">
            <span>{label}</span>
            <input
                type="number"
                inputMode="decimal"
                value={localValue}
                step={step}
                min={min}
                max={max}
                onChange={handleChange}
                onFocus={() => setIsFocused(true)}
                onBlur={handleBlur}
            />
        </label>
    )
}

function GlobalStyles() {
    return (
        <style jsx global>{`
            :root {
                color-scheme: light dark;
                --bg: #eef5fb;
                --line: rgba(35, 58, 84, 0.16);
                --text: #123047;
                --muted: #5a7187;
                --teal: #0f9e9a;
                --teal-strong: #087f7b;
                --danger: #b24141;
                --ideal-rgb: 52 120 255;
                --shadow: 0 12px 26px rgba(19, 44, 67, 0.12);
                --radius: 20px;
                --radius-sm: 14px;
                --space-1: 4px;
                --space-2: 8px;
                --space-3: 12px;
                --space-4: 16px;
                --space-5: 20px;
                --space-6: 24px;
                --space-8: 32px;
                --space-10: 40px;
            }
            @media (prefers-color-scheme: dark) {
                :root {
                    --bg: #101f2f;
                    --line: rgba(255, 255, 255, 0.12);
                    --text: #e9f2fb;
                    --muted: #b7c8d8;
                    --teal: #38c7bf;
                    --teal-strong: #2aa59f;
                    --danger: #ff9f9f;
                    --ideal-rgb: 92 165 255;
                    --shadow: 0 16px 34px rgba(0, 0, 0, 0.36);
                }
            }

            *,
            *::before,
            *::after {
                box-sizing: border-box;
            }

            html {
                -webkit-text-size-adjust: 100%;
                overflow-x: clip;
            }

            body {
                margin: 0;
                padding: 0;
                width: 100%;
                max-width: 100%;
                overflow-x: clip;
                background: linear-gradient(180deg, #f4f9fd 0%, #e8f1f8 100%);
                color: var(--text);
                font-family: Inter, ui-sans-serif, system-ui, -apple-system,
                    BlinkMacSystemFont, 'Segoe UI', sans-serif;
                min-height: 100vh;
            }
            @media (prefers-color-scheme: dark) {
                body {
                    background: linear-gradient(180deg, #132638 0%, #101f2f 100%);
                }
            }

            button,
            input {
                font: inherit;
            }
            button {
                border: 0;
                cursor: pointer;
            }
            input {
                width: 100%;
                max-width: 100%;
                border: 1px solid var(--line);
                background: rgba(255, 255, 255, 0.72);
                color: var(--text);
                border-radius: 14px;
                padding: 14px 16px;
            }
            input:focus-visible,
            button:focus-visible {
                outline: 2px solid var(--teal);
                outline-offset: 2px;
            }

            .app-shell {
                width: 100%;
                max-width: 760px;
                margin: 0 auto;
                padding: calc(env(safe-area-inset-top, 0px) + 20px) 16px
                    calc(env(safe-area-inset-bottom, 0px) + 32px);
                display: grid;
                grid-template-columns: minmax(0px, 1fr);
                min-width: 0px;
                max-width: 100%;
                gap: 16px;
                overflow-x: clip;
            }

            .app-shell > *,
            .stack-sm > *,
            .stack-md > *,
            .stack-lg > *,
            .grid > * {
                min-width: 0;
                max-width: 100%;
            }

            .hero-card,
            .panel,
            .stat-card,
            .window-card,
            .day-card,
            .hour-card,
            .sheet-panel {
                background: linear-gradient(
                    180deg,
                    rgba(255, 255, 255, 0.88),
                    rgba(255, 255, 255, 0.7)
                );
                border: 1px solid var(--line);
                border-radius: var(--radius);
                box-shadow: var(--shadow);
                max-width: 100%;
                overflow: hidden;
            }

            .window-card {
                position: relative;
            }
            .window-card::before {
                content: '';
                position: absolute;
                inset: 0;
                pointer-events: none;
                background: radial-gradient(
                        120% 140% at 0% 0%,
                        rgba(var(--win-rgb, 15 158 154), var(--win-a, 0)) 0%,
                        transparent 58%
                    ),
                    radial-gradient(
                        120% 140% at 100% 0%,
                        rgba(
                                var(--win-rgb, 15 158 154),
                                calc(var(--win-a, 0) * 0.55)
                            )
                            0%,
                        transparent 62%
                    );
            }
            .window-card > * {
                position: relative;
            }

            .best-badge {
                min-height: 18px;
                padding: 0 7px;
                border-radius: 999px;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                font-size: 0.68rem;
                font-weight: 750;
                letter-spacing: 0.02em;
                background: rgba(var(--win-rgb, 15 158 154), 0.2);
                color: var(--pill-text, #0b3b3a);
                border: 0;
            }

            .hero-card,
            .panel,
            .sheet-panel {
                padding: 18px;
            }
            .stat-card,
            .day-card,
            .hour-card {
                padding: 16px;
            }

            .window-card {
                padding: 10px;
                margin-bottom: 10px;
            }

            .hero-card {
                display: grid;
                gap: 16px;
            }
            .hero-card h1 {
                margin: 8px 0;
                font-size: clamp(2rem, 8vw, 3.25rem);
                line-height: 1;
            }
            .hero-copy {
                margin: 0;
                color: var(--muted);
                max-width: 36ch;
            }

            .eyebrow {
                margin: 0;
                font-size: 0.78rem;
                letter-spacing: 0.08em;
                text-transform: uppercase;
                color: var(--teal);
            }
            .muted {
                margin: 0;
                color: var(--muted);
            }
            .small {
                font-size: 0.86rem;
            }
            .smaller {
                font-size: 0.56rem;
            }
            .radiation {
                font-size: 1rem;
                position: relative;
                top: -1px;
                margin-right: 3px;
            }

            .row {
                display: flex;
                gap: 12px;
                max-width: 100%;
            }
            .space-between {
                justify-content: space-between;
            }
            .align-center {
                align-items: center;
            }
            .align-start {
                align-items: flex-start;
            }
            .wrap-gap {
                flex-wrap: wrap;
            }
            .button-row {
                display: flex;
                gap: 10px;
                flex-wrap: wrap;
            }
            .stack-sm {
                display: grid;
                grid-template-columns: minmax(0px, 1fr);
                gap: 10px;
            }
            .stack-md {
                display: grid;
                grid-template-columns: minmax(0px, 1fr);
                min-width: 0px;
                width: 100%;
                max-width: 100%;
                gap: 14px;
            }
            .stack-lg {
                display: grid;
                grid-template-columns: minmax(0px, 1fr);
                min-width: 0px;
                max-width: 100%;
                gap: 18px;
            }

            .stack-md,
            .panel.stack-lg {
                min-width: 0;
                grid-template-columns: minmax(0, 1fr);
            }

            .scroll-x-mobile {
                max-width: 100%;
                overflow-x: auto;
                -webkit-overflow-scrolling: touch;
                padding-bottom: 4px;
            }

            .primary-button,
            .ghost-button,
            .toggle-button {
                min-height: 46px;
                border-radius: 999px;
                padding: 0 16px;
            }
            .primary-button {
                background: var(--teal);
                color: white;
                font-weight: 700;
            }
            .ghost-button,
            .toggle-button {
                background: rgba(255, 255, 255, 0.64);
                color: var(--text);
                border: 1px solid var(--line);
            }

            .grid {
                display: grid;
                gap: 12px;
            }
            .two-up,
            .three-up,
            .tight {
                grid-template-columns: 1fr;
            }
            .stats-grid {
                display: grid;
                gap: 12px;
                grid-template-columns: repeat(2, minmax(0, 1fr));
            }
            @media (max-width: 360px) {
                .stats-grid {
                    grid-template-columns: 1fr;
                }
            }
            .stat-card {
                min-height: 128px;
                display: grid;
                gap: 8px;
            }
            .stat-value {
                margin: 0;
                font-size: 1.45rem;
                line-height: 1.15;
            }

            .field,
            .check-field {
                display: grid;
                gap: 8px;
            }
            .field span,
            .check-field span {
                color: var(--muted);
                font-size: 0.92rem;
            }
            .check-field {
                align-content: end;
                min-height: 100%;
            }
            .check-field input {
                width: 18px;
                height: 18px;
                margin: 0;
            }
            .check-field {
                grid-auto-flow: column;
                justify-content: start;
                align-items: center;
            }

            .error-box,
            .empty-box,
            .badge,
            .score-pill {
                border-radius: 999px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
            }
            .error-box,
            .empty-box {
                padding: 14px 16px;
                border: 1px solid var(--line);
                border-radius: 16px;
            }
            .error-box {
                color: var(--danger);
            }
            .empty-box {
                color: var(--muted);
            }
            .score-pill {
                min-width: 84px;
                min-height: 34px;
                padding: 0 12px;
                background: rgba(
                    var(--win-rgb, 15 158 154),
                    var(--pill-a, 0.18)
                );
                color: var(--pill-text, #0b3b3a);
                font-weight: 700;
            }
            .badge {
                min-height: 22px;
                padding: 0 8px;
                font-size: 0.72rem;
                letter-spacing: 0.02em;
                margin-top: auto;
                margin-bottom: 0;
            }
            .badge-good {
                background: transparent;
                color: var(--muted);
                font-weight: 600;
                min-height: 18px;
                padding: 0 4px;
                font-size: 0.62rem;
            }
            .badge-muted {
                background: rgba(255, 255, 255, 0.06);
                color: var(--muted);
            }
            @media (prefers-color-scheme: dark) {
                .score-pill {
                    background: rgba(
                        var(--win-rgb, 56 199 191),
                        var(--pill-a, 0.18)
                    );
                    color: var(--pill-text, #bff7f0);
                }
                .badge-good {
                    background: transparent;
                    color: rgba(233, 242, 251, 0.75);
                }
            }

            .date-group {
                display: block;
                width: 100%;
                max-width: 100%;
                min-width: 0px;
                box-sizing: border-box;
                overflow: hidden;
            }
            .date-group h3 {
                margin: 0 0 12px;
                font-size: 1rem;
            }
            .window-card strong,
            .day-card strong {
                font-size: 1rem;
            }
            .day-temp {
                margin: 10px 0 4px;
                font-size: 1.08rem;
            }
            .day-temp-feels {
                position: relative;
                cursor: help;
                display: inline-block;
            }
            .day-temp-feels::after {
                content: attr(data-actual);
                position: absolute;
                bottom: calc(100% + 6px);
                left: 50%;
                transform: translateX(-50%);
                background: rgba(30, 30, 40, 0.92);
                color: #e0e0e0;
                font-size: 0.78rem;
                padding: 4px 8px;
                border-radius: 6px;
                white-space: nowrap;
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.15s ease;
                z-index: 10;
            }
            .day-temp-feels:hover::after,
            .day-temp-feels:focus::after,
            .day-temp-feels.tip-visible::after {
                opacity: 1;
            }
            .hour-strip {
                width: 100%;
                min-width: 0px;
                overflow-x: auto;
                display: grid;
                grid-auto-flow: column;
                grid-auto-columns: 64px;
                max-width: 100%;
                box-sizing: border-box;
                overflow-y: hidden;
                flex-direction: row;
                flex-wrap: nowrap;
                gap: 8px;
                padding: 10px 10px 10px 10px;
                margin: 0 -10px;
                scroll-snap-type: x mandatory;
                -webkit-overflow-scrolling: touch;
                background: transparent;
            }
            .hour-strip > article {
                flex: 0 0 auto;
            }
            .hour-strip::-webkit-scrollbar {
                height: 6px;
            }
            .hour-strip::-webkit-scrollbar-track {
                background: rgba(255, 255, 255, 0.05);
                border-radius: 3px;
            }
            .hour-strip::-webkit-scrollbar-thumb {
                background: var(--line);
                border-radius: 3px;
            }
            .hour-card {
                min-height: 112px;
                display: grid;
                gap: 0px;
                grid-template-rows: 1.2rem 2em 1.5rem auto;
                align-content: start;
                scroll-snap-align: start;
                flex: 0 0 auto;
                width: 64px;
                padding: 8px 6px;
                text-align: center;
                position: relative;
                overflow: hidden;
                background: rgba(255, 255, 255, 0.9);
            }
            @media (prefers-color-scheme: dark) {
                .hour-card {
                    background: rgba(16, 31, 47, 0.55);
                }
            }
            .hour-card--good {
                border-color: var(--line);
                flex: 0 0 auto;
                width: 64px;
            }
            .hour-card--good::before {
                content: '';
                position: absolute;
                inset: 0;
                pointer-events: none;
                background: rgb(var(--ideal-rgb) / 1);
                opacity: calc(var(--ideal, 0) * 0.32);
            }
            .hour-card--good > * {
                position: relative;
            }
            .hour-card--best {
                border-color: var(--line);
            }
            .hour-time,
            .hour-temp,
            .hour-emoji {
                margin: 0;
            }
            .hour-time {
                color: var(--muted);
                font-size: 0.74rem;
                line-height: 1;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .hour-emoji {
                font-size: 1.15rem;
                line-height: 1;
                height: 1.6em;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .hour-temp {
                font-size: 1rem;
                font-weight: 700;
                line-height: 1;
                margin-top: 2px;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .hour-tail {
                margin-top: 12px;
                display: grid;
                grid-template-rows: 1.1rem 1.1rem auto;
                gap: 0;
                margin-left: .3rem;
                margin-right: .3rem;
                align-content: start;
            }
            .hour-tail .hour-meta {
                height: .5rem;
            }
            .hour-meta {
                margin: 0;
                color: var(--muted);
                font-size: 0.66rem;
                line-height: 1;
                height: 1.1rem;
                display: flex;
                align-items: center;
                justify-content: flex-start;
                text-align: left;
                padding-left: 2px;
                gap: 3px;
            }
            .hour-card--good .hour-meta,
            .hour-card--good .hour-time {
                color: rgba(18, 48, 71, 0.72);
            }
            @media (prefers-color-scheme: dark) {
                .hour-card--good .hour-meta,
                .hour-card--good .hour-time {
                    color: rgba(233, 242, 251, 0.8);
                }
            }

            .sheet {
                position: fixed;
                inset: 0;
                pointer-events: none;
                z-index: 100;
            }
            .sheet--open {
                pointer-events: auto;
            }
            .sheet-backdrop {
                position: absolute;
                inset: 0;
                background: rgba(0, 0, 0, 0.5);
                opacity: 0;
                transition: opacity 180ms ease;
            }
            .sheet-panel {
                position: absolute;
                inset: auto 0 0 0;
                max-height: min(88vh, 820px);
                border-bottom-left-radius: 0;
                border-bottom-right-radius: 0;
                transform: translateY(104%);
                transition: transform 220ms ease;
                display: grid;
                gap: 18px;
                background: #f6fbff;
                box-shadow: 0 -8px 32px rgba(0, 0, 0, 0.4);
            }
            @media (prefers-color-scheme: dark) {
                .sheet-panel {
                    background: #1a2c3f;
                }
            }
            .sheet--open .sheet-backdrop {
                opacity: 1;
            }
            .sheet--open .sheet-panel {
                transform: translateY(0);
            }
            .scroll-area {
                overflow-y: auto;
                padding-bottom: max(8px, env(safe-area-inset-bottom, 0px));
            }
            .settings-group {
                display: grid;
                gap: 12px;
            }
            .settings-group h3,
            .panel h2,
            .sheet-panel h2 {
                margin: 0;
            }

            @media (min-width: 640px) {
                .app-shell {
                    padding-left: 20px;
                    padding-right: 20px;
                }
                .hero-card {
                    grid-template-columns: 1fr auto;
                    align-items: end;
                }
                .stats-grid {
                    grid-template-columns: repeat(4, minmax(0, 1fr));
                }
                .two-up {
                    grid-template-columns: repeat(2, minmax(0, 1fr));
                }
                .three-up {
                    grid-template-columns: repeat(3, minmax(0, 1fr));
                }
                .sheet-panel {
                    inset: 24px 24px 24px auto;
                    width: min(560px, calc(100vw - 48px));
                    max-height: calc(100vh - 48px);
                    border-radius: 24px;
                    transform: translateX(104%);
                }
                .sheet--open .sheet-panel {
                    transform: translateX(0);
                }
            }

            .window-card--fallback {
                border-color: rgba(255, 133, 125, 0.2);
                background: linear-gradient(
                    180deg,
                    rgba(255, 133, 125, 0.05),
                    rgba(255, 255, 255, 0.03)
                );
            }
            .score-pill--fallback {
                background: rgba(255, 133, 125, 0.12);
                color: #ffa8a3;
            }
            .location-results {
                border: 1px solid var(--line);
                border-radius: 14px;
                overflow: hidden;
                background: rgba(255, 255, 255, 0.68);
            }
            .location-result {
                width: 100%;
                text-align: left;
                min-height: 44px;
                padding: 10px 12px;
                border-radius: 0;
                border: 0;
                border-top: 1px solid var(--line);
                background: transparent;
                color: var(--text);
            }
            .location-result:first-child {
                border-top: 0;
            }
            .location-result strong {
                display: block;
                font-size: 0.95rem;
            }
            .location-result span {
                color: var(--muted);
                font-size: 0.82rem;
            }
            .section-head {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 12px;
                flex-wrap: wrap;
            }
        `}</style>
    )
}

export default function Page() {
    const [location, setLocation] = useState<LocationState>(FORT_SASKATCHEWAN)
    const [draftLocation, setDraftLocation] =
        useState<LocationState>(FORT_SASKATCHEWAN)
    const [locationQuery, setLocationQuery] = useState(FORT_SASKATCHEWAN.label)
    const [locationResults, setLocationResults] = useState<GeocodeResult[]>([])
    const [locationSearchLoading, setLocationSearchLoading] = useState(false)
    const [locationSearchError, setLocationSearchError] = useState<string | null>(
        null
    )
    const [refreshToken, setRefreshToken] = useState(0)
    const [rules, setRules] = useState<RulesState>(
        applyRecommendedUvi(DEFAULT_RULES)
    )
    const [isLoaded, setIsLoaded] = useState(false)
    const [showActualTemp, setShowActualTemp] = useState(false)
    const [showBestRideTimesOnly, setShowBestRideTimesOnly] = useState(false)
    const [settingsOpen, setSettingsOpen] = useState(false)
    const { data, loading, error } = useWeather(location, refreshToken)

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const stored = localStorage.getItem('ride_weather_rules')
            if (stored) {
                try {
                    const parsed = JSON.parse(stored) as Partial<RulesState>
                    const merged: RulesState = {
                        ...DEFAULT_RULES,
                        ...parsed,
                        mosquito: {
                            ...DEFAULT_RULES.mosquito,
                            ...(parsed.mosquito ?? {}),
                        },
                    }
                    setRules(applyRecommendedUvi(merged))
                } catch (e) {
                    console.error('Failed to load rules from localStorage', e)
                }
            }
            setIsLoaded(true)
        }
    }, [])

    useEffect(() => {
        if (isLoaded && typeof window !== 'undefined') {
            localStorage.setItem('ride_weather_rules', JSON.stringify(rules))
        }
    }, [rules, isLoaded])

    useEffect(() => {
        setRules((previous) => applyRecommendedUvi(previous))
    }, [rules.rideDurationMin, rules.skinTypeNum, rules.autoRecommendedUvi])

    const hours = useMemo(() => {
        if (!data) return [] as HourPoint[]
        return computeHourPoints(data, rules)
    }, [data, rules])

    const windows = useMemo(() => buildRideWindows(hours), [hours])
    const hourlyByDate = useMemo(() => groupedByDate(hours), [hours])
    const byDate = useMemo(() => {
        const grouped = groupedByDate(windows)
        for (const date of Object.keys(hourlyByDate)) {
            if (!grouped[date] || grouped[date].length === 0) {
                const fallback = getFallbackWindowForDay(hourlyByDate[date])
                if (fallback) {
                    grouped[date] = [fallback]
                }
            }
        }
        return grouped
    }, [windows, hourlyByDate])
    const dateKeys = useMemo(
        () => Object.keys(hourlyByDate).sort(),
        [hourlyByDate]
    )
    const recommendation = recommendedUvi(rules.rideDurationMin, rules.skinTypeNum)
    const skinProfile =
        FITZPATRICK_SKIN_TYPES[rules.skinTypeNum] ?? FITZPATRICK_SKIN_TYPES[3]

    function patchRules(patch: Partial<RulesState>) {
        setRules((previous) => ({ ...previous, ...patch }))
    }

    function patchRange(
        key: 'feelsLike' | 'wind' | 'uvi' | 'rainChance',
        patch: Partial<RuleRange>
    ) {
        setRules((previous) => ({
            ...previous,
            [key]: {
                ...previous[key],
                ...patch,
            },
        }))
    }

    function useCurrentLocation() {
        if (!navigator.geolocation) return
        navigator.geolocation.getCurrentPosition((position) => {
            const next = {
                label: 'Current location',
                latitude: position.coords.latitude.toFixed(4),
                longitude: position.coords.longitude.toFixed(4),
            }
            setDraftLocation(next)
            setLocation(next)
            setLocationQuery(next.label)
            setLocationResults([])
        })
    }

    useEffect(() => {
        const term = locationQuery.trim()
        if (term.length < 2) {
            setLocationResults([])
            setLocationSearchLoading(false)
            setLocationSearchError(null)
            return
        }

        const controller = new AbortController()
        const timeout = setTimeout(async () => {
            try {
                setLocationSearchLoading(true)
                setLocationSearchError(null)
                const params = new URLSearchParams({
                    name: term,
                    count: '8',
                    language: 'en',
                    format: 'json',
                })
                const response = await fetch(
                    `https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`,
                    { signal: controller.signal }
                )
                if (!response.ok) {
                    throw new Error(`Location search failed: ${response.status}`)
                }
                const json = (await response.json()) as GeocodeResponse
                setLocationResults(json.results ?? [])
            } catch (err) {
                if ((err as Error).name === 'AbortError') return
                setLocationResults([])
                setLocationSearchError('Could not load place suggestions.')
            } finally {
                setLocationSearchLoading(false)
            }
        }, 260)

        return () => {
            clearTimeout(timeout)
            controller.abort()
        }
    }, [locationQuery])

    function selectLocation(result: GeocodeResult) {
        const labelParts = [result.name, result.admin1, result.country].filter(
            Boolean
        )
        const next = {
            label: labelParts.join(', '),
            latitude: result.latitude.toFixed(4),
            longitude: result.longitude.toFixed(4),
        }
        setDraftLocation(next)
        setLocation(next)
        setLocationQuery(next.label)
        setLocationResults([])
        setRefreshToken((value) => value + 1)
    }

    const current = data?.current
    const currentUvSafety = current
        ? evaluateUVSafety(current.uv_index, rules.rideDurationMin, rules.skinTypeNum)
        : null
    const currentDisplayTemp = current
        ? showActualTemp
            ? `${Math.round(current.temperature_2m)}°`
            : `${Math.round(current.apparent_temperature)}°`
        : '--'

    if (settingsOpen) {
        return (
            <>
                <ServiceWorkerRegister />
                <main className="app-shell">
                    <header className="hero-card">
                    <div>
                        <p className="eyebrow">Rules</p>
                        <h1>Ride comfort tuning</h1>
                        <p className="hero-copy">
                            Configure comfort rules, rain/dryness preferences,
                            and mosquito cutoffs.
                        </p>
                    </div>
                    <button
                        className="primary-button"
                        onClick={() => setSettingsOpen(false)}
                    >
                        Done
                    </button>
                </header>

                <section className="panel stack-lg">
                    <p className="eyebrow">Preferences</p>
                    <h2>Ride duration & UVI</h2>
                    <div className="grid two-up">
                        <NumberField
                            label="Ride duration (min)"
                            value={rules.rideDurationMin}
                            min={5}
                            max={240}
                            onChange={(value) =>
                                patchRules({ rideDurationMin: value || 0 })
                            }
                        />
                        <label className="field">
                            <span>Skin type (Fitzpatrick)</span>
                            <select
                                value={rules.skinTypeNum}
                                onChange={(event) =>
                                    patchRules({
                                        skinTypeNum:
                                            parseInt(event.target.value, 10) || 3,
                                    })
                                }
                            >
                                {Object.keys(FITZPATRICK_SKIN_TYPES).map((key) => {
                                    const typeNum = Number(key)
                                    const profile = FITZPATRICK_SKIN_TYPES[typeNum]
                                    return (
                                        <option key={typeNum} value={typeNum}>
                                            {profile.name}
                                        </option>
                                    )
                                })}
                            </select>
                        </label>
                        <label className="check-field">
                            <input
                                type="checkbox"
                                checked={rules.autoRecommendedUvi}
                                onChange={(event) =>
                                    patchRules({
                                        autoRecommendedUvi:
                                            event.target.checked,
                                    })
                                }
                            />
                            <span>Auto-update UVI from ride time</span>
                        </label>
                    </div>
                    <p className="muted small">
                        {skinProfile.name} ({skinProfile.description}) · Recommended
                        UVI max {recommendation.max}, ideal {recommendation.ideal}{' '}
                        for {rules.rideDurationMin} min.
                    </p>
                </section>

                <section className="panel stack-lg">
                    <p className="eyebrow">Thresholds</p>
                    <h2>Feels-like temperature</h2>
                    <div className="grid three-up">
                        <NumberField
                            label="Min °C"
                            value={rules.feelsLike.min}
                            onChange={(value) =>
                                patchRange('feelsLike', { min: value || 0 })
                            }
                        />
                        <NumberField
                            label="Ideal °C"
                            value={rules.feelsLike.ideal}
                            onChange={(value) =>
                                patchRange('feelsLike', { ideal: value || 0 })
                            }
                        />
                        <NumberField
                            label="Max °C"
                            value={rules.feelsLike.max}
                            onChange={(value) =>
                                patchRange('feelsLike', { max: value || 0 })
                            }
                        />
                    </div>
                </section>

                <section className="panel stack-lg">
                    <p className="eyebrow">Thresholds</p>
                    <h2>Wind speed</h2>
                    <div className="grid three-up">
                        <NumberField
                            label="Min km/h"
                            value={rules.wind.min}
                            onChange={(value) =>
                                patchRange('wind', { min: value || 0 })
                            }
                        />
                        <NumberField
                            label="Ideal km/h"
                            value={rules.wind.ideal}
                            onChange={(value) =>
                                patchRange('wind', { ideal: value || 0 })
                            }
                        />
                        <NumberField
                            label="Max km/h"
                            value={rules.wind.max}
                            onChange={(value) =>
                                patchRange('wind', { max: value || 0 })
                            }
                        />
                    </div>
                </section>

                <section className="panel stack-lg">
                    <p className="eyebrow">Thresholds</p>
                    <h2>UV index</h2>
                    <div className="grid three-up">
                        <NumberField
                            label="Min UVI"
                            step={0.1}
                            value={rules.uvi.min}
                            onChange={(value) =>
                                patchRange('uvi', { min: value || 0 })
                            }
                        />
                        <NumberField
                            label="Ideal UVI"
                            step={0.1}
                            value={rules.uvi.ideal}
                            onChange={(value) =>
                                patchRange('uvi', { ideal: value || 0 })
                            }
                        />
                        <NumberField
                            label="Max UVI"
                            step={0.1}
                            value={rules.uvi.max}
                            onChange={(value) =>
                                patchRange('uvi', { max: value || 0 })
                            }
                        />
                    </div>
                </section>

                <section className="panel stack-lg">
                    <p className="eyebrow">Safety</p>
                    <h2>Rain & Dryness</h2>
                    <div className="grid three-up">
                        <NumberField
                            label="Min %"
                            value={rules.rainChance.min}
                            onChange={(value) =>
                                patchRange('rainChance', { min: value || 0 })
                            }
                        />
                        <NumberField
                            label="Ideal %"
                            value={rules.rainChance.ideal}
                            onChange={(value) =>
                                patchRange('rainChance', { ideal: value || 0 })
                            }
                        />
                        <NumberField
                            label="Max %"
                            value={rules.rainChance.max}
                            onChange={(value) =>
                                patchRange('rainChance', { max: value || 0 })
                            }
                        />
                    </div>
                    <label className="check-field">
                        <input
                            type="checkbox"
                            checked={rules.requireDryness}
                            onChange={(event) =>
                                patchRules({
                                    requireDryness: event.target.checked,
                                })
                            }
                        />
                        <span>
                            Avoid all precipitation (rain, drizzle, snow)
                        </span>
                    </label>
                </section>

                <section className="panel stack-lg">
                    <p className="eyebrow">Safety</p>
                    <h2>Mosquito timing</h2>
                    <div className="grid three-up">
                        <NumberField
                            label="Latest ride hour"
                            value={rules.mosquito.latestRideHour}
                            min={0}
                            max={23}
                            onChange={(value) =>
                                setRules((previous) => ({
                                    ...previous,
                                    mosquito: {
                                        ...previous.mosquito,
                                        latestRideHour: value || 0,
                                    },
                                }))
                            }
                        />
                        <NumberField
                            label="Sunrise buffer min"
                            value={rules.mosquito.sunriseBufferMin}
                            onChange={(value) =>
                                setRules((previous) => ({
                                    ...previous,
                                    mosquito: {
                                        ...previous.mosquito,
                                        sunriseBufferMin: value || 0,
                                    },
                                }))
                            }
                        />
                        <NumberField
                            label="Sunset buffer min"
                            value={rules.mosquito.sunsetBufferMin}
                            onChange={(value) =>
                                setRules((previous) => ({
                                    ...previous,
                                    mosquito: {
                                        ...previous.mosquito,
                                        sunsetBufferMin: value || 0,
                                    },
                                }))
                            }
                        />
                    </div>
                    <p className="muted small">
                        Mosquito settings only gate hours. They do not
                        contribute to the ride score.
                    </p>
                </section>

                <div
                    className="row wrap-gap"
                    style={{ marginTop: '16px', justifyContent: 'center' }}
                >
                    <button
                        className="primary-button"
                        style={{ width: '100%', maxWidth: '320px' }}
                        onClick={() => setSettingsOpen(false)}
                    >
                        Done & Apply
                    </button>
                </div>
                </main>
                <GlobalStyles />
            </>
        )
    }

    return (
        <>
            <ServiceWorkerRegister />
            <main className="app-shell">
                <header className="hero-card">
                <div>
                    <p className="eyebrow">Ride Weather</p>
                    <h1>{location.label}</h1>
                    <p className="hero-copy">
                        {current
                            ? `${weatherLabel(current.weather_code)} · H:${Math.round(data?.daily.apparent_temperature_max[0] ?? current.apparent_temperature)}° L:${Math.round(data?.daily.apparent_temperature_min[0] ?? current.apparent_temperature)}° (feels like)`
                            : 'Checking latest forecast...'}
                    </p>
                </div>
                <button
                    className="ghost-button"
                    onClick={() => setSettingsOpen(true)}
                >
                    Tune rules
                </button>
            </header>

            <section className="panel stack-lg">
                <div className="row space-between align-start wrap-gap">
                    <div>
                        <p className="eyebrow">Location</p>
                        <h2>{location.label}</h2>
                        <p className="muted">
                            {location.latitude}, {location.longitude} (auto from
                            place search)
                        </p>
                    </div>
                    <div className="button-row wrap-gap">
                        <button
                            className="ghost-button"
                            onClick={useCurrentLocation}
                        >
                            Use my location
                        </button>
                        <button
                            className="primary-button"
                            onClick={() => {
                                setLocation(draftLocation)
                                setRefreshToken((value) => value + 1)
                            }}
                        >
                            Refresh weather
                        </button>
                    </div>
                </div>

                <div className="grid two-up">
                    <label className="field">
                        <span>Search city</span>
                        <input
                            value={locationQuery}
                            placeholder="Start typing city name"
                            onChange={(event) =>
                                setLocationQuery(event.target.value)
                            }
                        />
                    </label>
                    <p className="muted small">
                        Pick result from list. Coordinates handled automatically.
                    </p>
                </div>
                {locationSearchLoading ? (
                    <p className="muted small">Searching places...</p>
                ) : null}
                {locationSearchError ? (
                    <p className="error-box">{locationSearchError}</p>
                ) : null}
                {locationResults.length > 0 ? (
                    <div className="location-results">
                        {locationResults.map((result) => (
                            <button
                                className="location-result"
                                key={result.id}
                                onClick={() => selectLocation(result)}
                            >
                                <strong>{result.name}</strong>
                                <span>
                                    {[result.admin1, result.country]
                                        .filter(Boolean)
                                        .join(', ')}
                                </span>
                            </button>
                        ))}
                    </div>
                ) : null}
            </section>

            <section className="panel stack-lg">
                <div className="row space-between align-center wrap-gap">
                    <div>
                        <p className="eyebrow">Display mode</p>
                        <h2>Feels-like by default</h2>
                        <p className="muted">
                            Switch between feels-like and actual temperature
                            across the overview cards and hourly forecast.
                        </p>
                    </div>
                    <button
                        className="toggle-button"
                        onClick={() => setShowActualTemp((value) => !value)}
                    >
                        Showing {showActualTemp ? 'actual' : 'feels-like'} temp
                    </button>
                </div>
            </section>

            <section className="stats-grid">
                <StatCard
                    label="Current"
                    value={loading ? '…' : currentDisplayTemp}
                    sub={
                        showActualTemp
                            ? 'Actual temperature'
                            : 'Feels like temperature'
                    }
                />
                <StatCard
                    label="Sky"
                    value={
                        current
                            ? `${weatherEmoji(current.weather_code, current.is_day === 1)} ${weatherLabel(current.weather_code)}`
                            : '--'
                    }
                    sub="From Environment Canada"
                />
                <StatCard
                    label="Wind"
                    value={
                        current
                            ? `${Math.round(current.wind_speed_10m)} km/h`
                            : '--'
                    }
                    sub="10 m wind speed"
                />
                <StatCard
                    label="UVI"
                    value={current ? `${current.uv_index.toFixed(1)}` : '--'}
                    sub={
                        currentUvSafety
                            ? `${skinProfile.name} · ${currentUvSafety.status.toUpperCase()} · burn ~${currentUvSafety.minutesToBurn} min`
                            : `${skinProfile.name} · ride ${rules.rideDurationMin} min`
                    }
                />
            </section>

            <section className="panel stack-lg">
                <div className="section-head">
                    <div>
                    <p className="eyebrow">Forecast</p>
                    <h2>Next 48 hours</h2>
                    <p className="muted">
                        Duration {rules.rideDurationMin} min, {skinProfile.name},{' '}
                        recommended UVI max {recommendation.max}, mosquito cutoff{' '}
                        {formatHour(rules.mosquito.latestRideHour * 60)}.
                    </p>
                    </div>
                    <button
                        className="toggle-button"
                        onClick={() =>
                            setShowBestRideTimesOnly((value) => !value)
                        }
                    >
                        {showBestRideTimesOnly
                            ? 'Showing best ride times'
                            : 'Show only best ride times'}
                    </button>
                </div>
                {error ? <p className="error-box">{error}</p> : null}
                {!loading && windows.length === 0 ? (
                    <p className="empty-box">
                        No perfect windows. Using best available per day.
                    </p>
                ) : null}
                <div className="stack-md">
                    {dateKeys.map((date, dateIndex) => (
                        <div className="date-group" key={date}>
                            <h3>{prettyDate(date, dateIndex)}</h3>
                            <div className="stack-sm">
                                {(() => {
                                    const dayWindows = byDate[date] ?? []
                                    const scores = dayWindows.map((w) => w.score)
                                    const dayMin = scores.length
                                        ? Math.min(...scores)
                                        : 0
                                    const dayMax = scores.length
                                        ? Math.max(...scores)
                                        : 100

                                    const bestHourByWindow = (window: RideWindow) => {
                                        const dayHours = hourlyByDate[date] ?? []
                                        const within = dayHours.filter(
                                            (h) =>
                                                h.minutes >= window.start &&
                                                h.minutes < window.end
                                        )
                                        if (!within.length) return null

                                        return [...within].sort((a, b) => {
                                            if (b.score !== a.score)
                                                return b.score - a.score
                                            return (
                                                Math.abs(a.minutes - 720) -
                                                Math.abs(b.minutes - 720)
                                            )
                                        })[0]
                                    }

                                    return dayWindows.map((window, windowIndex) => {
                                        const t =
                                            dayMax === dayMin
                                                ? 1
                                                : (window.score - dayMin) /
                                                  (dayMax - dayMin)
                                        const winA = 0.06 + t * 0.18
                                        const borderA = 0.12 + t * 0.22
                                        const pillA = 0.10 + t * 0.26
                                        const bestHour = bestHourByWindow(window)

                                        return (
                                    <article
                                        className={`window-card ${window.isFallback ? 'window-card--fallback' : ''}`}
                                        key={`${date}-${windowIndex}`}
                                        style={
                                            window.isFallback
                                                ? undefined
                                                : ({
                                                          ['--win-a' as any]:
                                                              String(winA),
                                                          ['--win-border-a' as any]:
                                                              String(borderA),
                                                          ['--pill-a' as any]:
                                                              String(pillA),
                                                      } as CSSProperties)
                                        }
                                    >
                                        <div className="row space-between align-center wrap-gap">
                                            <strong>
                                                {formatHour(window.start)}–
                                                {formatHour(window.end)}
                                            </strong>
                                            {bestHour ? (
                                                <span
                                                    className="best-badge"
                                                    title="Highest-scoring hour inside this block"
                                                >
                                                    Best hour {formatHour(bestHour.minutes)}
                                                </span>
                                            ) : null}
                                            <span
                                                className={`score-pill ${window.isFallback ? 'score-pill--fallback' : ''}`}
                                            >
                                                {window.score}/100
                                            </span>
                                        </div>
                                    </article>
                                        )
                                    })
                                })()}
                            </div>
                            <div className="hour-strip">
                                {(() => {
                                    const dayWindows = byDate[date] ?? []
                                    const bestTimes = new Set(
                                        dayWindows
                                            .map((w) => {
                                                const dayHours =
                                                    hourlyByDate[date] ?? []
                                                const within = dayHours.filter(
                                                    (h) =>
                                                        h.minutes >= w.start &&
                                                        h.minutes < w.end
                                                )
                                                if (!within.length) return null
                                                const best = [...within].sort(
                                                    (a, b) => {
                                                        if (b.score !== a.score)
                                                            return (
                                                                b.score - a.score
                                                            )
                                                        return (
                                                            Math.abs(
                                                                a.minutes - 720
                                                            ) -
                                                            Math.abs(
                                                                b.minutes - 720
                                                            )
                                                        )
                                                    }
                                                )[0]
                                                return best?.time ?? null
                                            })
                                            .filter(Boolean) as string[]
                                    )

                                    const shownHours = (hourlyByDate[date] ?? []).filter(
                                        (hour) =>
                                            showBestRideTimesOnly ? hour.valid : true
                                    )
                                    const validShown = shownHours.filter((h) => h.valid)
                                    const hourMin = validShown.length
                                        ? Math.min(...validShown.map((h) => h.score))
                                        : 0
                                    const hourMax = validShown.length
                                        ? Math.max(...validShown.map((h) => h.score))
                                        : 100

                                    function hourIntensity(score: number) {
                                        if (hourMax === hourMin) return 1
                                        const raw =
                                            (score - hourMin) / (hourMax - hourMin)
                                        const clamped = Math.max(0, Math.min(1, raw))
                                        // Ease so “near best” stays near best visually
                                        return Math.pow(clamped, 0.65)
                                    }

                                    return shownHours
                                    .filter((hour) =>
                                        showBestRideTimesOnly ? hour.valid : true
                                    )
                                    .map((hour) => {
                                    const tempValue = showActualTemp
                                        ? hour.actualTemp
                                        : hour.feelsLike
                                    const isBestHour = bestTimes.has(hour.time)
                                    const intensity = hour.valid
                                        ? hourIntensity(hour.score)
                                        : 0
                                    const status = hourStatusLabel(hour)
                                    const statusTitle = isBestHour
                                        ? `Best hour in block · ${status.title}`
                                        : status.title
                                    return (
                                        <article
                                            className={`hour-card ${hour.valid ? 'hour-card--good' : ''} ${isBestHour ? 'hour-card--best' : ''}`}
                                            key={hour.time}
                                            style={
                                                hour.valid
                                                    ? ({
                                                          ['--ideal' as any]:
                                                              String(intensity),
                                                      } as CSSProperties)
                                                    : undefined
                                            }
                                        >
                                            <p className="hour-time">
                                                {formatHour(hour.minutes)}
                                            </p>
                                            <p className="hour-emoji">
                                                {weatherEmoji(
                                                    hour.weatherCode,
                                                    hour.isDay
                                                )}
                                            </p>
                                            <p className="hour-temp">
                                                {Math.round(tempValue)}°
                                            </p>
                                            <div className="hour-tail">
                                                {hour.uvi > 0 ? (
                                                    <p className="hour-meta">
                                                        <span className="radiation">
                                                            ☢︎
                                                        </span>
                                                        {' '}
                                                        {hour.uvi.toFixed(1)}
                                                    </p>
                                                ) : (
                                                    <p className="hour-meta">
                                                        &nbsp;
                                                    </p>
                                                )}
                                                <p className="hour-meta">
                                                    💨 {Math.round(hour.wind)}
                                                    {/* <span className="smaller">km/h</span> */}
                                                </p>
                                                <p
                                                    className={`badge ${hour.valid ? 'badge-good' : 'badge-muted'}`}
                                                    title={statusTitle}
                                                >
                                                    {status.short}
                                                </p>
                                            </div>
                                        </article>
                                    )
                                })
                                })()}
                                {showBestRideTimesOnly &&
                                !hourlyByDate[date].some((hour) => hour.valid) ? (
                                    <p className="muted small">
                                        No rideable hours in this day.
                                    </p>
                                ) : null}
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            <section className="panel stack-lg">
                <div>
                    <p className="eyebrow">Daily glance</p>
                    <h2>Simple weather overview</h2>
                    <p className="muted">
                        A compact weather app view so it stays useful even when
                        you are not deciding about a ride.
                    </p>
                </div>
                <div className="grid two-up">
                    {data?.daily.time.map((date, index) => (
                        <article className="day-card" key={date}>
                            <div className="row space-between align-center">
                                <strong>{prettyDate(date, index)}</strong>
                                <span>
                                    {weatherEmoji(
                                        data.daily.weather_code[index],
                                        true
                                    )}
                                </span>
                            </div>
                            <p className="muted">
                                {weatherLabel(data.daily.weather_code[index])}
                            </p>
                            <p className="day-temp">
                                <DayTempTooltip
                                    feelsHigh={Math.round(data.daily.apparent_temperature_max[index])}
                                    feelsLow={Math.round(data.daily.apparent_temperature_min[index])}
                                    actualHigh={Math.round(data.daily.temperature_2m_max[index])}
                                    actualLow={Math.round(data.daily.temperature_2m_min[index])}
                                />
                            </p>
                            <p className="muted small">
                                Sunrise{' '}
                                {formatHour(
                                    minutesFromIso(data.daily.sunrise[index])
                                )}{' '}
                                · Sunset{' '}
                                {formatHour(
                                    minutesFromIso(data.daily.sunset[index])
                                )}
                            </p>
                        </article>
                    ))}
                </div>
                </section>
            </main>
            <GlobalStyles />
        </>
    )
}
