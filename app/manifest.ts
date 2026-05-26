import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Ride Weather',
    short_name: 'RideWeather',
    description:
      'Weather-first cycling app with configurable ride comfort rules, safe ride windows, and installable PWA support.',
    start_url: '/',
    display: 'standalone',
    background_color: '#081412',
    theme_color: '#0d9488',
    orientation: 'portrait',
    icons: [
      {
        src: '/icon-192.svg',
        sizes: '192x192',
        type: 'image/svg+xml',
        purpose: 'any maskable' as any
      },
      {
        src: '/icon-512.svg',
        sizes: '512x512',
        type: 'image/svg+xml',
        purpose: 'any maskable' as any
      }
    ]
  };
}
