import type { ReactNode } from 'react';
import type { Lang } from '@/lib/data.ts';
import { CabinetBar } from '@/components/CabinetBar.tsx';
import { CabinetMenu } from '@/components/CabinetMenu.tsx';

export default async function SupplierLayout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  return (
    <>
      <CabinetBar lang={lang as Lang} role="supplier" />
      <div className="cabinet-grid">
        <CabinetMenu lang={lang as Lang} role="supplier" />
        <div className="cabinet-body">{children}</div>
      </div>
    </>
  );
}
