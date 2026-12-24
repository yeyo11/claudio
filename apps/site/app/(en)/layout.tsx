import type { ReactNode } from 'react';
import { Document } from '@/Document.tsx';
import { Shell } from '@/shell/Shell.tsx';

/** The root of every English page: its own <html lang>, as a static export cannot route by language */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <Document locale="en">
      <Shell locale="en">{children}</Shell>
    </Document>
  );
}
