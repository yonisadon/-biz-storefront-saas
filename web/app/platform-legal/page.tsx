import type { Metadata } from 'next';
import PlatformLegalBackLink from '@/components/PlatformLegalBackLink';
import { PLATFORM_LEGAL_SECTIONS as sections } from '@/lib/platformLegalDefaults';

export const metadata: Metadata = {
  title: 'תנאי שימוש, פרטיות ונגישות | BTime',
  description: 'טיוטת מסמכי הפלטפורמה של BTime לבעלי עסקים ולמשתמשים.',
  robots: { index: false },
};



export default function PlatformLegalPage() {
  return <main dir="rtl" className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900">
    <div className="mx-auto max-w-3xl">
      <PlatformLegalBackLink />
      <header className="mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-sm font-semibold text-blue-700">BTime</p>
        <h1 className="mt-2 text-3xl font-bold">תנאי שימוש, פרטיות ונגישות</h1>
        <p className="mt-3 text-sm leading-6 text-slate-600">טיוטת מסמכי הפלטפורמה. יש להשלים אימות ספקים, תקופות שמירה וסקירה משפטית לפני פרסום מחייב.</p>
        <p className="mt-2 text-xs text-slate-500">עדכון: 18.11.2026</p>
        <nav aria-label="ניווט במסמכים" className="mt-4 flex flex-wrap gap-2">
          {sections.map((section) => <a key={section.id} href={`#${section.id}`} className="rounded-full border border-slate-300 px-3 py-2 text-sm font-semibold">{section.title}</a>)}
        </nav>
      </header>
      <div className="mt-4 space-y-4">
        {sections.map((section) => <section key={section.id} id={section.id} className="scroll-mt-5 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-xl font-bold">{section.title}</h2>
          <div className="mt-4 space-y-3 text-sm leading-7 text-slate-700">{section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
        </section>)}
      </div>
    </div>
  </main>;
}
