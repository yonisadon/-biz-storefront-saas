import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Dashboard from '@/components/manage/Dashboard';

export const dynamic = 'force-dynamic';

const TOKEN_RE = /^[A-Za-z0-9_-]{43,128}$/;

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return {
    title: 'ניהול BTime',
    description: 'אזור הניהול הפרטי של BTime',
    applicationName: 'BTime',
    manifest: TOKEN_RE.test(token) ? `/manage/${token}/manifest.webmanifest` : undefined,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function ManagePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN_RE.test(token)) notFound();

  // Do not contact the backend on entry. The dashboard fetches business data
  // only after the seller opens a management tab or the navigation menu.
  const publicBaseUrl = (process.env.PUBLIC_BASE_URL || 'https://biz-storefront-saas.vercel.app').replace(/\/+$/, '');
  return <Dashboard token={token} publicBaseUrl={publicBaseUrl} />;
}
