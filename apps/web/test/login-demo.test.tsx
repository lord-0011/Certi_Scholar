import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/login',
}));

// The shortcut list is read from the build environment when the page module loads.
vi.stubEnv('NEXT_PUBLIC_DEMO_ACCOUNTS', 'student@certischolar.local:student,admin@certischolar.local:admin');
const { default: LoginPage } = await import('@/app/login/page');
const { BrandingProvider } = await import('@/lib/branding');

const branding = (demo: boolean) => ({ branding: { appName: 'CertiScholar' }, roleLabels: {}, demo });
afterEach(cleanup);

describe('demo-account shortcuts on the sign-in page', () => {
  it('are shown on a demo stack', () => {
    render(<BrandingProvider initial={branding(true)}><LoginPage /></BrandingProvider>);
    expect(screen.getByText(/Demo accounts:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'admin' })).toBeInTheDocument();
  });

  it('are hidden when the API says this is not a demo stack (production), even if the build lists them', () => {
    render(<BrandingProvider initial={branding(false)}><LoginPage /></BrandingProvider>);
    expect(screen.queryByText(/Demo accounts:/)).toBeNull();
  });
});
