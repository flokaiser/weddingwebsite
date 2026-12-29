import { cache } from 'react';
import { cookies } from 'next/headers';
import { ADMIN_COOKIE, verifyAdminToken } from '@/lib/auth';
import pool from '@/lib/db';

async function getIsAdmin(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    return (await verifyAdminToken(cookieStore.get(ADMIN_COOKIE)?.value)) !== null;
  } catch {
    return false;
  }
}

// The layout, home page and legacy About redirect share one request-local
// decision. URL fragments such as #about never reach the middleware.
export const pageVisibility = cache(async () => {
    const isAdmin = await getIsAdmin();
    const hiddenPaths: string[] = [];
    if (!isAdmin) {
        try {
            const result = await pool.query<{ page_path: string }>(
                'SELECT page_path FROM wip_toggles WHERE is_hidden = true',
            );
            hiddenPaths.push(...result.rows.map(row => row.page_path));
        } catch (error) {
            // Keep the rest of the site usable without publishing the introduction.
            console.error('Could not read page visibility', error);
            hiddenPaths.push('/about');
        }
    }
    return { isAdmin, hiddenPaths };
});
