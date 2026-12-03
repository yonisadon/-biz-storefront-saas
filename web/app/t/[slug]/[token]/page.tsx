import { notFound, redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function ShortCustomerAppointmentPage({ params }: { params: Promise<{ slug: string; token: string }> }) {
  const { slug, token } = await params;
  if (!/^[A-Za-z0-9_-]{16}$/.test(token)) notFound();
  redirect('/biz/' + encodeURIComponent(slug) + '?manage=' + encodeURIComponent(token));
}
