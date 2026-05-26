'use client'

import { useEffect, useMemo, useState } from 'react'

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

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
}

function recommendedUvi(durationMin: number) {
    if (durationMin <= 20) return { max: 6, ideal: 3 }
    if (durationMin <= 30) return { max: 5, ideal: 3 }
    if (durationMin <= 45) return { max: 4, ideal: 2.5 }
    if (durationMin <= 60) return { max: 3, ideal: 2 }
    return { max: 2, ideal: 1.5 }
}

function applyRecommendedUvi(base: RulesState): RulesState {
    if (!base.autoRecommendedUvi) return base
    const recommendation = recommendedUvi(base.rideDurationMin)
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
    const suffix = hours >= 12 ? 'PM' : 'AM'
    hours = hours % 12 || 12
    return `${hours}:${String(mins).padStart(2, '0')} ${suffix}`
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
        0: 'Clear',
        1: 'Mostly clear',
        2: 'Partly cloudy',
        3: 'Overcast',
        45: 'Fog',
        48: 'Rime fog',
        51: 'Light drizzle',
        53: 'Drizzle',
        55: 'Dense drizzle',
        61: 'Light rain',
        63: 'Rain',
        65: 'Heavy rain',
        71: 'Light snow',
        73: 'Snow',
        75: 'Heavy snow',
        80: 'Rain showers',
        81: 'Showers',
        82: 'Heavy showers',
        95: 'Thunderstorm',
    }
    return map[code] ?? 'Mixed weather'
}

