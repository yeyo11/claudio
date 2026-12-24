import { searchIndex } from '@/api/spec.ts';

/** The reference's search index, written once at build time as a static file */
export const dynamic = 'force-static';

export function GET() {
  return Response.json(searchIndex());
}
