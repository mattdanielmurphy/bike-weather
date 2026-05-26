# Ride Weather

Mobile-first Next.js weather app for Vercel with:
- Open-Meteo forecast data
- Feels-like temperature as the default display mode
- Configurable ride rules for feels-like temp, wind, UV, rain, and mosquito timing
- Automatic recommended UV thresholds based on ride duration
- Ride window grouping by day
- Basic PWA support via manifest and service worker

## Run locally

```bash
npm install
npm run dev
```

## Deploy to Vercel

1. Push this folder to a Git repository.
2. Import the repo into Vercel.
3. Deploy with the default Next.js settings.

## Notes

- Default location is Fort Saskatchewan.
- Users can switch to browser geolocation or manually enter latitude and longitude.
- The app uses Open-Meteo directly from the client, and the service worker caches forecast responses for better repeat loads.
