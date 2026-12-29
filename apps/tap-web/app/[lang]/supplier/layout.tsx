import type { ReactNode } from 'react';
import type { Lang } from '@/lib/data.ts';
import { CabinetSide } from '@/components/CabinetSide.tsx';

export default async function SupplierLayout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  const { lang } = await params;
  return (
    <>
      <CabinetSide lang={lang as Lang} role="supplier" />
      <div className="cabinet-body">{children}</div>
    </>
  );
}
