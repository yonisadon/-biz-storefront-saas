import type { MetadataRoute } from 'next';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

const TOKEN_RE = /^[A-Za-z0-9_-]{43,128}$/;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  if (!TOKEN_RE.test(token)) notFound();

  // Keep the existing installable management PWA without fetching private
  // business or gallery data when the browser requests its manifest.
  const startUrl = '/manage/' + token;
  const manifest: MetadataRoute.Manifest = {
    id: startUrl,
    name: 'ניהול BTime',
    short_name: 'BTime',
    description: 'אזור הניהול של BTime',
    lang: 'he',
    dir: 'rtl',
    start_url: startUrl,
    scope: startUrl,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#17324d',
    icons: [
      { src: '/pwa-192.svg', sizes: '192x192', type: 'image/svg+xml', purpose: 'any' },
      { src: '/pwa-512.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
    ],
  };

  return Response.json(manifest, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
