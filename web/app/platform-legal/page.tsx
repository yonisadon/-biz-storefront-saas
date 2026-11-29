import type { Metadata } from 'next';
import PlatformLegalContent from '@/components/PlatformLegalContent';

export const metadata: Metadata = {
  title: 'תנאי שימוש, פרטיות ונגישות | BTime',
  description: 'מסמכי הפלטפורמה של BTime לבעלי עסקים ולמשתמשים.',
  robots: { index: false },
};

export default function PlatformLegalPage() {
  return <PlatformLegalContent />;
}
