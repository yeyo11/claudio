import type { ReactNode } from 'react';
import { Document } from '@/Document.tsx';

export default function Layout({ children }: { children: ReactNode }) {
  return <Document locale="en">{children}</Document>;
}
