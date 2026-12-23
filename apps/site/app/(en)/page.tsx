import { homeMetadata } from '@/Document.tsx';
import { Home } from '@/home/Home.tsx';

export const metadata = homeMetadata('en');

export default function Page() {
  return <Home locale="en" />;
}
