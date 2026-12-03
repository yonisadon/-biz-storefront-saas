import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCtx } from '@/lib/api';
import CustomerAppointmentManager from '@/components/CustomerAppointmentManager';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'ניהול תור | BTime',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function CustomerAppointmentPage({ params }: { params: Promise<{ slug: string; token: string }> }) {
  const { slug, token } = await params;
  if (!/^[A-Za-z0-9_-]{16}$/.test(token)) notFound();
  const ctx = await getCtx(slug);
  return <CustomerAppointmentManager apiBase={ctx.path} token={token} businessSlug={slug} />;
}
