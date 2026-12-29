import { pageVisibility } from '@/lib/pageVisibility';
import { redirect } from 'next/navigation';

// About content has moved to the home page — scroll to #about
export default async function AboutPage() {
    const { hiddenPaths } = await pageVisibility();
    redirect(hiddenPaths.includes('/about') ? '/' : '/#about');
}
