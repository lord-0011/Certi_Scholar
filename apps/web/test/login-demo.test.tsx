import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/login',
}));

// Even if a build lists demo accounts and the API reports a demo stack, the sign-in page
// must never display demo-account shortcuts or usernames publicly.
vi.stubEnv('NEXT_PUBLIC_DEMO_ACCOUNTS', 'student@certischolar.local:student,admin@certischolar.local:admin');
const { default: LoginPage } = await import('@/app/login/page');
const { BrandingProvider } = await import('@/lib/branding');

const branding = (demo: boolean) => ({ branding: { appName: 'CertiScholar' }, roleLabels: {}, demo });
afterEach(cleanup);

describe('demo-account information on the sign-in page', () => {
  it('is never shown, even on a demo stack', () => {
    render(<BrandingProvider initial={branding(true)}><LoginPage /></BrandingProvider>);
    expect(screen.queryByText(/Demo accounts:/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'student' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'admin' })).toBeNull();
  });

  it('is not shown in production either', () => {
    render(<BrandingProvider initial={branding(false)}><LoginPage /></BrandingProvider>);
    expect(screen.queryByText(/Demo accounts:/)).toBeNull();
  });

  it('still renders the sign-in form with its role selector', () => {
    render(<BrandingProvider initial={branding(true)}><LoginPage /></BrandingProvider>);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Sign in as/)).toBeInTheDocument();
  });
});
