# Ride Weather PWA Context

## Core Architecture
- Next.js application with a single-page layout in `app/page.tsx`.
- Comfort rules for cycling, including temperature, wind speed, UV index, and rain chance.
- Weather data fetched from Environment Canada's OGC API (with fallback matching closest Canadian weather station).
- Configurable settings panel slide-out sheet.

## Rules & Scoring
- Users can tune comfort rules (duration, feels-like, wind, UV, rain chance, mosquito timing).
- Rides are evaluated hourly, with a computed score and a list of invalid reasons.
- Contiguous valid hours are grouped into ride windows.
