import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Login from './Login';

jest.mock('@simplewebauthn/browser', () => ({
  startAuthentication: jest.fn(),
}));

jest.mock('../service/api', () => {
  const getAuthStatus = jest.fn();
  const requestLoginLink = jest.fn();
  const passkeyLoginOptions = jest.fn();
  const passkeyLogin = jest.fn();
  function Api() {
    return {};
  }
  Api.getAuthStatus = getAuthStatus;
  Api.requestLoginLink = requestLoginLink;
  Api.passkeyLoginOptions = passkeyLoginOptions;
  Api.passkeyLogin = passkeyLogin;
  return { __esModule: true, default: Api };
});

const Api = require('../service/api').default;

function renderLogin({ initialEntries = ['/login'], children } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        {children ?? <Login />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Login', () => {
  beforeEach(() => {
    Api.getAuthStatus.mockReset().mockResolvedValue({ setupRequired: false });
    Api.requestLoginLink.mockReset().mockResolvedValue({ ok: true });
    Api.passkeyLoginOptions.mockReset();
    Api.passkeyLogin.mockReset();
  });

  it('renders passkey CTA and the email form', async () => {
    renderLogin();

    expect(
      await screen.findByRole('button', { name: /sign in with a passkey/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /email me a sign-in link/i }),
    ).toBeInTheDocument();
  });

  it('renders the email form and requests a sign-in link', async () => {
    renderLogin();

    const emailField = await screen.findByLabelText('Email');
    fireEvent.change(emailField, { target: { value: 'me@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /email me a sign-in link/i }));

    await waitFor(() => {
      expect(Api.requestLoginLink).toHaveBeenCalledWith({
        email: 'me@example.com',
        returnTo: undefined,
      });
    });
    expect(await screen.findByText(/check your email/i)).toBeInTheDocument();
    expect(screen.getByText('me@example.com')).toBeInTheDocument();
  });

  it('passes returnTo through to the login-link request', async () => {
    renderLogin({ initialEntries: ['/login?returnTo=%2Factivate%2FABC'] });

    const emailField = await screen.findByLabelText('Email');
    fireEvent.change(emailField, { target: { value: 'me@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /email me a sign-in link/i }));

    await waitFor(() => {
      expect(Api.requestLoginLink).toHaveBeenCalledWith({
        email: 'me@example.com',
        returnTo: '/activate/ABC',
      });
    });
  });

  it('shows an alert for an invalid or expired link', async () => {
    renderLogin({ initialEntries: ['/login?link=invalid'] });

    expect(
      await screen.findByText(/that sign-in link is invalid or has expired/i),
    ).toBeInTheDocument();
  });

  it('redirects to /setup when no account exists yet', async () => {
    Api.getAuthStatus.mockResolvedValue({ setupRequired: true });

    renderLogin({
      children: (
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/setup" element={<div>setup page</div>} />
        </Routes>
      ),
    });

    expect(await screen.findByText('setup page')).toBeInTheDocument();
    expect(screen.queryByLabelText('Email')).not.toBeInTheDocument();
  });
});
