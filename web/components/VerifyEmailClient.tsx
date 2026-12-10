'use client';

import { useState } from 'react';
import Link from 'next/link';
import { sameOriginManagementPath } from '@/lib/managementUrl';
import { PlatformLanguageSwitcher, usePlatformLanguage } from '@/components/PlatformLanguageProvider';

export default function VerifyEmailClient({ token }: { token: string }) {
  const { t, language } = usePlatformLanguage();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  async function verify() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(t('verifyInvalid'));
      setDone(true);
      const meResponse = await fetch('/api/auth/me', {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Cache-Control': 'no-cache' },
      });
      const meData = await meResponse.json().catch(() => null);
      if (meResponse.ok && meData?.user?.role === 'super_admin') {
        window.location.assign('/platform-admin');
        return;
      }
      if (meResponse.ok && meData?.user?.business_id) {
        const linkResponse = await fetch('/api/auth/management-link', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
        });
        const linkData = await linkResponse.json().catch(() => null);
        if (linkResponse.ok && linkData?.management_url) {
          const managementPath = sameOriginManagementPath(linkData.management_url);
          if (!managementPath) throw new Error(t('invalidManagementLink'));
          window.location.assign(managementPath);
          return;
        }
        if (linkData?.error === 'management_link_association_required') {
          window.location.assign('/account?managementLinkRecovery=1');
          return;
        }
      }
      window.location.assign('/account');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('verifyFailed'));
    } finally {
      setLoading(false);
    }
  }

  return <main dir={language === "he" ? "rtl" : "ltr"} className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-10 text-slate-900">
    <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-7 text-center shadow-sm">
      <div className="flex items-center justify-between"><p className="text-sm font-semibold text-[#17365d]">BTime</p><PlatformLanguageSwitcher /></div>
      <h1 className="mt-4 text-2xl font-bold">{t('verifyTitle')}</h1>
      {done ? <p className="mt-3 text-sm text-slate-600">{t('verifiedSuccess')}</p> : <>
        <p className="mt-3 text-sm leading-6 text-slate-600">{t('verifyIntro')}</p>
        {error && <p role="alert" className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        <button type="button" disabled={loading || !token} onClick={verify}
          className="mt-5 w-full rounded-xl bg-slate-900 px-4 py-3 font-semibold text-white disabled:opacity-50">
          {loading ? t('verifying') : t('verifyAction')}
        </button>
      </>}
      {!token && <p className="mt-4 text-sm text-red-700">{t('verifyMissing')}</p>}
      <Link href="/login" className="mt-5 inline-block text-sm font-semibold text-blue-700">{t('backToLogin')}</Link>
    </section>
  </main>;
}
