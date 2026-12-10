import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import Dashboard from '@/components/manage/Dashboard';
import AccountAuthForm from '@/components/AccountAuthForm';
import type { ManageBusiness } from '@/lib/types';

export const dynamic = 'force-dynamic';

const TOKEN_RE = /^[A-Za-z0-9_-]{43,128}$/;

function pwaIconUrl(url: string, size: number): string {
  return url.replace(/\.jpg(?:\?.*)?$/, '.icon-' + size + '.png');
}

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'ניהול BTime',
    description: 'אזור הניהול הפרטי של BTime',
    applicationName: 'BTime',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function ManagePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN_RE.test(token)) notFound();

  const incomingHeaders = await headers();
  const xff = incomingHeaders.get('x-forwarded-for');
  const cookie = incomingHeaders.get('cookie');
  const forwardedHeaders: Record<string, string> = {};
  if (xff) forwardedHeaders['x-forwarded-for'] = xff;
  if (cookie) forwardedHeaders.cookie = cookie;
  const get = async <T,>(sub: string): Promise<T | null> => {
    const res = await fetch(`${process.env.API_URL}/api/manage/${token}/${sub}`, {
      cache: 'no-store',
      headers: forwardedHeaders,
    });
    if (res.status === 404) return null;
    if (res.status === 401) throw new Error('management_login_required');
    if (!res.ok) throw new Error(`backend ${res.status}`);
    return res.json() as Promise<T>;
  };

  let biz: ManageBusiness | null;
  try {
    biz = await get<ManageBusiness>('business');
  } catch (error) {
    if (error instanceof Error && error.message === 'management_login_required') {
      return <AccountAuthForm mode="login" returnTo={`/manage/${token}`} />;
    }
    throw error;
  }
  if (!biz) notFound();

  // Render the management shell after loading only the business profile.
  // CRM, calendar, waitlist and other panel data are loaded when their tabs are opened.
  const publicBaseUrl = (process.env.PUBLIC_BASE_URL || 'https://biz-storefront-saas.vercel.app').replace(/\/+$/, '');
  return <Dashboard token={token} initialBusiness={biz} publicBaseUrl={publicBaseUrl} />;
}