function weatherEmoji(code: number, isDay: boolean) {
    if (code === 0) return isDay ? '☀️' : '🌙'
    if ([1, 2].includes(code)) return isDay ? '⛅' : '☁️'
    if ([3, 45, 48].includes(code)) return '☁️'
    if ([51, 53, 55, 61, 63, 65, 80, 81, 82].includes(code)) return '🌧️'
    if ([71, 73, 75].includes(code)) return '❄️'
    if (code === 95) return '⛈️'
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
        if (feelsLike < rules.feelsLike.min || feelsLike > rules.feelsLike.max)
            reasons.push('feels-like out of range')
        if (wind < rules.wind.min || wind > rules.wind.max)
            reasons.push('wind out of range')
        if (uvi < rules.uvi.min || uvi > rules.uvi.max)
            reasons.push('uv out of range')
        const isWet = [
            51, 53, 55, 61, 63, 65, 71, 73, 75, 80, 81, 82, 95,
        ].includes(weatherCode)
        if (rules.requireDryness && isWet) reasons.push('precipitation')

        const drynessScore = isWet ? 0 : 1

        const score01 =
            normalizeToIdeal(feelsLike, rules.feelsLike) * 0.35 +
            normalizeToIdeal(wind, rules.wind) * 0.15 +
            normalizeToIdeal(uvi, rules.uvi) * 0.15 +
            normalizeToIdeal(rainChance, rules.rainChance) * 0.15 +
            drynessScore * 0.2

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

function useWeather(location: LocationState) {
    const [data, setData] = useState<ApiResponse | null>(null)
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        const params = new URLSearchParams({
            latitude: location.latitude,
            longitude: location.longitude,
            current:
                'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,uv_index,relative_humidity_2m,is_day',
            hourly: 'temperature_2m,apparent_temperature,wind_speed_10m,uv_index,precipitation_probability,relative_humidity_2m,is_day,weather_code',
            daily: 'sunrise,sunset,weather_code,temperature_2m_max,temperature_2m_min',
            forecast_hours: '48',
            timezone: 'auto',
        })

        async function run() {
            try {
                setLoading(true)
                setError(null)
                const response = await fetch(
                    `https://api.open-meteo.com/v1/forecast?${params.toString()}`,
                    {
                        signal: controller.signal,
                    }
                )
                if (!response.ok)
                    throw new Error(
                        `Weather request failed: ${response.status}`
                    )
                const json = (await response.json()) as ApiResponse
                setData(json)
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
    }, [location.latitude, location.longitude])

    return { data, loading, error }
}

function groupedByDate<T extends { date: string }>(items: T[]) {
    return items.reduce<Record<string, T[]>>((acc, item) => {
        acc[item.date] ??= []
        acc[item.date].push(item)
        return acc
    }, {})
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

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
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

export default function Page() {
    const [location, setLocation] = useState<LocationState>(FORT_SASKATCHEWAN)
    const [draftLocation, setDraftLocation] =
        useState<LocationState>(FORT_SASKATCHEWAN)
    const [rules, setRules] = useState<RulesState>(
        applyRecommendedUvi(DEFAULT_RULES)
    )
    const [isLoaded, setIsLoaded] = useState(false)
    const [showActualTemp, setShowActualTemp] = useState(false)
    const [settingsOpen, setSettingsOpen] = useState(false)
    const { data, loading, error } = useWeather(location)

    useEffect(() => {
        if (typeof window !== 'undefined') {
            const stored = localStorage.getItem('ride_weather_rules')
            if (stored) {
                try {
                    setRules(JSON.parse(stored))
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
    }, [rules.rideDurationMin, rules.autoRecommendedUvi])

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
    const recommendation = recommendedUvi(rules.rideDurationMin)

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
        })
    }

    const current = data?.current
    const currentDisplayTemp = current
        ? showActualTemp
            ? `${Math.round(current.temperature_2m)}°`
            : `${Math.round(current.apparent_temperature)}°`
        : '--'

    if (settingsOpen) {
        return (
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
                        Recommended UVI max {recommendation.max}, ideal{' '}
                        {recommendation.ideal} for a {rules.rideDurationMin}
                        -minute ride.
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
        )
    }

    return (
        <main className="app-shell">
            <header className="hero-card">
                <div>
                    <p className="eyebrow">Ride Weather</p>
                    <h1>Weather first. Ride safe.</h1>
                    <p className="hero-copy">
                        Mobile-first weather and cycling windows with
                        configurable comfort rules, mosquito cutoffs, and a
                        feels-like default.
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
                            {location.latitude}, {location.longitude}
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
                            onClick={() => setLocation(draftLocation)}
                        >
                            Refresh weather
                        </button>
                    </div>
                </div>

                <div className="grid two-up">
                    <label className="field">
                        <span>Place label</span>
                        <input
                            value={draftLocation.label}
                            onChange={(event) =>
                                setDraftLocation((prev) => ({
                                    ...prev,
                                    label: event.target.value,
                                }))
                            }
                        />
                    </label>
                    <div className="grid two-up tight">
                        <label className="field">
                            <span>Latitude</span>
                            <input
                                value={draftLocation.latitude}
                                onChange={(event) =>
                                    setDraftLocation((prev) => ({
                                        ...prev,
                                        latitude: event.target.value,
                                    }))
                                }
                            />
                        </label>
                        <label className="field">
                            <span>Longitude</span>
                            <input
                                value={draftLocation.longitude}
                                onChange={(event) =>
                                    setDraftLocation((prev) => ({
                                        ...prev,
                                        longitude: event.target.value,
                                    }))
                                }
                            />
                        </label>
                    </div>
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
                    sub="From Open-Meteo"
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
                    sub={`Ride max ${rules.uvi.max}`}
                />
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

            <section className="panel stack-lg">
                <div>
                    <p className="eyebrow">Ride windows</p>
                    <h2>Best times to ride</h2>
                    <p className="muted">
                        Duration {rules.rideDurationMin} min, recommended UVI
                        max {recommendation.max}, mosquito cutoff{' '}
                        {formatHour(rules.mosquito.latestRideHour * 60)}.
                    </p>
                </div>

                {error ? <p className="error-box">{error}</p> : null}
                {!loading && windows.length === 0 ? (
                    <p className="empty-box">
                        No perfect ride windows matched the comfort rules.
                        Showing the best available times below.
                    </p>
                ) : null}

                <div className="stack-md">
                    {Object.keys(byDate)
                        .sort()
                        .map((date, index) => (
                            <div className="date-group" key={date}>
                                <h3>{prettyDate(date, index)}</h3>
                                <div className="stack-sm">
                                    {byDate[date].map((window, windowIndex) => (
                                        <article
                                            className={`window-card ${window.isFallback ? 'window-card--fallback' : ''}`}
                                            key={`${date}-${windowIndex}`}
                                        >
                                            <div className="row space-between align-center wrap-gap">
                                                <strong>
                                                    {formatHour(window.start)}–
                                                    {formatHour(window.end)}
                                                    {window.isFallback && (
                                                        <span
                                                            className="badge badge-muted"
                                                            style={{
                                                                marginLeft:
                                                                    '8px',
                                                                display:
                                                                    'inline-flex',
                                                                verticalAlign:
                                                                    'middle',
                                                                height: '24px',
                                                                minHeight:
                                                                    'auto',
                                                            }}
                                                        >
                                                            Best available
                                                        </span>
                                                    )}
                                                </strong>
                                                <span
                                                    className={`score-pill ${window.isFallback ? 'score-pill--fallback' : ''}`}
                                                >
                                                    {window.score}/100
                                                </span>
                                            </div>
                                            <p className="muted">
                                                Feels like{' '}
                                                {window.feelsMin.toFixed(1)}–
                                                {window.feelsMax.toFixed(1)}° ·
                                                wind {window.windMin.toFixed(1)}
                                                –{window.windMax.toFixed(1)}{' '}
                                                km/h · UVI{' '}
                                                {window.uviMin.toFixed(1)}–
                                                {window.uviMax.toFixed(1)} ·
                                                rain {window.rainMin.toFixed(0)}
                                                –{window.rainMax.toFixed(0)}%
                                            </p>
                                        </article>
                                    ))}
                                </div>
                            </div>
                        ))}
                </div>
            </section>

            <section className="panel stack-lg">
                <div>
                    <p className="eyebrow">Forecast</p>
                    <h2>Next 48 hours</h2>
                    <p className="muted">
                        Each hour shows the default display temperature,
                        conditions, and whether that hour passes the ride rules.
                    </p>
                </div>
                <div className="stack-md">
                    {dateKeys.map((date, dateIndex) => (
                        <div className="date-group" key={date}>
                            <h3>{prettyDate(date, dateIndex)}</h3>
                            <div className="hour-strip">
                                {hourlyByDate[date].map((hour) => {
                                    const tempValue = showActualTemp
                                        ? hour.actualTemp
                                        : hour.feelsLike
                                    return (
                                        <article
                                            className={`hour-card ${hour.valid ? 'hour-card--good' : ''}`}
                                            key={hour.time}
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
                                            <p className="muted small">
                                                {weatherLabel(hour.weatherCode)}
                                            </p>
                                            <p className="muted small">
                                                UVI {hour.uvi.toFixed(1)} · Wind{' '}
                                                {Math.round(hour.wind)}
                                            </p>
                                            <p
                                                className={`badge ${hour.valid ? 'badge-good' : 'badge-muted'}`}
                                            >
                                                {hour.valid
                                                    ? 'Rideable'
                                                    : hour.reasons[0]}
                                            </p>
                                        </article>
                                    )
                                })}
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
                                {Math.round(
                                    data.daily.temperature_2m_max[index]
                                )}
                                ° /{' '}
                                {Math.round(
                                    data.daily.temperature_2m_min[index]
                                )}
                                ° actual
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
    )
}
